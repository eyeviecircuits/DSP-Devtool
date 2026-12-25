import { describe, expect, test } from 'vitest';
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
    const at = (q: Patch, x = riff) => { const r = play(q, x); expect(r.fault, name).toBe(0); return r.out; };
    const as = at(p);
    const [none, full] = [at(sliders(p, id, 0)), at(sliders(p, id, 1))];
    const louder = rms(as) / rms(riff);
    const idle = at(p, new Float32Array(48000)).subarray(24000);
    report.push(`${name.padEnd(8)} ${louder.toFixed(2)}x peak ${peak(as).toFixed(2)} | all 0: ${peak(none).toFixed(2)} | all 1: ${peak(full).toFixed(2)} | ${blocksOf(flatten(p).patch).length - 2} blocks ${(totalDelayBytes(flatten(p).patch) / 1024).toFixed(0)} KB`);
    expect(louder, name).toBeGreaterThan(0.6);
    expect(louder, name).toBeLessThan(1.7);
    expect(peak(full), name).toBeLessThan(name === 'eq' ? 12 : 4); // every band of the eq at +18 dB
    expect(Math.abs(as.reduce((a, v) => a + v, 0) / as.length), `${name} sits off centre`).toBeLessThan(0.002);
    expect(peak(idle), `${name} makes noise by itself`).toBeLessThan(name === 'tape' ? 0.003 : 1e-4);
    for (const n of p.blocks[id]!.ports!.filter((k) => k.slider)) {
      // A sensitivity can be a match for this playing already, so either end counts.
      const heard = [0.05, 0.95].some((to) => at(setNumber(p, id, n.key, to)).some((v, i) => Math.abs(v - as[i]!) > 0.002));
      expect(heard, `${name} ${n.label} does nothing`).toBe(true);
    }
    const off = at(putBack(p, 0, switchGroup(p, id)));
    expect(off.every((v, i) => v === (Math.abs(riff[i]!) < 1.2e-38 ? 0 : riff[i])), name).toBe(true);
  }
  console.log(report.join('\n'));
}, 120000);

/** How much of a tone is in a stretch of sound. */
function tone(x: Float32Array, hz: number): number {
  let [re, im] = [0, 0];
  x.forEach((v, i) => { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / x.length); re += v * w * Math.cos(2 * Math.PI * hz * i / 48000); im += v * w * Math.sin(2 * Math.PI * hz * i / 48000); });
  return 4 * Math.hypot(re, im) / x.length;
}
const sine = (hz: number, size: number, seconds = 1) => Float32Array.from({ length: seconds * 48000 }, (_, i) => size * Math.sin(2 * Math.PI * hz * i / 48000));
const named = (n: string) => around([...EFFECTS, ...MOVERS].find((s) => nameOf(s) === n)!);
const set = (p: Patch, id: number, v: Record<string, number>) => Object.entries(v).reduce((q, [label, x]) => setNumber(q, id, q.blocks[id]!.ports!.find((n) => n.label === label)!.key, x), p);
const dB = (r: number) => 20 * Math.log10(r);

describe('what makes them good', () => {
  test('distortion stays as loud as you turn it up, and clean of tones that do not belong', () => {
    for (const [name, main] of [['drive', 'gain'], ['fuzz', 'sustain'], ['fold', 'fold']] as const) {
      const { p, id } = named(name);
      const loud = [0.1, 0.3, 0.5, 0.7, 0.9].map((v) => rms(play(set(p, id, { [main]: v })).out));
      expect(dB(Math.max(...loud) / Math.min(...loud)), name).toBeLessThan(name === 'fold' ? 9 : 6);
      // A high note, hard: what is between the true overtones folded back from above.
      const f = 3217;
      const y = play(set(p, id, { [main]: 0.7, tone: 1, ...(name === 'fuzz' ? { octave: 0 } : {}) }), sine(f, 0.4)).out.subarray(24000);
      const note = tone(y, f);
      let worst = 0;
      for (let k = 8; k < 30; k++) { const back = Math.abs(((k * f + 24000) % 48000) - 24000); if ([1, 2, 3, 4, 5, 6, 7].every((h) => Math.abs(back - h * f) > 60)) worst = Math.max(worst, tone(y, back)); }
      console.log(`${name}: loudness within ${dB(Math.max(...loud) / Math.min(...loud)).toFixed(1)} dB, worst stray tone ${dB(worst / note).toFixed(0)} dB`);
      expect(dB(worst / note), name).toBeLessThan(-40);
    }
  });
  test('squeeze brings loud and quiet together', () => {
    const { p, id } = named('squeeze');
    const q = set(p, id, { squeeze: 0.7, blend: 1 });
    const [quiet, loud] = [0.03, 0.4].map((a) => rms(play(q, sine(220, a)).out.subarray(24000)));
    console.log(`squeeze: ${dB(0.4 / 0.03).toFixed(0)} dB apart going in, ${dB(loud! / quiet!).toFixed(0)} dB coming out`);
    expect(dB(loud! / quiet!)).toBeLessThan(8);
  });
  test('swell hides the pick', () => {
    const { p, id } = named('swell');
    const y = play(set(p, id, { rise: 0.6 })).out;
    const part = (x: Float32Array, a: number, b: number) => rms(x.subarray(16000 + a * 48, 16000 + b * 48));
    expect(part(y, 0, 15) / part(riff, 0, 15)).toBeLessThan(0.45 * part(y, 150, 300) / part(riff, 150, 300));
  });
  test('the filter is where it says, and rings when asked', () => {
    const { p, id } = named('filter');
    const q = set(p, id, { cutoff: 0.5, follow: 0, ring: 0, shape: 0 });
    const hz = 70 * 100 ** 0.5;
    const through = (r: Patch, f: number) => tone(play(r, sine(f, 0.05)).out.subarray(24000), f) / 0.05;
    expect(dB(through(q, hz * 4) / through(q, hz / 4))).toBeLessThan(-20);
    expect(dB(through(set(q, id, { ring: 0.9 }), hz) / through(q, hz))).toBeGreaterThan(12);
    expect(dB(through(set(q, id, { shape: 1 }), hz * 4) / through(set(q, id, { shape: 1 }), hz / 4))).toBeGreaterThan(20);
  });
  test('pitch is in tune', () => {
    const { p, id } = named('pitch');
    for (const [at, ratio] of [[0, 0.5], [1, 2], [19 / 24, 2 ** (7 / 12)]] as const) {
      const y = play(set(p, id, { pitch: at, detune: 0, mix: 1, tone: 1, grain: 1 }), sine(330, 0.3, 2)).out.subarray(48000);
      let best = [0, 0];
      for (let c = -120; c <= 120; c += 2) { const f = 330 * ratio * 2 ** (c / 1200); const v = tone(y, f); if (v > best[1]!) best = [c, v]; }
      console.log(`pitch ${ratio.toFixed(2)}: strongest within ${best[0]} cents`);
      expect(Math.abs(best[0]!)).toBeLessThanOrEqual(30); // the heads split a pure tone into close neighbours
      expect(best[1]! / tone(y, 330)).toBeGreaterThan(8);
    }
  });
  test('repeats land on time and hold without running away', () => {
    const { p, id } = named('delay');
    const q = set(p, id, { wobble: 0, mix: 1, repeats: 0.5 });
    const click = new Float32Array(96000); click[0] = 1;
    // Let the time slider glide into place first.
    const y = play(q, new Float32Array([...new Float32Array(96000), ...click])).out.subarray(96000);
    const want = Math.round(40 * 18 ** 0.62 * 48);
    const near = (n: number) => { let at = n - 300; for (let i = n - 300; i < n + 300; i++) if (Math.abs(y[i]!) > Math.abs(y[at]!)) at = i; return at; };
    expect(Math.abs(near(want) - want)).toBeLessThan(12);
    expect(Math.abs(near(2 * want) - 2 * want)).toBeLessThan(30);
    const forever = play(set(p, id, { repeats: 1, mix: 1 }), new Float32Array([...riff, ...new Float32Array(480000)])).out;
    expect(peak(forever.subarray(480000))).toBeGreaterThan(0.02);
    expect(peak(forever)).toBeLessThan(2);
  });
  test('reverb tails are dense, even, and as long as they say', () => {
    for (const name of ['reverb', 'shimmer']) {
      const { p, id } = named(name);
      const click = new Float32Array(240000); click[48000] = 1;
      const y = play(set(p, id, { mix: 1, decay: 0.5, ...(name === 'shimmer' ? { shimmer: 0 } : { distance: 0 }) }), click).out.subarray(48001);
      // Loudness of 50 ms stretches should fall in a straight line.
      const steps = Array.from({ length: 24 }, (_, i) => dB(rms(y.subarray(4800 + i * 2400, 7200 + i * 2400))));
      const slope = (steps[23]! - steps[3]!) / 20 / 0.05;
      const bumps = Math.max(...steps.slice(3).map((v, i) => Math.abs(v - (steps[3]! + slope * i * 0.05))));
      // Dense sound is close to noise: few samples far above the average.
      const late = y.subarray(9600, 14400);
      const spiky = late.reduce((a, v) => a + v ** 4, 0) / late.length / rms(late) ** 4;
      console.log(`${name}: 60 dB in ${(-60 / slope).toFixed(1)} s, bumps ${bumps.toFixed(1)} dB, spikiness ${spiky.toFixed(1)} (noise is 3)`);
      expect(-60 / slope).toBeGreaterThan(1); expect(-60 / slope).toBeLessThan(4);
      expect(bumps).toBeLessThan(4);
      expect(spiky).toBeLessThan(6);
    }
  });
});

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
  const swapped = swapGroup(p, id, byName('reverb'));
  const q = putBack(p, 0, swapped.patch);
  const now = q.blocks[swapped.id]!;
  const label = (key: string) => now.ports!.find((n) => n.key === key)?.label;
  expect(cablesOf(q).filter((c) => c.to === swapped.id).map((c) => label(c.input)).sort()).toEqual(['in', 'tone']);
  expect(cablesOf(q).some((c) => c.from === swapped.id && c.to === 2)).toBe(true);
  expect(Object.values(q.groups).map((g) => g.name).sort()).toEqual(['lfo', 'reverb']);
});

test('a number made into a slider starts where it was', () => {
  const { p, id } = around(EFFECTS[0]!);
  const g = p.blocks[id]!.group!;
  const inside = viewOf(p, g);
  const m = blocksOf(inside).find((b) => b.type === 'smooth' && b.switches.unit === 'ms' && b.numbers.amount === 25)!;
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
    expect(Object.keys(p.groups).length).toBe(1); // nothing piles up
    expect(play(p, riff.subarray(0, 9600)).fault).toBe(0);
  }
  expect(names.size).toBe(EFFECTS.length);
});
