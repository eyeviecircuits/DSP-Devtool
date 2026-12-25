// Three ways to render a patch: native C, WebAssembly, and a plain reading of the spec.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Block } from '../../src/model/blocks';
import { compilePatch } from '../../src/model/compile';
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
    const program = compilePatch(patch);
    return [Buffer.from(new Int32Array([input.length, program.byteLength / 32]).buffer), Buffer.from(program),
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
      const program = compilePatch(patch);
      new Uint8Array(mem, c.engine_program(), program.byteLength).set(new Uint8Array(program));
      return c.engine_load(program.byteLength / 32);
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
const flush = (x: number) => (Math.abs(x) < 1.1754943508222875e-38 ? 0 : x);
const toInt16 = (x: number) => (x >= 1 ? 32767 : x <= -1 ? -32767 : Math.trunc(f(f(x * 32767) + (x >= 0 ? 0.5 : -0.5))));

export class Reference {
  private last = new Map<number, number>();
  private past = new Map<number, number[]>(); // newest last
  private types = new Map<number, string>();
  fault = 0;

  render(patch: Patch, input: Float32Array): Result {
    for (const [id, t] of this.types) {
      if (patch.blocks[id]?.type !== t) { this.types.delete(id); this.last.delete(id); this.past.delete(id); }
    }
    const blocks = blocksOf(patch);
    const size = (b: Block) => b.numbers.max! + (b.switches.interp === 'cubic' ? 1 : 0);
    const stored = (b: Block, x: number) => (b.switches.storage === 'int16' ? f(toInt16(x) / 32767) : x);
    for (const b of blocks) {
      this.types.set(b.id, b.type);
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
