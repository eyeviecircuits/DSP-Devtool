// Curve shapes: formulas, point curves, and the table the engine and the pedal read.
import type { Block, CurveShape } from './blocks';

// --- Formulas -------------------------------------------------------------

type Fn = (x: number) => number;

const FUNCTIONS: Record<string, [args: number, f: (...a: number[]) => number]> = {
  sin: [1, Math.sin], cos: [1, Math.cos], tan: [1, Math.tan],
  asin: [1, Math.asin], acos: [1, Math.acos], atan: [1, Math.atan],
  sinh: [1, Math.sinh], cosh: [1, Math.cosh], tanh: [1, Math.tanh],
  exp: [1, Math.exp], ln: [1, Math.log], log: [1, Math.log], log2: [1, Math.log2], log10: [1, Math.log10],
  sqrt: [1, Math.sqrt], abs: [1, Math.abs], sign: [1, Math.sign],
  floor: [1, Math.floor], ceil: [1, Math.ceil], round: [1, Math.round],
  min: [2, Math.min], max: [2, Math.max], pow: [2, Math.pow], mod: [2, (a, b) => a - b * Math.floor(a / b)],
};
export const FORMULA_HELP = `x, pi, e, + - * / ^ ( ) ${Object.keys(FUNCTIONS).filter((k) => k !== 'log').join(' ')}`;

/** Compile a formula in x. Throws an Error saying what is wrong with it. */
export function parseFormula(text: string): Fn {
  const tokens = text.toLowerCase().match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[a-z]+\d*|\S/g) ?? [];
  let at = 0;
  const next = () => tokens[at];
  const take = (t: string) => { if (next() !== t) throw new Error(next() ? `expected ${t} before ${next()}` : `expected ${t} at the end`); at++; };

  const sum = (): Fn => {
    let a = product();
    while (next() === '+' || next() === '-') {
      const l = a; const plus = tokens[at++] === '+'; const r = product();
      a = plus ? (x) => l(x) + r(x) : (x) => l(x) - r(x);
    }
    return a;
  };
  const product = (): Fn => {
    let a = signed();
    while (next() === '*' || next() === '/') {
      const l = a; const times = tokens[at++] === '*'; const r = signed();
      a = times ? (x) => l(x) * r(x) : (x) => l(x) / r(x);
    }
    return a;
  };
  const signed = (): Fn => {
    if (next() === '-') { at++; const a = signed(); return (x) => -a(x); }
    if (next() === '+') { at++; return signed(); }
    return power();
  };
  const power = (): Fn => {
    const base = atom();
    if (next() !== '^') return base;
    at++;
    const to = signed(); // right to left, and allows 2^-x
    return (x) => base(x) ** to(x);
  };
  const atom = (): Fn => {
    const t = tokens[at++];
    if (t === undefined) throw new Error('something is missing at the end');
    if (/^[\d.]/.test(t) && t !== '.') { const v = Number(t); return () => v; }
    if (t === 'x') return (x) => x;
    if (t === 'pi') return () => Math.PI;
    if (t === 'e') return () => Math.E;
    if (t === '(') { const a = sum(); take(')'); return a; }
    const known = Object.hasOwn(FUNCTIONS, t) ? FUNCTIONS[t] : undefined;
    if (!known) throw new Error(`don't know "${t}"`);
    const [count, f] = known;
    take('(');
    const args = [sum()];
    while (args.length < count) { take(','); args.push(sum()); }
    take(')');
    const [a, b] = args as [Fn, Fn];
    return count === 1 ? (x) => f(a(x)) : (x) => f(a(x), b(x));
  };

  if (!tokens.length) throw new Error('type a formula');
  const f = sum();
  if (at < tokens.length) throw new Error(`didn't expect "${next()}"`);
  return f;
}

/** Why a formula can't be used over a range, or null. */
export function formulaProblem(text: string, n: Record<string, number>): string | null {
  let f: Fn;
  try { f = parseFormula(text); } catch (e) { return (e as Error).message; }
  const count = Math.min(n.size!, MAX_TABLE);
  for (let i = 0; i < count; i++) {
    const x = xAt(n, i, count);
    if (!Number.isFinite(Math.fround(f(x)))) return `the formula has no finite value at x = ${Number(x.toPrecision(4))}`;
  }
  return null;
}

// --- Shapes ---------------------------------------------------------------

/** Room for all curve tables together in the preview. */
export const MAX_TABLE = 1048576;
/** A drawing is kept at the table's own resolution, up to this. */
export const MAX_DRAWN = 4096;

const xAt = (n: Record<string, number>, i: number, count: number) => n.xmin! + (n.xmax! - n.xmin!) * (i / (count - 1));

/** Slopes for a smooth curve that never passes above or below neighbouring points (Fritsch-Carlson). */
function gentleSlopes(p: [number, number][]): number[] {
  const steps = p.slice(1).map((q, i) => (q[1] - p[i]![1]) / (q[0] - p[i]![0]));
  return p.map((_, i) => {
    const a = steps[i - 1];
    const b = steps[i];
    if (a === undefined) return b!;
    if (b === undefined) return a;
    if (a * b <= 0) return 0;
    const h0 = p[i]![0] - p[i - 1]![0];
    const h1 = p[i + 1]![0] - p[i]![0];
    return 3 * (h0 + h1) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
  });
}

/** The curve as a function of its position across the range, 0 to 1. Gives real y values. */
export function curveFunction(b: Block): Fn {
  const { numbers: n } = b;
  const shape = b.shape!;
  const scale = (v: number) => n.ymin! + (n.ymax! - n.ymin!) * v;
  if (shape.kind === 'formula') {
    const f = parseFormula(shape.text);
    return (u) => f(n.xmin! + (n.xmax! - n.xmin!) * u);
  }
  if (shape.kind === 'drawn') {
    const v = shape.values;
    return (u) => {
      const pos = Math.min(1, Math.max(0, u)) * (v.length - 1);
      const i = Math.min(v.length - 2, Math.floor(pos));
      return scale(v[i]! + (v[i + 1]! - v[i]!) * (pos - i));
    };
  }
  const p = shape.points;
  const slopes = b.switches.join === 'smooth' ? gentleSlopes(p) : null;
  return (u) => {
    let i = 0;
    while (i < p.length - 2 && u > p[i + 1]![0]) i++;
    const [x0, y0] = p[i]!;
    const [x1, y1] = p[i + 1]!;
    const h = x1 - x0;
    const t = (u - x0) / h;
    if (!slopes) return scale(y0 + (y1 - y0) * t);
    const s = 1 - t;
    return scale(y0 * s * s * (1 + 2 * t) + y1 * t * t * (3 - 2 * t) + h * t * s * (slopes[i]! * s - slopes[i + 1]! * t));
  };
}

const tables = new WeakMap<CurveShape, { key: string; table: Float32Array<ArrayBuffer> }>();

/** The table the engine reads and the pedal will store. */
export function curveTable(b: Block): Float32Array<ArrayBuffer> {
  const n = b.numbers;
  const key = [n.xmin, n.xmax, n.ymin, n.ymax, n.size, b.switches.join].join();
  const old = tables.get(b.shape!);
  if (old?.key === key) return old.table;
  const f = curveFunction(b);
  const table = Float32Array.from({ length: n.size! }, (_, i) => f(i / (n.size! - 1)));
  tables.set(b.shape!, { key, table });
  return table;
}

/** The current shape as a drawing, ready to be drawn over. */
export function asDrawing(b: Block): number[] {
  if (b.shape!.kind === 'drawn' && b.shape!.values.length === Math.min(b.numbers.size!, MAX_DRAWN)) return b.shape!.values;
  const f = curveFunction(b);
  const count = Math.min(b.numbers.size!, MAX_DRAWN);
  const { ymin, ymax } = b.numbers as { ymin: number; ymax: number };
  return Array.from({ length: count }, (_, i) => (ymax === ymin ? 0 : (f(i / (count - 1)) - ymin) / (ymax - ymin)));
}
