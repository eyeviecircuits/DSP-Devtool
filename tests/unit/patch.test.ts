import { describe, expect, test } from 'vitest';
import { BLOCK_DEFS, BLOCK_ORDER, delayBytes, limitNotes, numberProblem } from '../../src/model/blocks';
import type { BlockType } from '../../src/model/blocks';
import { applyDelta, diff } from '../../src/model/history';
import type { Delta } from '../../src/model/history';
import {
  addBlock, blocksOf, cableInto, cablesOf, connect, emptyPatch, flipBlock, hasUnmarkedLoop, insertInto, moveBlock, parsePatch,
  removeBlock, removeCable, serialize, setNumber, setPot, setSwitch, setToggle, toFile,
} from '../../src/model/patch';
import type { Patch } from '../../src/model/patch';
import { bodyBox, findPort } from '../../src/ui/geometry';
import { routeAll, turnsFit } from '../../src/ui/routing';

const build = (...types: BlockType[]) => types.reduce((p, t) => addBlock(p, t, 0, 0).patch, emptyPatch());
const marks = (p: Patch) => cablesOf(p).filter((c) => c.loopDelay).map((c) => `${c.from}>${c.to}`);

test('starting values match the spec', () => {
  const start = Object.fromEntries(BLOCK_ORDER.map((t) => { const b = build(t).blocks[1]!; return [t, { ...b.numbers, ...b.switches }]; }));
  expect(start).toEqual({
    in: {}, out: { signal: 0 },
    delay: { signal: 0, time: 1, max: 48000, unit: 'samples', interp: 'none', storage: 'float32' },
    add: { a: 0, b: 0 }, multiply: { a: 0, b: 1 },
    curve: { signal: 0, xmin: -1, xmax: 1, ymin: -1, ymax: 1, size: 1024, outside: 'extend', join: 'straight', quality: '1x' },
    smooth: { signal: 0, amount: 0, unit: 'ms' }, ramp: { rate: 0, reset: 0 }, noise: { seed: 0 },
    compare: { a: 0, b: 0 }, hold: { signal: 0, trigger: 0 }, pot: { index: '1' }, toggle: { index: '1' },
  });
  expect(build('curve').blocks[1]!.shape).toEqual({ kind: 'points', points: [[0, 0], [1, 1]] });
});

test('only one Out; pots take the next free control', () => {
  expect(() => build('out', 'out')).toThrow();
  expect(blocksOf(build('pot', 'pot', 'toggle')).map((b) => b.switches.index)).toEqual(['1', '2', '1']);
});

test('a new cable replaces the old one; outputs fan out', () => {
  let p = build('in', 'noise', 'add');
  p = connect(p, 1, 3, 'a');
  p = connect(p, 1, 3, 'b');
  p = connect(p, 2, 3, 'a');
  expect(cablesOf(p).map((c) => [c.from, c.input]).sort()).toEqual([[1, 'b'], [2, 'a']]);
});

describe('loops', () => {
  test('a loop through a Delay signal needs no mark', () => {
    let p = build('add', 'delay');
    p = connect(p, 1, 2, 'signal');
    p = connect(p, 2, 1, 'b');
    expect(marks(p)).toEqual([]);
    expect(hasUnmarkedLoop(p)).toBe(false);
  });
  test('a loop through a Delay time does', () => {
    let p = build('add', 'delay');
    p = connect(p, 1, 2, 'time');
    p = connect(p, 2, 1, 'b');
    expect(marks(p)).toEqual(['2>1']);
  });
  test('the closing cable is marked, including onto itself', () => {
    let p = build('add', 'multiply', 'add');
    p = connect(p, 2, 1, 'a');
    p = connect(p, 1, 2, 'a');
    expect(marks(p)).toEqual(['1>2']);
    p = connect(p, 3, 3, 'a');
    expect(marks(p)).toEqual(['1>2', '3>3']);
  });
  test('a loop already holding a marked cable gets no second mark', () => {
    let p = build('add', 'add', 'add');
    p = connect(p, 1, 2, 'a');
    p = connect(p, 2, 1, 'a'); // marked
    p = connect(p, 2, 3, 'a');
    p = connect(p, 3, 2, 'b'); // second loop, does not include the marked cable
    expect(marks(p)).toEqual(['2>1', '3>2']);
    p = connect(removeCable(p, cableInto(p, 2, 'b')!.id), 1, 3, 'b'); // no new loop
    expect(marks(p)).toEqual(['2>1']);
  });
  test('breaking the loop elsewhere clears the mark, and the next closing cable gets it', () => {
    let p = build('add', 'multiply');
    p = connect(p, 1, 2, 'a');
    p = connect(p, 2, 1, 'a');
    p = removeCable(p, cableInto(p, 2, 'a')!.id);
    expect(marks(p)).toEqual([]);
    p = connect(p, 1, 2, 'a');
    expect(marks(p)).toEqual(['1>2']);
    // Replacing a cable breaks loops too.
    p = connect(addBlock(p, 'noise', 0, 0).patch, 3, 1, 'a');
    expect(marks(p)).toEqual([]);
  });
});

test('limits', () => {
  let p = build('delay', 'curve', 'noise');
  expect(delayBytes(p.blocks[1]!)).toBe(192000);
  p = setSwitch(p, 1, 'storage', 'int16');
  expect(delayBytes(p.blocks[1]!)).toBe(96000);
  expect(limitNotes(p.blocks[1]!, false)).toContain('CLIPS at -1 and 1');
  p = setNumber(setSwitch(p, 1, 'interp', 'cubic'), 1, 'time', 1);
  expect(limitNotes(p.blocks[1]!, false)).toContain('held at min 2 smp');
  expect(limitNotes(p.blocks[1]!, true)).not.toContain('held at min 2 smp');
  expect(numberProblem(p.blocks[1]!, 'signal', -1e30)).toBeNull();
  expect(numberProblem(p.blocks[1]!, 'signal', 1e39)).not.toBeNull();
  expect(numberProblem(p.blocks[1]!, 'max', 1)).not.toBeNull();
  expect(numberProblem(p.blocks[2]!, 'xmin', 1)).not.toBeNull();
  expect(numberProblem(p.blocks[3]!, 'seed', 0.5)).not.toBeNull();
});

test('bad files are refused with a reason', () => {
  const good = toFile(connect(build('add', 'add'), 1, 2, 'a'));
  const bad = (change: (f: any) => void) => { const f = structuredClone(good); change(f); return () => parsePatch(JSON.stringify(f)); };
  expect(() => parsePatch('nope')).toThrow('not JSON');
  expect(() => parsePatch('{}')).toThrow('not a DSP patcher');
  expect(bad((f) => { f.version = 7; })).toThrow('newer');
  expect(bad((f) => { f.blocks[0].type = 'reverb'; })).toThrow('Unknown block');
  expect(bad((f) => { f.blocks[0].numbers.a = null; })).toThrow('has no a');
  expect(bad((f) => { f.cables[0].from = 9; })).toThrow("isn't there");
  expect(bad((f) => { f.cables[0].from = 2; })).toThrow('no marked cable');
  expect(bad((f) => { f.pots[0] = 2; })).toThrow('pot positions');
});

test('random edits: loops stay computable, files round-trip, undo reaches empty and redo returns', () => {
  let seed = 1;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  const pick = <T>(a: T[]) => a[rnd(a.length)]!;
  for (let run = 0; run < 25; run++) {
    let p = emptyPatch();
    const states = [p];
    const deltas: Delta[] = [];
    for (let i = 0; i < 160; i++) {
      const all = blocksOf(p);
      const op = all.length < 4 ? 0 : rnd(10);
      let q = p;
      if (op === 0) q = addBlock(p, pick(BLOCK_ORDER.filter((t) => t !== 'out')), rnd(900), rnd(900)).patch;
      else if (op === 1) q = moveBlock(p, pick(all).id, rnd(900), rnd(900));
      else if (op === 2) q = setPot(p, rnd(8), rnd(100) / 100);
      else if (op === 3) q = setToggle(p, rnd(4), rnd(3) - 1);
      else if (op === 4 && rnd(3) === 0) q = removeBlock(p, pick(all).id);
      else if (op === 5 && cablesOf(p).length) q = removeCable(p, pick(cablesOf(p)).id);
      else {
        const from = pick(all);
        const to = pick(all);
        const input = pick(BLOCK_DEFS[to.type].inputs);
        if (input) q = connect(p, from.id, to.id, input.key);
      }
      const d = diff(p, q);
      if (!d) continue;
      p = q;
      deltas.push(d);
      states.push(p);
      expect(hasUnmarkedLoop(p)).toBe(false);
      expect(parsePatch(serialize(p))).toEqual(p);
    }
    let u = p;
    for (let i = deltas.length - 1; i >= 0; i--) { u = applyDelta(u, deltas[i]!, 'undo'); expect(u).toEqual(states[i]); }
    expect(u).toEqual(emptyPatch());
    for (const d of deltas) u = applyDelta(u, d, 'redo');
    expect(u).toEqual(p);
  }
});

test('version 1 patches open with their layout kept', () => {
  const f: any = toFile(build('add', 'add'));
  f.version = 1;
  f.blocks.forEach((b: any, i: number) => { delete b.flip; b.x = i * 300; b.y = 100; });
  expect(blocksOf(parsePatch(JSON.stringify(f))).map((b) => [b.x, b.y, b.flip])).toEqual([[88, 154, false], [374, 154, false]]);
});

test('a Delay spliced into a marked loop makes the mark unnecessary', () => {
  let p = connect(connect(build('add', 'multiply'), 1, 2, 'a'), 2, 1, 'a');
  const made = addBlock(p, 'delay', 0, 0);
  p = insertInto(made.patch, made.id, cableInto(p, 2, 'a')!.id);
  expect(marks(p)).toEqual([]);
  expect(hasUnmarkedLoop(p)).toBe(false);
});

test('routes: right angles, ends on the ports, clear of blocks when there is room', () => {
  let seed = 5;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  let blocked = 0; let total = 0;
  for (let run = 0; run < 40; run++) {
    let p = emptyPatch();
    for (let i = 0; i < 20; i++) {
      const { patch, id } = addBlock(p, (['add', 'multiply', 'delay', 'smooth', 'compare'] as const)[rnd(5)]!, (i % 5) * 330 + rnd(4) * 22, Math.floor(i / 5) * 198 + rnd(3) * 22);
      p = rnd(3) ? patch : flipBlock(patch, id);
    }
    for (let i = 0; i < 24; i++) { const to = 1 + rnd(20); p = connect(p, 1 + rnd(20), to, BLOCK_DEFS[p.blocks[to]!.type].inputs[rnd(2)]!.key); }
    const routes = routeAll(p);
    for (const c of cablesOf(p)) {
      const { points, turns } = routes.get(c.id)!;
      const end = findPort(p.blocks[c.to]!, c.input);
      expect(points[0]).toEqual(findPort(p.blocks[c.from]!, null).tip);
      expect(points.at(-1)).toEqual(end.tip);
      expect(turnsFit(turns, end.below)).toBe(true);
      total++;
      let hit = false;
      for (let i = 0; i + 1 < points.length; i++) {
        const [a, b] = [points[i]!, points[i + 1]!];
        expect(a.x === b.x || a.y === b.y).toBe(true);
        for (const k of blocksOf(p).map(bodyBox)) {
          if (Math.max(a.x, b.x) > k.x0 && Math.min(a.x, b.x) < k.x1 && Math.max(a.y, b.y) > k.y0 && Math.min(a.y, b.y) < k.y1) hit = true;
        }
      }
      if (hit) blocked++;
    }
  }
  console.log(`routes through a block: ${blocked} of ${total}`);
  expect(blocked / total).toBeLessThan(0.02);
});
