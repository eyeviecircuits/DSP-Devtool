import { expect, test } from 'vitest';
import { mainInput } from '../../src/model/blocks';
import { EFFECTS, MOVERS, nameOf } from '../../src/model/effects';
import { flatten } from '../../src/model/flatten';
import { addCopy, bringIn, exposeSlider, putBack, swapGroup, viewOf } from '../../src/model/groups';
import type { Saved } from '../../src/model/groups';
import { mutate } from '../../src/model/mutate';
import { addBlock, blocksOf, cablesOf, connect, emptyPatch, hasUnmarkedLoop, parsePatch, serialize, setNumber, switchGroup, totalDelayBytes } from '../../src/model/patch';
import type { Patch } from '../../src/model/patch';
import { wasm } from './engines';

/** Plucked notes, about as loud as a guitar straight into the pedal. */
const riff = Float32Array.from({ length: 96000 }, (_, i) => {
  const t = (i % 16000) / 48000;
  const f = [82.4, 110, 146.8, 196, 246.9, 329.6][Math.floor(i / 16000) % 6]!;
  return 0.35 * Math.exp(-t * 6) * [1, 0.5, 0.3, 0.2].reduce((s, a, k) => s + a * Math.sin(2 * Math.PI * f * (k + 1) * t), 0) / 1.4;
});
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

function around(s: Saved): { p: Patch; id: number } {
  let p = addBlock(addBlock(emptyPatch(), 'in', 0, 0).patch, 'out', 900, 0).patch;
  const there = bringIn(p, s, true);
  const made = addCopy(there.patch, there.group, 400, 0);
  const main = mainInput(made.patch.blocks[made.id]!);
  p = main ? connect(made.patch, 1, made.id, main) : made.patch;
  return { p: putBack(p, 0, connect(p, made.id, 2, 'signal')), id: made.id };
}
const play = (p: Patch, x = riff) => { const w = wasm(); w.load(p); return w.run(x); };
const sliders = (p: Patch, id: number, v: number) => p.blocks[id]!.ports!.filter((n) => n.slider).reduce((q, n) => setNumber(q, id, n.key, v), p);

test('every effect: safe at any slider position, about as loud as the guitar as it comes', () => {
  const report: string[] = [];
  for (const s of EFFECTS) {
    const { p, id } = around(s);
    const name = nameOf(s);
    expect(hasUnmarkedLoop(p), name).toBe(false);
    expect(parsePatch(serialize(p)), name).toEqual(p);
    const at = (q: Patch) => { const r = play(q); expect(r.fault, name).toBe(0); return r.out; };
    const as = at(p);
    const [none, full] = [at(sliders(p, id, 0)), at(sliders(p, id, 1))];
    const louder = rms(as) / rms(riff);
    report.push(`${name.padEnd(8)} ${louder.toFixed(2)}x peak ${peak(as).toFixed(2)} | all 0: ${peak(none).toFixed(2)} | all 1: ${peak(full).toFixed(2)} | ${blocksOf(flatten(p).patch).length - 2} blocks ${(totalDelayBytes(flatten(p).patch) / 1024).toFixed(0)} KB`);
    expect(louder, name).toBeGreaterThan(0.5);
    expect(louder, name).toBeLessThan(2.5);
    expect(peak(full), name).toBeLessThan(4);
    // Each slider does something.
    for (const n of p.blocks[id]!.ports!.filter((k) => k.slider)) {
      const moved = at(setNumber(p, id, n.key, n.start > 0.5 ? 0.1 : 0.9));
      expect(moved.some((v, i) => Math.abs(v - as[i]!) > 0.002), `${name} ${n.label}`).toBe(true);
    }
    // Switched off, it is a wire.
    expect(at(putBack(p, 0, switchGroup(p, id))).every((v, i) => v === (Math.abs(riff[i]!) < 1.2e-38 ? 0 : riff[i])), name).toBe(true);
  }
  console.log(report.join('\n'));
}, 60000);

test('movers stay within 0 to 1 at every setting, and move', () => {
  for (const s of MOVERS) {
    const { p, id } = around(s);
    const out = play(p, new Float32Array([...riff, ...riff])).out;
    expect(Math.max(...[0, 48000, 96000, 150000].map((i) => out[i]!)) - Math.min(...out.subarray(1000, 60000)), nameOf(s)).toBeGreaterThan(0.05);
    for (const v of [0, 0.5, 1]) {
      const r = play(sliders(p, id, v));
      expect(r.fault).toBe(0);
      expect(r.out.every((y) => y > -0.51 && y < 1.51), `${nameOf(s)} ${v}`).toBe(true);
    }
  }
});

test('swapping keeps the cables, matching sliders by name', () => {
  const byName = (n: string) => [...EFFECTS, ...MOVERS].find((s) => nameOf(s) === n)!;
  let { p, id } = around(byName('drive'));
  const l = addCopy(bringIn(p, byName('lfo')).patch, bringIn(p, byName('lfo')).group, 0, 400);
  p = connect(l.patch, l.id, id, p.blocks[id]!.ports!.find((n) => n.label === 'tone')!.key);
  const swapped = swapGroup(p, id, byName('delay'));
  const q = putBack(p, 0, swapped.patch);
  const now = q.blocks[swapped.id]!;
  const label = (key: string) => now.ports!.find((n) => n.key === key)?.label;
  expect(cablesOf(q).filter((c) => c.to === swapped.id).map((c) => label(c.input)).sort()).toEqual(['in', 'tone']);
  expect(cablesOf(q).some((c) => c.from === swapped.id && c.to === 2)).toBe(true);
  expect(Object.values(q.groups).map((g) => g.name).sort()).toEqual(['delay', 'lfo']);
});

test('a number made into a slider starts where it was', () => {
  const { p, id } = around(EFFECTS[0]!);
  const g = p.blocks[id]!.group!;
  const inside = viewOf(p, g);
  const m = blocksOf(inside).find((b) => b.type === 'smooth' && b.switches.unit === 'ms')!;
  const q = putBack(p, g, exposeSlider(inside, m.id, 'amount'));
  const port = q.blocks[id]!.ports!.at(-1)!;
  expect(port).toMatchObject({ label: 'amount', slider: true, start: 0.5 });
  expect(rms(play(q).out)).toBeCloseTo(rms(play(p).out), 4);
});

test('mutating a line of effects keeps it a working line, with sliders in range', () => {
  let seed = 21;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  let p = around(EFFECTS[0]!).p;
  const names = new Set<string>();
  for (let i = 0; i < 120; i++) {
    const { patch, changed } = mutate(p, { amount: 0.5, numbers: true, effects: true, cables: false, curves: false }, undefined, rnd);
    p = putBack(p, 0, patch);
    expect(changed.length).toBeGreaterThan(0);
    const g = blocksOf(p).find((b) => b.type === 'group')!;
    names.add(g.title!);
    for (const n of g.ports!) if (n.slider) { expect(g.numbers[n.key]).toBeGreaterThanOrEqual(0); expect(g.numbers[n.key]).toBeLessThanOrEqual(1); }
    expect(cablesOf(p)).toHaveLength(2);
    expect(Object.keys(p.groups).length).toBeLessThanOrEqual(2); // nothing piles up; wah holds a filter
    expect(play(p, riff.subarray(0, 9600)).fault).toBe(0);
  }
  expect(names.size).toBe(EFFECTS.length);
});
