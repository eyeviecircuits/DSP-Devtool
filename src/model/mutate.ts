// Random changes. It has no idea of what sounds good.
import { BLOCK_DEFS, inputsOf, mainInput, numberProblem } from './blocks';
import type { Block, CurveShape } from './blocks';
import { formulaProblem } from './curve';
import { EFFECTS, MOVERS, nameOf } from './effects';
import { settle, swapGroup } from './groups';
import { blocksOf, cableInto, cablesOf, connect, removeCable, setNumber, setShape } from './patch';
import type { Patch } from './patch';

export interface MutateOptions { amount: number; numbers: boolean; effects?: boolean; cables: boolean; curves: boolean }

/** The largest factor a number is multiplied or divided by: 1 at 0%, 4 at 50%, 16 at 100%. */
export const maxFactor = (amount: number) => 16 ** amount;
export const cableCount = (amount: number, cables: number) => Math.max(1, Math.round(amount * cables / 2));

/** What "amount" will do, in words, for the control itself. */
export function describeAmount(p: Patch, o: MutateOptions): string {
  const factor = maxFactor(o.amount).toFixed(1);
  const each = o.amount >= 0.95 ? 'all' : `1 in ${Math.round(1 / o.amount * 10) / 10}`;
  const parts: string[] = [];
  const blocks = blocksOf(p);
  if (o.numbers) {
    if (blocks.some((b) => b.ports?.some((n) => n.slider))) parts.push(`${each} sliders, by up to ${Math.round(o.amount * 100)}`);
    if (!blocks.length || blocks.some((b) => b.type !== 'group' && inputsOf(b).some((n) => matters(b, n.key)))) parts.push(`${each} numbers, up to x${factor} or /${factor}`);
  }
  if (o.effects) parts.push(`${each} effects swapped`);
  if (o.cables) parts.push(`${Math.min(cablesOf(p).length, cableCount(o.amount, cablesOf(p).length))} of ${cablesOf(p).length} cables`);
  if (o.curves) parts.push(`${each} curves, by up to ${Math.round(o.amount * 50)}%`);
  return parts.join('; ') || 'nothing is switched on';
}

export function mutate(p: Patch, o: MutateOptions, only?: Set<number>, random: () => number = Math.random): { patch: Patch; changed: number[] } {
  const { amount } = o;
  const changed = new Set<number>();
  const mine = (b: Block) => !only || only.has(b.id);
  const pick = <T>(a: T[]): T => a[Math.floor(random() * a.length)]!;
  const swing = () => random() * 2 - 1;
  /** Each item with chance `amount`, but always at least one. */
  const some = <T>(all: T[]): T[] => {
    const got = all.filter(() => random() < amount);
    return got.length || !all.length ? got : [pick(all)];
  };
  const nudge = (v: number) => Number((v === 0 ? swing() * amount : v * maxFactor(amount) ** swing() * (random() < amount / 8 ? -1 : 1)).toPrecision(4)) || 0;

  if (o.numbers) {
    const all = blocksOf(p).filter(mine).flatMap((b) => {
      const own = inputsOf(b).filter((n) => !cableInto(p, b.id, n.key) && matters(b, n.key));
      return [...own.map((n) => [b.id, n.key, !!n.slider] as const), ...(b.type === 'noise' ? [[b.id, 'seed', false] as const] : [])];
    });
    for (const [id, key, slider] of some(all)) {
      const b = p.blocks[id]!;
      const v = key === 'seed' ? Math.floor(random() * 2 ** 32)
        : slider ? Math.round(Math.min(1, Math.max(0, b.numbers[key]! + swing() * amount)) * 1000) / 1000 : nudge(b.numbers[key]!);
      if (numberProblem(b, key, v)) continue;
      p = setNumber(p, id, key, v);
      changed.add(id);
    }
  }

  if (o.effects) {
    for (const b of some(blocksOf(p).filter((k) => mine(k) && k.type === 'group'))) {
      const s = pick((mainInput(b) ? EFFECTS : MOVERS).filter((k) => nameOf(k) !== b.title));
      const made = swapGroup(p, b.id, s);
      p = settle(made.patch);
      changed.add(made.id);
    }
  }

  if (o.cables) {
    const all = cablesOf(p).filter((c) => mine(p.blocks[c.from]!) && mine(p.blocks[c.to]!));
    for (let i = all.length ? cableCount(amount, all.length) : 0; i > 0; i--) {
      const c = pick(cablesOf(p).filter((k) => mine(p.blocks[k.from]!) && mine(p.blocks[k.to]!)));
      const ends = ['out', 'gout'].includes(p.blocks[c.to]!.type); // the patch always keeps its way out
      if (ends || random() < 0.5) {
        const from = blocksOf(p).filter((b) => mine(b) && BLOCK_DEFS[b.type].hasOutput && b.id !== c.from);
        if (!from.length) continue;
        const f = pick(from);
        p = connect(p, f.id, c.to, c.input);
        changed.add(c.to); changed.add(f.id);
      } else {
        const to = blocksOf(p).filter((b) => mine(b) && !['out', 'gout'].includes(b.type))
          .flatMap((b) => inputsOf(b).filter((n) => !cableInto(p, b.id, n.key)).map((n) => [b.id, n.key] as const));
        if (!to.length) continue;
        const [id, key] = pick(to);
        p = connect(removeCable(p, c.id), c.from, id, key);
        changed.add(id); changed.add(c.to);
      }
    }
  }

  if (o.curves) {
    for (const b of some(blocksOf(p).filter((k) => mine(k) && k.shape))) {
      const shape = bend(b, amount, swing, random);
      if (!shape) continue;
      p = setShape(p, b.id, shape);
      changed.add(b.id);
    }
  }
  return { patch: p, changed: [...changed].filter((id) => p.blocks[id]) };
}

/** Numbers that would do nothing are left alone: the signal of an unconnected effect, a reset, a trigger. */
const matters = (b: Block, key: string) => !(key === 'signal' || (b.type === 'group' && key === mainInput(b)) || key === 'reset' || key === 'trigger' || (b.type === 'multiply' && key === 'a'));

function bend(b: Block, amount: number, swing: () => number, random: () => number): CurveShape | null {
  const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1e5) / 1e5;
  const s = b.shape!;
  if (s.kind === 'points') return { kind: 'points', points: s.points.map(([u, v]) => [u, clamp(v + swing() * amount / 2)]) };
  if (s.kind === 'drawn') {
    // One smooth bump, somewhere, of some width.
    const at = random();
    const width = 0.05 + random() * 0.4;
    const height = swing() * amount / 2;
    const last = s.values.length - 1;
    return { kind: 'drawn', values: s.values.map((v, i) => clamp(v + height * Math.exp(-(((i / last - at) / width) ** 2)))) };
  }
  // A formula stays a formula: its own numbers change, by the same rule as any other.
  for (let tries = 0; tries < 8; tries++) {
    const text = s.text.replace(/(?<![a-z\d.])(\d+\.?\d*|\.\d+)/gi, (n) => String(Number((Number(n) * maxFactor(amount / 2) ** swing()).toPrecision(3))));
    if (text !== s.text && !formulaProblem(text, b.numbers)) return { kind: 'formula', text };
  }
  return null;
}
