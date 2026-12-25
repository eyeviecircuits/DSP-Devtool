import { describe, expect, test } from 'vitest';
import { inputsOf } from '../../src/model/blocks';
import { compilePatch } from '../../src/model/compile';
import { IdBook } from '../../src/model/flatten';
import {
  addCopy, bringIn, duplicateBlocks, expose, groupBlocks, groupAt, makeSeparate, pathTo, putBack, renameGroup, sameness, takeOut, ungroup, viewOf,
} from '../../src/model/groups';
import { applyDelta, diff } from '../../src/model/history';
import { cableCount, describeAmount, maxFactor, mutate } from '../../src/model/mutate';
import {
  addBlock, blocksOf, cableInto, cablesOf, connect, emptyPatch, hasUnmarkedLoop, parsePatch, removeBlock, serialize, setNumber,
} from '../../src/model/patch';
import type { Patch } from '../../src/model/patch';
import { wasm } from './engines';

const random = (seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const noise = (n: number, rnd: () => number) => Float32Array.from({ length: n }, () => rnd() * 2 - 1);
const play = (p: Patch, x: Float32Array) => { const w = wasm(); w.load(p); return w.run(x); };
const root = (p: Patch, before?: Patch) => putBack(before ?? p, 0, p);
/** Apply an edit inside a group and return the whole patch. */
const inside = (p: Patch, group: number, edit: (view: Patch) => Patch) => putBack(p, group, edit(viewOf(p, group)));

function randomPatch(rnd: () => number, blocks = 12, cables = 20): Patch {
  const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
  let p = addBlock(addBlock(emptyPatch(), 'in', 0, 0).patch, 'out', 900, 0).patch;
  for (let i = 0; i < blocks; i++) p = addBlock(p, pick(['add', 'multiply', 'delay', 'delay', 'smooth', 'noise', 'ramp', 'compare', 'hold', 'pot'] as const), Math.floor(rnd() * 20) * 22, Math.floor(rnd() * 20) * 22).patch;
  for (const b of blocksOf(p)) for (const n of inputsOf(b)) if (n.key !== 'signal') p = setNumber(p, b.id, n.key, Math.round((rnd() * 1.6 - 0.8) * 100) / 100 || 0);
  for (const b of blocksOf(p)) if (b.type === 'delay') p = setNumber(p, b.id, 'time', 1 + Math.floor(rnd() * 60));
  for (let i = 0; i < cables; i++) {
    const to = pick(blocksOf(p).filter((b) => inputsOf(b).length));
    p = connect(p, pick(blocksOf(p).filter((b) => b.type !== 'out')).id, to.id, pick(inputsOf(to)).key);
  }
  return cableInto(p, 2, 'signal') ? p : connect(p, 3 + Math.floor(rnd() * blocks), 2, 'signal');
}

test('grouping, nesting and ungrouping never change the sound', () => {
  const rnd = random(11);
  let grouped = 0; let nested = 0; let marked = 0; let audible = 0;
  for (let run = 0; run < 400; run++) {
    let p = randomPatch(rnd);
    const x = noise(256, rnd);
    const want = play(p, x);
    if (want.fault) continue;
    const check = (q: Patch, what: string) => {
      expect(hasUnmarkedLoop(q), what).toBe(false);
      const got = play(q, x);
      expect(got.out.every((v, i) => v === want.out[i]), `run ${run} ${what}`).toBe(true);
      expect(parsePatch(serialize(q)), `run ${run} ${what} file`).toEqual(q);
    };
    let last = 0;
    for (let k = 0; k < 4; k++) {
      const ids = blocksOf(p).filter((b) => b.type !== 'out' && (b.id === last || rnd() < 0.4)).map((b) => b.id);
      if (!ids.length) continue;
      let made;
      try { made = groupBlocks(p, ids, `g${k}`); } catch (e) { expect(String(e)).toContain('one output'); continue; }
      if (cablesOf(p).some((c) => c.loopDelay)) marked++;
      p = root(made.patch, p);
      grouped++;
      if (Object.keys(p.groups).length > 1) nested++;
      last = made.id;
      check(p, `group ${k}`);
    }
    if (want.out.some((v) => v)) audible++;
    for (let copy; (copy = blocksOf(p).find((b) => b.type === 'group'));) { p = root(ungroup(p, copy.id).patch, p); check(p, 'ungroup'); }
    expect(p.groups).toEqual({});
  }
  console.log(`${grouped} groups made, ${nested} nested, ${marked} with loop delays, ${audible} patches audible`);
  expect(grouped).toBeGreaterThan(300);
  expect(nested).toBeGreaterThan(80);
  expect(marked).toBeGreaterThan(100);
}, 60000);

describe('one group, many copies', () => {
  // in > delay(time 3) > out, the delay grouped
  let p = emptyPatch();
  for (const t of ['in', 'delay', 'out'] as const) p = addBlock(p, t, 0, 0).patch;
  p = setNumber(connect(connect(p, 1, 2, 'signal'), 2, 3, 'signal'), 2, 'time', 3);
  const made = groupBlocks(p, [2], 'wait');
  p = root(made.patch, p);
  const at = (q: Patch, n = 12) => { const x = new Float32Array(n); x[0] = 1; return [...play(q, x).out].flatMap((v, i) => (v ? [i] : [])); };

  test('each copy keeps its own state', () => {
    const second = addCopy(p, made.group, 0, 0);
    let q = connect(connect(second.patch, made.id, second.id, `i${blocksOf(viewOf(p, made.group)).find((b) => b.type === 'gin')!.id}`), second.id, 3, 'signal');
    q = root(q, p);
    expect(at(q)).toEqual([6]);
  });
  test('editing the group changes every copy; a separate one is left alone', () => {
    const second = addCopy(p, made.group, 0, 0);
    let q = root(connect(connect(second.patch, made.id, second.id, second.patch.blocks[second.id]!.ports![0]!.key), second.id, 3, 'signal'), p);
    expect(at(root(inside(q, made.group, (v) => setNumber(v, 2, 'time', 4)), q))).toEqual([8]);
    q = root(makeSeparate(q, second.id), q);
    expect(at(inside(q, made.group, (v) => setNumber(v, 2, 'time', 4)))).toEqual([7]);
  });
  test('an exposed number becomes an input, set separately on each copy', () => {
    const q = inside(p, made.group, (v) => expose(v, 2, 'time'));
    const copy = q.blocks[made.id]!;
    expect(copy.ports!.map((n) => n.label)).toEqual(['in', 'time']);
    const key = copy.ports![1]!.key;
    expect(copy.numbers[key]).toBe(3);
    expect(at(setNumber(q, made.id, key, 5))).toEqual([5]);
    // Taking it away again removes the input and its cable.
    const wired = connect(addBlock(q, 'pot', 0, 0).patch, 5, made.id, key);
    const gone = inside(root(wired, q), made.group, (v) => removeBlock(v, Number(key.slice(1))));
    expect(gone.blocks[made.id]!.ports).toHaveLength(1);
    expect(cablesOf(gone).some((c) => c.input === key)).toBe(false);
  });
  test('renaming reaches every copy, and unused groups are dropped', () => {
    expect(root(renameGroup(p, made.group, 'hold on'), p).blocks[made.id]!.title).toBe('hold on');
    expect(root(removeBlock(p, made.id), p).groups).toEqual({});
  });
  test('removing the delay inside a group marks the loop outside it', () => {
    let q = emptyPatch();
    for (const t of ['add', 'delay'] as const) q = addBlock(q, t, 0, 0).patch;
    q = connect(connect(q, 1, 2, 'signal'), 2, 1, 'b');
    const m = groupBlocks(q, [2], 'g');
    q = root(m.patch, q);
    expect(cablesOf(q).some((c) => c.loopDelay)).toBe(false);
    q = inside(q, m.group, (v) => {
      const [pin, end] = ['gin', 'gout'].map((t) => blocksOf(v).find((b) => b.type === t)!.id) as [number, number];
      return connect(v, pin, end, 'signal'); // bare wire
    });
    expect(cablesOf(q).filter((c) => c.loopDelay)).toHaveLength(1);
    expect(hasUnmarkedLoop(q)).toBe(false);
  });
  test('grouping while playing does not make a delay forget', () => {
    const book = new IdBook();
    let q = emptyPatch();
    for (const t of ['in', 'delay', 'out'] as const) q = addBlock(q, t, 0, 0).patch;
    q = setNumber(connect(connect(q, 1, 2, 'signal'), 2, 3, 'signal'), 2, 'time', 100);
    const before = compilePatch(q, book).ids;
    const m = groupBlocks(q, [2], 'g');
    book.move('2', `${m.id}/2`);
    expect(compilePatch(root(m.patch, q), book).ids.sort()).toEqual(before.sort());
  });
  test('undo covers groups', () => {
    const d = diff(emptyPatch(), p)!;
    expect(applyDelta(p, d, 'undo')).toEqual(emptyPatch());
    expect(applyDelta(emptyPatch(), d, 'redo')).toEqual(p);
  });
  test('the library: take out, bring in elsewhere, reuse when identical', () => {
    const outer = groupBlocks(p, [made.id], 'outer');
    const q = root(outer.patch, p);
    const saved = takeOut(q, outer.group);
    expect(Object.keys(saved.groups)).toHaveLength(2);
    const there = bringIn(addBlock(emptyPatch(), 'in', 0, 0).patch, saved);
    expect(sameness(takeOut(there.patch, there.group))).toBe(sameness(saved));
    expect(bringIn(there.patch, saved)).toEqual(there);
    expect(groupAt(q, pathTo(q, made.group))).toBe(made.group);
  });
  test('damaged groups are refused', () => {
    const f = JSON.parse(serialize(p));
    const bad = (change: (g: any) => void) => { const g = structuredClone(f); change(g); return () => parsePatch(JSON.stringify(g)); };
    expect(bad((g) => { g.groups = []; })).toThrow("isn't in the file");
    expect(bad((g) => { g.groups[0].blocks.push({ ...g.blocks.find((b: any) => b.type === 'group'), id: 99 }); })).toThrow('contains itself');
    expect(bad((g) => { g.blocks.push({ ...g.groups[0].blocks.find((b: any) => b.type === 'gin'), id: 98 }); })).toThrow('outside its group');
  });
});

test('duplicate copies blocks and the cables between them', () => {
  let p = emptyPatch();
  for (const t of ['add', 'multiply'] as const) p = addBlock(p, t, 0, 0).patch;
  p = connect(connect(p, 1, 2, 'a'), 2, 1, 'a');
  const d = duplicateBlocks(p, [1, 2]);
  expect(d.ids).toEqual([3, 4]);
  expect(cablesOf(d.patch).filter((c) => c.from > 2).map((c) => [c.from, c.to, c.loopDelay])).toEqual([[3, 4, false], [4, 3, true]]);
});

describe('mutate', () => {
  const all = { numbers: true, cables: true, curves: true };
  test('always leaves a patch that can run, and only touches what is switched on', () => {
    const rnd = random(5);
    for (let run = 0; run < 300; run++) {
      const p = addBlock(randomPatch(rnd), 'curve', 0, 0).patch;
      const amount = rnd();
      const { patch: q, changed } = mutate(p, { amount, ...all }, undefined, rnd);
      expect(hasUnmarkedLoop(q)).toBe(false);
      expect(parsePatch(serialize(q))).toEqual(q);
      expect(cableInto(q, 2, 'signal')).toBeDefined();
      expect(changed.length).toBeGreaterThan(0);
      const n = mutate(p, { amount, numbers: true, cables: false, curves: false }, undefined, rnd).patch;
      expect(n.cables).toEqual(p.cables);
      expect(n.blocks[15]!.shape).toEqual(p.blocks[15]!.shape);
      const c = mutate(p, { amount, numbers: false, cables: true, curves: false }, undefined, rnd).patch;
      expect(c.blocks).toEqual(p.blocks);
    }
  });
  test('amount sets the largest change', () => {
    expect([0, 0.5, 1].map(maxFactor)).toEqual([1, 4, 16]);
    expect(cableCount(1, 10)).toBe(5);
    const rnd = random(8);
    const p = setNumber(addBlock(emptyPatch(), 'smooth', 0, 0).patch, 1, 'amount', 100);
    let most = 0; let least = Infinity;
    for (let i = 0; i < 2000; i++) {
      const v = Math.abs(mutate(p, { amount: 0.5, numbers: true, cables: false, curves: false }, undefined, rnd).patch.blocks[1]!.numbers.amount!);
      most = Math.max(most, v); least = Math.min(least, v);
    }
    expect(most).toBeLessThanOrEqual(400); expect(most).toBeGreaterThan(380);
    expect(least).toBeGreaterThanOrEqual(25); expect(least).toBeLessThan(27);
    expect(describeAmount(p, { amount: 0.5, numbers: true, cables: false, curves: false })).toBe('1 in 2 numbers, up to x4.0 or /4.0');
  });
  test('can be kept to chosen blocks', () => {
    const rnd = random(2);
    const p = randomPatch(rnd);
    const only = new Set([4, 5, 6]);
    for (let i = 0; i < 100; i++) {
      const q = mutate(p, { amount: 0.8, ...all }, only, rnd).patch;
      for (const b of blocksOf(p)) if (!only.has(b.id)) expect(q.blocks[b.id]).toEqual(b);
    }
  });
});
