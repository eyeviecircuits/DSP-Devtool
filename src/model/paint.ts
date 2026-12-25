// A painted stroke becomes an ordinary Ramp and Curve: the Ramp's rate is how long the stroke
// took, and the Curve is its shape.
import { GRID, newBlock, snap } from './blocks';
import { cableInto, connect, nextId, setNumber, setShape } from './patch';
import type { Patch } from './patch';

export interface Stroke {
  /** Milliseconds since the start, and the value there. */
  points: { t: number; v: number }[];
  low: number;
  high: number;
}

/** The Curve and Ramp already painted onto an input, if they are. */
export function painted(p: Patch, id: number, input: string): { curve: number; ramp: number } | null {
  const curve = p.blocks[cableInto(p, id, input)?.from ?? 0];
  if (curve?.type !== 'curve' || curve.shape!.kind !== 'drawn') return null;
  const ramp = p.blocks[cableInto(p, curve.id, 'signal')?.from ?? 0];
  return ramp?.type === 'ramp' ? { curve: curve.id, ramp: ramp.id } : null;
}

/** The range to paint in: from 0 to twice the present value, or 0 to 1 if that is 0. */
export function paintRange(p: Patch, id: number, input: string): [number, number] {
  const old = painted(p, id, input);
  if (old) { const n = p.blocks[old.curve]!.numbers; return [n.ymin!, n.ymax!]; }
  const v = p.blocks[id]!.numbers[input]!;
  return v > 0 ? [0, 2 * v] : v < 0 ? [2 * v, 0] : [0, 1];
}

const SIZE = 1024;

export function paint(p: Patch, id: number, input: string, s: Stroke, near: { x: number; y: number }): { patch: Patch; made: number[] } {
  const total = Math.max(20, s.points.at(-1)!.t);
  const values: number[] = [];
  let k = 0;
  for (let i = 0; i < SIZE; i++) {
    const t = i / (SIZE - 1) * total;
    while (k < s.points.length - 2 && s.points[k + 1]!.t < t) k++;
    const a = s.points[k]!;
    const b = s.points[k + 1] ?? a;
    const mix = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
    values.push(Math.round((a.v + (b.v - a.v) * mix - s.low) / (s.high - s.low) * 1e5) / 1e5);
  }
  const rate = Number((1000 / total).toPrecision(5));

  let made = painted(p, id, input);
  if (!made) {
    const curve = nextId(p.blocks);
    const ramp = curve + 1;
    const [x, y] = [snap(near.x), snap(near.y)];
    p = { ...p, blocks: { ...p.blocks, [curve]: newBlock(curve, 'curve', x, y), [ramp]: newBlock(ramp, 'ramp', x - 8 * GRID, y) } };
    p = connect(connect(p, ramp, curve, 'signal'), curve, id, input);
    p = setNumber(setNumber(p, curve, 'xmin', 0), curve, 'size', SIZE);
    p = { ...p, blocks: { ...p.blocks, [curve]: { ...p.blocks[curve]!, switches: { ...p.blocks[curve]!.switches, outside: 'hold' } } } };
    made = { curve, ramp };
  }
  p = setNumber(setNumber(p, made.curve, 'ymin', s.low), made.curve, 'ymax', s.high);
  p = setShape(setNumber(p, made.ramp, 'rate', rate), made.curve, { kind: 'drawn', values });
  return { patch: p, made: [made.curve, made.ramp] };
}
