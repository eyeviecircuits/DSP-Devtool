import { expect, test } from 'vitest';
import { newBlock, numberProblem } from '../../src/model/blocks';
import type { Block, CurveShape } from '../../src/model/blocks';
import { asDrawing, curveTable, formulaProblem, parseFormula } from '../../src/model/curve';
import { addBlock, emptyPatch, parsePatch, serialize, setShape } from '../../src/model/patch';

const at = (text: string, x = 0) => parseFormula(text)(x);
const curve = (shape: CurveShape, numbers = {}, switches = {}): Block => {
  const b = newBlock(1, 'curve', 0, 0);
  return { ...b, shape, numbers: { ...b.numbers, ...numbers }, switches: { ...b.switches, ...switches } };
};

test('formulas', () => {
  expect(at('abs(x)', -3)).toBe(3);
  expect(at('sin(2*pi*x)', 0.25)).toBe(1);
  expect(at('-x^2', 3)).toBe(-9);
  expect(at('2^3^2')).toBe(512);
  expect(at('2^-1')).toBe(0.5);
  expect(at('1 - 2 - 3')).toBe(-4);
  expect(at('8/4/2')).toBe(1);
  expect(at('2e-3*1e3')).toBe(2);
  expect(at('min(x, .5) + MAX(x, 1.)', 2)).toBe(2.5);
  expect(at('mod(x, 1)', -0.25)).toBe(0.75);
  expect(at('log10(100) + ln(e)')).toBe(3);
});
test('formula mistakes are explained', () => {
  for (const [bad, why] of [['', 'type a formula'], ['x+', 'missing at the end'], ['foo(x)', 'don\'t know "foo"'], ['2x', 'didn\'t expect "x"'],
    ['sin x', 'expected ( before x'], ['(x', 'expected ) at the end'], ['min(x)', 'expected , before )'], ['constructor(x)', "don't know"]] as const) {
    expect(() => parseFormula(bad), bad).toThrow(why);
  }
  const n = newBlock(1, 'curve', 0, 0).numbers;
  expect(formulaProblem('sqrt(x)', n)).toContain('no finite value at x = -1');
  expect(formulaProblem('sqrt(x)', { ...n, xmin: 0 })).toBeNull();
  expect(numberProblem(curve({ kind: 'formula', text: 'sqrt(x)' }, { xmin: 0 }), 'xmin', -0.5)).toContain('no finite value');
});
test('a formula gives its own values, not limited by the y range; drawings and points fill it', () => {
  expect([...curveTable(curve({ kind: 'formula', text: '2*x' }, { size: 3 }))]).toEqual([-2, 0, 2]);
  expect([...curveTable(curve({ kind: 'points', points: [[0, 0], [1, 1]] }, { size: 3, ymin: 0, ymax: 10 }))]).toEqual([0, 5, 10]);
  expect([...curveTable(curve({ kind: 'drawn', values: [0, 1, 0] }, { size: 5 }))]).toEqual([-1, 0, 1, 0, -1]);
});
test('smooth joins pass through every point and never beyond them', () => {
  let seed = 9;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let run = 0; run < 200; run++) {
    const xs = [0, ...Array.from({ length: 4 }, () => 0.05 + 0.9 * rnd()).sort((a, b) => a - b), 1];
    const points = xs.map((x) => [x, rnd()] as [number, number]);
    const t = curveTable(curve({ kind: 'points', points }, { ymin: 0, size: 2001 }, { join: 'smooth' }));
    let worst = 0; // furthest any value lies outside its two points
    t.forEach((v, i) => {
      const u = i / 2000;
      const k = Math.min(points.length - 2, Math.max(0, points.findIndex((p) => p[0] >= u) - 1));
      const [a, b] = [points[k]![1], points[k + 1]![1]];
      worst = Math.max(worst, Math.min(a, b) - v, v - Math.max(a, b));
    });
    expect(worst).toBeLessThanOrEqual(1e-6);
    expect(t[0]).toBeCloseTo(points[0]![1], 6);
    expect(t[2000]).toBeCloseTo(points[5]![1], 6);
  }
});
test('turning a curve into a drawing keeps its shape', () => {
  const b = curve({ kind: 'formula', text: 'x^3' });
  const again = curveTable({ ...b, shape: { kind: 'drawn', values: asDrawing(b) } });
  curveTable(b).forEach((v, i) => expect(Math.abs(v - again[i]!)).toBeLessThan(1e-6));
});
test('every kind of shape is saved, and damaged ones are refused', () => {
  const { patch } = addBlock(emptyPatch(), 'curve', 0, 0);
  for (const shape of [{ kind: 'formula', text: 'abs(x)' }, { kind: 'drawn', values: [0, 0.5, 1] }, { kind: 'points', points: [[0, 1], [0.5, 0], [1, 1]] }] as CurveShape[]) {
    const p = setShape(patch, 1, shape);
    expect(parsePatch(serialize(p))).toEqual(p);
  }
  for (const shape of [{ kind: 'formula', text: 'x+' }, { kind: 'drawn', values: [1] }, { kind: 'points', points: [[0, 1], [0, 0], [1, 1]] }, { kind: 'spline' }]) {
    expect(() => parsePatch(serialize(setShape(patch, 1, shape as CurveShape)))).toThrow('damaged shape');
  }
});
