import { execFileSync } from 'node:child_process';
import { beforeAll, describe, expect, test } from 'vitest';
import { BLOCK_DEFS } from '../../src/model/blocks';
import type { BlockType, CurveShape } from '../../src/model/blocks';
import { compilePatch } from '../../src/model/compile';
import { addBlock, blocksOf, cableInto, cablesOf, connect, emptyPatch, insertInto, removeBlock, removeCable, setNumber, setPot, setShape, setSwitch, setToggle } from '../../src/model/patch';
import type { Patch } from '../../src/model/patch';
import { mixToMono, wavHeader } from '../../src/audio/wav';
import { Reference, buildC, native, wasm } from './engines';
import type { Step } from './engines';

const build = (...types: BlockType[]) => types.reduce((p, t) => addBlock(p, t, 0, 0).patch, emptyPatch());
const wire = (p: Patch, ...cables: [number, number, string][]) => cables.reduce((q, c) => connect(q, ...c), p);
const impulse = (n: number, at = 0) => { const x = new Float32Array(n); x[at] = 1; return x; };
const peaks = (x: Float32Array) => [...x].flatMap((v, i) => (v ? [[i, v]] : []));

let render = '';
beforeAll(() => { render = buildC('render', ['tests/native/render.c', 'dsp/engine.c']); }, 60000);

test('C primitives', () => {
  expect(execFileSync(buildC('prims', ['tests/native/primitives_test.c'], ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'])).toString()).toMatch(/primitives ok\n$/);
}, 60000);

describe('graph', () => {
  const run = (p: Patch, x: Float32Array) => { const w = wasm(); w.load(p); return w.run(x); };

  test('no Out is silent; In to Out passes through exactly', () => {
    const x = Float32Array.from({ length: 300 }, (_, i) => Math.sin(i));
    expect(run(build('in'), x).out).toEqual(new Float32Array(300));
    expect(run(wire(build('in', 'out'), [1, 2, 'signal']), x).out).toEqual(x);
  });
  test('a loop through a Delay repeats at exactly the set time', () => {
    let p = wire(build('in', 'add', 'delay', 'multiply', 'out'), [1, 2, 'a'], [2, 3, 'signal'], [3, 4, 'a'], [4, 2, 'b'], [2, 5, 'signal']);
    p = setNumber(setNumber(p, 3, 'time', 100), 4, 'b', 0.5);
    expect(cablesOf(p).some((c) => c.loopDelay)).toBe(false);
    expect(peaks(run(p, impulse(350)).out)).toEqual([[0, 1], [100, 0.5], [200, 0.25], [300, 0.125]]);
  });
  test('any other loop repeats one sample later', () => {
    let p = wire(build('in', 'add', 'multiply', 'out'), [1, 2, 'a'], [2, 3, 'a'], [3, 2, 'b'], [2, 4, 'signal']);
    p = setNumber(p, 3, 'b', 0.5);
    expect(peaks(run(p, impulse(4, 1)).out)).toEqual([[1, 1], [2, 0.5], [3, 0.25]]);
  });
  test('a new block does nothing audible of its own', () => {
    const x = Float32Array.from({ length: 300 }, (_, i) => Math.sin(i) * 1.5);
    for (const t of ['add', 'multiply', 'curve', 'smooth'] as const) {
      const y = run(wire(build('in', t, 'out'), [1, 2, t === 'add' || t === 'multiply' ? 'a' : 'signal'], [2, 3, 'signal']), x).out;
      // A Curve goes through its table, which rounds. -120 dB is far below hearing.
      y.forEach((v, i) => expect(Math.abs(v - x[i]!), t).toBeLessThan(t === 'curve' ? 1e-6 : 1e-30));
    }
    for (const t of ['ramp', 'compare', 'hold', 'pot', 'toggle'] as const) expect(run(wire(build(t, 'out'), [1, 2, 'signal']), x).out).toEqual(new Float32Array(300));
  });
  test('pots and toggles reach the sound', () => {
    let p = wire(build('pot', 'toggle', 'add', 'out'), [1, 3, 'a'], [2, 3, 'b'], [3, 4, 'signal']);
    p = setToggle(setPot(p, 0, 0.25), 0, -1);
    expect(run(p, new Float32Array(3)).out).toEqual(new Float32Array([-0.75, -0.75, -0.75]));
  });
  test('Ramp into a sine formula is a sine', () => {
    let p = wire(build('ramp', 'curve', 'out'), [1, 2, 'signal'], [2, 3, 'signal']);
    p = setNumber(setNumber(setNumber(p, 1, 'rate', 480), 2, 'xmin', 0), 2, 'size', 4096);
    p = setShape(p, 2, { kind: 'formula', text: 'sin(2*pi*x)' });
    run(p, new Float32Array(1000)).out.forEach((v, i) => expect(Math.abs(v - Math.sin(2 * Math.PI * i / 100))).toBeLessThan(2e-6));
  });
  test('editing one curve keeps every other block running', () => {
    let p = wire(build('ramp', 'curve', 'out'), [1, 2, 'signal'], [2, 3, 'signal']);
    p = setNumber(p, 1, 'rate', 48);
    const w = wasm();
    w.load(p);
    const a = w.run(new Float32Array(128)).out;
    w.load(setShape(p, 2, { kind: 'points', points: [[0, 0], [0.5, 0], [1, 1]] }));
    const b = w.run(new Float32Array(128)).out;
    expect(a[127]).toBeCloseTo(0.127, 5);
    expect(b[0]).toBeCloseTo(-1 + 2 * 0.128, 5); // phase 0.128 is 0.564 across the range, 0.128 up the second half
  });
  test('too many curve points for the preview is reported, and the rest plays', () => {
    let p = wire(build('in', 'out', 'curve', 'curve'), [1, 2, 'signal']);
    p = setNumber(setNumber(p, 3, 'size', 1048000), 4, 'size', 2 ** 31 - 1);
    expect(compilePatch(p).noMemory).toEqual([4]);
    expect(run(p, impulse(4)).out[0]).toBe(1);
  });
  test('waveform rows hold the lowest and highest output of every block', () => {
    const p = setNumber(wire(build('in', 'multiply', 'out'), [1, 2, 'a'], [2, 3, 'signal']), 2, 'b', -2);
    const w = wasm();
    w.load(p);
    w.run(Float32Array.from({ length: 96 }, (_, i) => i / 100));
    expect(w.c.engine_scope_rows()).toBe(2);
    const rows = new Float32Array(w.c.memory.buffer, w.c.engine_scope(), 12);
    expect([...rows].map((v) => Math.round(v * 100) / 100 || 0)).toEqual([0, 0.47, -0.94, 0, -0.94, 0, 0.48, 0.95, -1.9, -0.96, -1.9, -0.96]);
  });
  test('rewiring keeps the state of the other blocks', () => {
    let p = wire(build('in', 'delay', 'out', 'add'), [1, 2, 'signal'], [2, 3, 'signal']);
    p = setNumber(p, 2, 'time', 200);
    const w = wasm();
    w.load(p);
    expect(peaks(w.run(impulse(128)).out)).toEqual([]);
    p = wire(p, [2, 4, 'a'], [4, 3, 'signal']); // put an Add between Delay and Out
    w.load(p);
    expect(peaks(w.run(new Float32Array(128)).out)).toEqual([[72, 1]]);
  });
  test('changing the maximum or storage keeps what the delay holds', () => {
    let p = setNumber(wire(build('in', 'delay', 'out'), [1, 2, 'signal'], [2, 3, 'signal']), 2, 'time', 200);
    const w = wasm();
    w.load(p);
    w.run(impulse(128));
    p = setSwitch(setNumber(p, 2, 'max', 300), 2, 'storage', 'int16');
    w.load(p);
    expect(peaks(w.run(new Float32Array(128)).out)).toEqual([[72, 1]]);
  });
  test('infinity mutes, names the block, and stays muted until reset', () => {
    const p = setNumber(wire(build('in', 'add', 'multiply', 'out'), [1, 2, 'a'], [2, 3, 'a'], [3, 2, 'b'], [2, 4, 'signal']), 3, 'b', 1e20);
    const w = wasm();
    w.load(p);
    const r = w.run(impulse(128));
    expect(r.fault).toBe(3);
    expect(r.out[127]).toBe(0);
    w.load(setNumber(p, 3, 'b', 0.5));
    expect(peaks(w.run(impulse(128)).out)).toEqual([]);
    w.c.engine_reset();
    expect(w.run(impulse(4)).out).toEqual(new Float32Array([1, 0.5, 0.25, 0.125]));
  });
  test('NaN from the WAV is caught at In', () => {
    expect(run(wire(build('in', 'out'), [1, 2, 'signal']), new Float32Array([0, NaN])).fault).toBe(1);
  });
  test('a delay too big for the preview is reported and the rest plays', () => {
    let p = wire(build('in', 'out', 'delay'), [1, 2, 'signal'], [1, 3, 'signal']);
    p = setNumber(p, 3, 'max', 2 ** 31 - 1);
    const w = wasm();
    expect(w.load(p)).toBe(1);
    expect(w.c.engine_no_memory_id(0)).toBe(3);
    expect(w.run(impulse(4)).out[0]).toBe(1);
  });
  test('well past 512 KB still plays', () => {
    let p = emptyPatch();
    for (let i = 0; i < 60; i++) p = addBlock(p, 'delay', 0, 0).patch;
    expect(wasm().load(p)).toBe(0);
  });
  test('the limiter leaves everything up to -1 dBFS alone', () => {
    const w = wasm();
    w.output.set([0.5, -0.89125, 0.9, -3]);
    expect(w.c.engine_limit(4)).toBe(3);
    const top = Math.fround(0.891250938);
    expect([...w.output.subarray(0, 4)]).toEqual([0.5, Math.fround(-0.89125), top, -top]);
  });
});

test('random patches with live edits: native, WebAssembly and the reference agree exactly', () => {
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
  const edit = (p: Patch): Patch => {
    const all = blocksOf(p);
    const b = pick(all);
    const op = rnd();
    if (op < 0.12) return addBlock(p, pick(['in', 'delay', 'delay', 'add', 'multiply', 'noise', 'curve', 'curve', 'smooth', 'smooth', 'ramp', 'compare', 'hold', 'pot', 'toggle'] as const), 0, 0).patch;
    if (op < 0.16 && all.length > 6) return b.type === 'out' ? p : removeBlock(p, b.id);
    if (op < 0.22 && cablesOf(p).length) return removeCable(p, pick(cablesOf(p)).id);
    if (op < 0.6) {
      const input = pick(BLOCK_DEFS[b.type].inputs);
      const from = pick(all);
      return input && from.type !== 'out' ? connect(p, from.id, b.id, input.key) : p;
    }
    if (b.type === 'delay') {
      const what = rnd();
      if (what < 0.25) return setNumber(p, b.id, 'max', 2 + Math.floor(rnd() * 300));
      if (what < 0.6) { const s = pick(BLOCK_DEFS.delay.switches); return setSwitch(p, b.id, s.key, pick(s.options)); }
      return setNumber(p, b.id, 'time', rnd() * 320 - 10);
    }
    if (b.type === 'pot' && rnd() < 0.5) return setPot(p, Number(b.switches.index) - 1, rnd());
    if (b.type === 'toggle' && rnd() < 0.5) return setToggle(p, Number(b.switches.index) - 1, pick([-1, 0, 1]));
    if (b.type === 'noise') return setNumber(p, b.id, 'seed', Math.floor(rnd() * 2 ** 32));
    if (b.type === 'curve' && rnd() < 0.7) {
      if (rnd() < 0.3) return setNumber(p, b.id, 'size', 2 + Math.floor(rnd() * 400));
      if (rnd() < 0.3) return setNumber(p, b.id, pick(['ymin', 'ymax']), rnd() * 3 - 1.5);
      if (rnd() < 0.3) return setNumber(setNumber(p, b.id, 'xmin', -rnd() * 2), b.id, 'xmax', rnd() * 2 + 0.01);
      return setShape(p, b.id, pick<CurveShape>([
        { kind: 'formula', text: pick(['sin(2*pi*x)', 'tanh(3*x)', 'abs(x)-0.5', 'x^3']) },
        { kind: 'drawn', values: Array.from({ length: 20 }, rnd) },
        { kind: 'points', points: [[0, rnd()], [0.2, rnd()], [0.7, rnd()], [1, rnd()]] },
      ]));
    }
    if (b.type === 'ramp' && rnd() < 0.6) return setNumber(p, b.id, 'rate', (rnd() - 0.5) * pick([1, 100, 1e5]));
    if (b.type === 'smooth' && rnd() < 0.5) return setNumber(p, b.id, 'amount', rnd() * pick([1.9, 30, 3000]));
    if (BLOCK_DEFS[b.type].switches.length && rnd() < 0.3) { const w = pick(BLOCK_DEFS[b.type].switches); return setSwitch(p, b.id, w.key, pick(w.options)); }
    const input = pick(BLOCK_DEFS[b.type].inputs);
    return input ? setNumber(p, b.id, input.key, (rnd() - 0.5) * (rnd() < 0.05 ? 1e6 : 2.4)) : p;
  };

  let biggest = 0; let faults = 0; let loops = 0; let audible = 0; let samples = 0;
  for (let run = 0; run < 250; run++) {
    let p = build('in', 'out', 'delay', 'add', 'multiply');
    for (let i = 0; i < 45; i++) p = edit(p);
    if (!cableInto(p, 2, 'signal')) p = connect(p, pick(blocksOf(p).filter((b) => b.type !== 'out')).id, 2, 'signal');
    if (cablesOf(p).some((c) => c.loopDelay)) loops++;
    const steps: Step[] = [];
    for (let s = 0; s < 5; s++) {
      steps.push({ patch: p, input: Float32Array.from({ length: 256 }, () => rnd() * 2 - 1) });
      p = edit(p);
    }
    const a = native(render, steps);
    const w = wasm();
    const ref = new Reference();
    steps.forEach((s, i) => {
      w.load(s.patch);
      const b = w.run(s.input);
      const r = ref.render(s.patch, s.input);
      a[i]!.out.forEach((v, k) => { biggest = Math.max(biggest, Math.abs(v - b.out[k]!)); });
      samples += s.input.length;
      if (a[i]!.out.some((v) => v !== 0)) audible++;
      const where = `run ${run} step ${i}`;
      expect(Buffer.from(b.out.buffer).equals(Buffer.from(a[i]!.out.buffer)), `${where}: wasm = native`).toBe(true);
      expect(b.fault, where).toBe(a[i]!.fault);
      expect(!!r.fault, where).toBe(!!a[i]!.fault);
      expect(a[i]!.out.every((v, k) => v === r.out[k]), `${where}: native = reference`).toBe(true);
    });
    if (ref.fault) faults++;
  }
  console.log(`WebAssembly against native: largest difference ${biggest} over ${samples} samples; 250 patches, ${loops} with marked loops, ${faults} reached infinity, ${audible} of 1250 stretches audible`);
  expect(loops).toBeGreaterThan(50);
  expect(audible).toBeGreaterThan(500);
}, 60000);

test('splicing a neutral block into any cable leaves the sound exactly the same', () => {
  let seed = 3;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  let marked = 0; let checked = 0;
  for (let run = 0; run < 60; run++) {
    let p = build('in', 'out', 'add', 'multiply', 'delay', 'add', 'multiply', 'add');
    for (let i = 0; i < 30; i++) {
      const to = 3 + rnd(6);
      p = connect(p, [1, 3, 4, 5, 6, 7, 8][rnd(7)]!, to, BLOCK_DEFS[p.blocks[to]!.type].inputs[rnd(2)]!.key);
    }
    for (const id of [4, 7]) p = setNumber(p, id, 'b', 0.4);
    p = connect(p, 3 + rnd(6), 2, 'signal');
    const x = Float32Array.from({ length: 300 }, () => rnd(2000) / 1000 - 1);
    const play = (q: Patch) => { const w = wasm(); w.load(q); return w.run(x); };
    const before = play(p);
    if (before.fault) continue;
    for (const c of cablesOf(p)) {
      const { patch, id } = addBlock(p, 'multiply', 0, 0); // b = 1
      const q = insertInto(patch, id, c.id);
      expect(cablesOf(q)).toHaveLength(cablesOf(p).length + 1);
      if (c.loopDelay) marked++;
      checked++;
      expect(play(q).out, `run ${run} cable ${c.id}`).toEqual(before.out);
    }
  }
  expect(marked).toBeGreaterThan(20);
  expect(checked).toBeGreaterThan(200);
}, 60000);

test('WAV header and mono mix', () => {
  const b = Buffer.alloc(56);
  b.write('RIFF', 0); b.write('WAVE', 8); b.write('JUNK', 12); b.writeUInt32LE(3, 16); // odd-sized chunk before fmt
  b.write('fmt ', 24); b.writeUInt32LE(16, 28); b.writeUInt16LE(2, 34); b.writeUInt32LE(44100, 36);
  const data = b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
  expect(wavHeader(data)).toEqual({ channels: 2, rate: 44100 });
  expect(wavHeader(new ArrayBuffer(100))).toBeNull();
  expect([...mixToMono([new Float32Array([1, 0]), new Float32Array([0, -1])])]).toEqual([0.5, -0.5]);
});
