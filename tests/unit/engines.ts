// Three ways to render a patch: native C, WebAssembly, and a plain reading of the spec.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Block } from '../../src/model/blocks';
import { compilePatch } from '../../src/model/compile';
import { curveTable } from '../../src/model/curve';
import { blocksOf, cableInto } from '../../src/model/patch';
import type { Patch } from '../../src/model/patch';

export interface Step { patch: Patch; input: Float32Array }
export interface Result { out: Float32Array; fault: number }

const dir = mkdtempSync(join(tmpdir(), 'dsp-'));
const CC = process.env.CC ?? 'cc';
const FLAGS = ['-std=c99', '-O2', '-ffp-contract=off', '-fno-fast-math', '-Wall', '-Wextra', '-Wpedantic', '-Werror'];
export function buildC(name: string, sources: string[], extra: string[] = []): string {
  const exe = join(dir, name);
  execFileSync(CC, [...FLAGS, ...extra, ...sources, '-o', exe, '-lm'], { stdio: 'pipe' });
  return exe;
}

export function native(exe: string, steps: Step[]): Result[] {
  const parts = steps.flatMap(({ patch, input }) => {
    const { nodes, tables } = compilePatch(patch);
    return [Buffer.from(new Int32Array([input.length, nodes.byteLength / 48, tables.length]).buffer), Buffer.from(nodes), Buffer.from(tables.buffer),
      Buffer.from(input.buffer, input.byteOffset, input.byteLength)];
  });
  const raw = execFileSync(exe, { input: Buffer.concat(parts), maxBuffer: 1 << 28 });
  let at = 0;
  return steps.map(({ input }) => {
    const out = new Float32Array(new Uint8Array(raw.subarray(at, at + input.length * 4)).buffer);
    const fault = raw.readInt32LE(at + input.length * 4);
    at += input.length * 4 + 4;
    return { out, fault };
  });
}

let module: WebAssembly.Module | undefined;
export function wasm() {
  module ??= new WebAssembly.Module(readFileSync('public/engine.wasm'));
  const c = new WebAssembly.Instance(module, {}).exports as any;
  c._initialize?.();
  const mem = c.memory.buffer as ArrayBuffer;
  const inp = new Float32Array(mem, c.engine_input(), 128);
  const outp = new Float32Array(mem, c.engine_output(), 128);
  return {
    c,
    output: outp,
    load(patch: Patch): number {
      const { nodes, tables } = compilePatch(patch);
      new Uint8Array(mem, c.engine_program(), nodes.byteLength).set(new Uint8Array(nodes));
      new Float32Array(mem, c.engine_tables(), tables.length).set(tables);
      return c.engine_load(nodes.byteLength / 48);
    },
    run(input: Float32Array): Result {
      const out = new Float32Array(input.length);
      for (let i = 0; i < input.length; i += 128) {
        const part = input.subarray(i, i + 128);
        inp.set(part);
        c.engine_process(part.length);
        out.set(outp.subarray(0, part.length), i);
      }
      return { out, fault: c.engine_fault() };
    },
  };
}

// --- The reference: slow, obvious, and written from the spec, not from the C -----------

const f = Math.fround;
const mod = (a: number, b: number) => ((a % b) + b) % b;
function scramble(seed: number): number {
  let s = seed >>> 0;
  s = Math.imul(s ^ (s >>> 16), 0x85ebca6b);
  s = Math.imul(s ^ (s >>> 13), 0xc2b2ae35);
  return (s ^ (s >>> 16)) >>> 0;
}
const flush = (x: number) => (Math.abs(x) < 1.1754943508222875e-38 ? 0 : x);
const toInt16 = (x: number) => (x >= 1 ? 32767 : x <= -1 ? -32767 : Math.trunc(f(f(x * 32767) + (x >= 0 ? 0.5 : -0.5))));

/** 1 - exp(-u) in 32-bit steps. primitives_test.c checks the same sum against the real thing. */
function oneMinusExp(u: number): number {
  if (u > 32) return 1;
  let halvings = 0;
  while (u > 0.25) { u = f(u * 0.5); halvings++; }
  let c = f(f(1 / 120) - f(u * f(1 / 720)));
  for (const k of [1 / 24, 1 / 6, 0.5, 1]) c = f(f(k) - f(u * c));
  c = f(u * c);
  while (halvings--) c = f(c * f(2 - c));
  return c;
}

const HALF6 = [0.063968381, 0.227341462, 0.429655117, 0.621937244, 0.785891066, 0.929044448].map(f);
const HALF3 = [0.108676926, 0.384183535, 0.76062527].map(f);
type Chain = [x: number, y: number][];
/** One of a half-band filter's two all-pass chains. */
function chain(state: Chain, k: number[], first: number, x: number): number {
  for (let i = first; i < k.length; i += 2) {
    const s = state[i] ??= [0, 0];
    const y = flush(f(f(f(x - s[1]) * k[i]!) + s[0]));
    state[i] = [x, y];
    x = y;
  }
  return x;
}
/** Run f at 2^levels times the rate. */
function faster(levels: number, state: Chain[], shape: (x: number) => number, x: number, depth = 0): number {
  if (!levels) return shape(x);
  const k = depth ? HALF3 : HALF6;
  const [up, down] = [state[depth * 2] ??= [], state[depth * 2 + 1] ??= []];
  const a = faster(levels - 1, state, shape, chain(up, k, 0, x), depth + 1);
  const b = faster(levels - 1, state, shape, chain(up, k, 1, x), depth + 1);
  return flush(f(f(chain(down, k, 0, b) + chain(down, k, 1, a)) * 0.5));
}

interface Memory { over: Chain[]; type: string; y: number; phase: number; noise: number; seed: number; trigger: number }

export class Reference {
  private memory = new Map<number, Memory>();
  private last = new Map<number, number>();
  private past = new Map<number, number[]>(); // newest last
  private types = new Map<number, string>();
  fault = 0;

  render(patch: Patch, input: Float32Array): Result {
    for (const [id, t] of this.types) {
      if (patch.blocks[id]?.type !== t) { this.types.delete(id); this.last.delete(id); this.past.delete(id); this.memory.delete(id); }
    }
    const blocks = blocksOf(patch);
    const size = (b: Block) => b.numbers.max! + (b.switches.interp === 'cubic' ? 1 : 0);
    const stored = (b: Block, x: number) => (b.switches.storage === 'int16' ? f(toInt16(x) / 32767) : x);
    for (const b of blocks) {
      this.types.set(b.id, b.type);
      let m = this.memory.get(b.id);
      if (m?.type !== b.type) this.memory.set(b.id, m = { over: [], type: b.type, y: 0, phase: 0, noise: 0, seed: NaN, trigger: 0 });
      if (b.type === 'noise' && m.seed !== b.numbers.seed) { m.seed = b.numbers.seed!; m.noise = scramble(m.seed); }
      if (b.type === 'delay') this.past.set(b.id, (this.past.get(b.id) ?? []).slice(-size(b)).map((x) => stored(b, x)));
    }
    const out = new Float32Array(input.length);
    for (let t = 0; t < input.length && !this.fault; t++) {
      const now = new Map<number, number>();
      const read = (b: Block, key: string): number => {
        const c = cableInto(patch, b.id, key);
        if (!c) return flush(f(b.numbers[key]!));
        return c.loopDelay ? this.last.get(c.from) ?? 0 : value(patch.blocks[c.from]!);
      };
      const value = (b: Block): number => {
        const known = now.get(b.id);
        if (known !== undefined) return known;
        let v = 0;
        if (b.type === 'in') v = flush(input[t]!);
        if (b.type === 'out') v = read(b, 'signal');
        if (b.type === 'add') v = flush(f(read(b, 'a') + read(b, 'b')));
        if (b.type === 'multiply') v = flush(f(read(b, 'a') * read(b, 'b')));
        if (b.type === 'delay') v = this.delay(b, read(b, 'time'));
        const m = this.memory.get(b.id)!;
        const fired = (now: number) => { const yes = m.trigger <= 0 && now > 0; m.trigger = now; return yes; };
        if (b.type === 'pot') v = flush(f(patch.pots[Number(b.switches.index) - 1]!));
        if (b.type === 'toggle') v = patch.toggles[Number(b.switches.index) - 1]!;
        if (b.type === 'compare') v = read(b, 'a') > read(b, 'b') ? 1 : 0;
        if (b.type === 'hold') { const x = read(b, 'signal'); if (fired(read(b, 'trigger'))) m.y = x; v = m.y; }
        if (b.type === 'curve') v = faster(['1x', '2x', '4x'].indexOf(b.switches.quality!), m.over, (x) => this.curve(b, x), read(b, 'signal'));
        if (b.type === 'smooth') {
          const x = read(b, 'signal');
          const a = read(b, 'amount');
          let c = a;
          if (b.switches.unit === 'ms') c = a > 0 ? oneMinusExp(f(1 / f(a * 48))) : 1;
          if (b.switches.unit === 'Hz') c = a > 0 ? oneMinusExp(f(a * f(f(2 * Math.PI) / 48000))) : 0;
          v = m.y = c === 1 ? x : flush(f(m.y + f(c * f(x - m.y))));
        }
        if (b.type === 'ramp') {
          const turns = f(read(b, 'rate') / 48000);
          if (fired(read(b, 'reset'))) m.phase = 0;
          v = Math.floor(m.phase / 256) / 2 ** 24;
          m.phase = mod(m.phase + Math.trunc(f(turns % 1) * 2 ** 32), 2 ** 32);
        }
        if (b.type === 'noise') {
          m.noise = (Math.imul(m.noise, 1664525) + 1013904223) >>> 0;
          v = (m.noise >>> 8) / 2 ** 23 - 1;
        }
        if (!Number.isFinite(v)) this.fault ||= b.id;
        now.set(b.id, v);
        return v;
      };
      for (const b of blocks) value(b);
      if (this.fault) break;
      const o = blocks.find((b) => b.type === 'out');
      out[t] = o ? now.get(o.id)! : 0;
      const writes = blocks.filter((b) => b.type === 'delay').map((b) => [b, stored(b, read(b, 'signal'))] as const);
      for (const [b, x] of writes) {
        const past = this.past.get(b.id)!;
        past.push(x);
        if (past.length > size(b)) past.shift();
      }
      this.last = now;
    }
    return { out, fault: this.fault };
  }

  private curve(b: Block, x: number): number {
    const t = curveTable(b);
    const last = t.length - 1;
    const [lo, hi] = [f(b.numbers.xmin!), f(b.numbers.xmax!)];
    const scale = f(last / f(hi - lo));
    let pos = f(f(x - lo) * scale);
    if (x < lo || x > hi) {
      if (b.switches.outside === 'hold') return flush(x < lo ? t[0]! : t[last]!);
      if (b.switches.outside === 'extend') {
        return flush(x < lo ? f(t[0]! + f(f(f(t[1]! - t[0]!) * scale) * f(x - lo)))
          : f(t[last]! + f(f(f(t[last]! - t[last - 1]!) * scale) * f(x - hi))));
      }
      pos = f(pos - f(f(Math.floor(f(pos / last))) * last));
    }
    if (!(pos > 0)) return flush(t[0]!);
    if (pos >= last) return flush(t[last]!);
    const i = Math.floor(pos);
    return flush(f(t[i]! + f(f(t[i + 1]! - t[i]!) * f(pos - i))));
  }

  private delay(b: Block, raw: number): number {
    const past = this.past.get(b.id)!;
    const ago = (n: number) => past[past.length - n] ?? 0;
    const samples = b.switches.unit === 'ms' ? f(raw * 48) : raw;
    const time = Math.min(b.numbers.max!, Math.max(b.switches.interp === 'cubic' ? 2 : 1, samples));
    const i = Math.floor(time);
    const x = f(time - i);
    if (b.switches.interp === 'none') return flush(ago(Math.floor(time + 0.5)));
    if (x === 0) return flush(ago(i));
    if (b.switches.interp === 'linear') return flush(f(ago(i) + f(f(ago(i + 1) - ago(i)) * x)));
    const p = f(x + 1); const q = f(x - 1); const r = f(x - 2);
    const weigh = (u: number, v: number, w: number, k: number) => f(f(f(u * v) * w) / k);
    const terms = [f(ago(i - 1) * weigh(x, q, r, -6)), f(ago(i) * weigh(p, q, r, 2)), f(ago(i + 1) * weigh(p, x, r, -2)), f(ago(i + 2) * weigh(p, x, q, 6))];
    return flush(terms.slice(1).reduce((s, v) => f(s + v), terms[0]!));
  }
}
