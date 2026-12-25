// Exact decimal editing, so dragging the tenths digit moves by exactly 0.1.

interface Dec { neg: boolean; digits: bigint; exp: number } // digits * 10^exp

function parse(v: number): Dec {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(v));
  if (!m) throw new Error(`not finite: ${v}`);
  const frac = m[3] ?? '';
  return { neg: m[1] === '-', digits: BigInt(m[2]! + frac), exp: Number(m[4] ?? 0) - frac.length };
}

/** v + steps * 10^place */
export function stepAtPlace(v: number, place: number, steps: number): number {
  const d = parse(v);
  const exp = Math.min(d.exp, place);
  const a = (d.neg ? -d.digits : d.digits) * 10n ** BigInt(d.exp - exp);
  const sum = a + BigInt(steps) * 10n ** BigInt(place - exp);
  return Number(`${sum}e${exp}`);
}

/** The digit of |v| at 10^place. */
export function digitAt(v: number, place: number): number {
  const d = parse(v);
  const shift = place - d.exp;
  if (shift < 0) return 0;
  return Number((d.digits / 10n ** BigInt(shift)) % 10n);
}

/** Power of ten of the leading digit; 0 for zero. */
export function leadingPlace(v: number): number {
  const d = parse(v);
  return d.digits === 0n ? 0 : d.digits.toString().length - 1 + d.exp;
}

/** Shortest text for a value. Nine significant digits identify any 32-bit float. */
export function formatNumber(v: number): string {
  if (v === 0) return '0';
  const s = String(Number(v.toPrecision(9)));
  return s.length > 13 ? String(Number(v.toPrecision(9)).toExponential()) : s;
}

/** Text typed by the user, or null if it isn't a number. */
export function parseNumber(text: string): number | null {
  if (!/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null;
  const v = Number(text);
  return v === 0 ? 0 : v;
}

export const FLOAT32_MAX = 3.4028234663852886e38;
