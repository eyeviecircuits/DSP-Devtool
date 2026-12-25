// Tools for building the standard effects out of the ordinary blocks, and for laying them out as
// a schematic. Nothing here runs in a patch: it only writes patches.
import { BLOCK_DEFS, GRID, newBlock } from './blocks';
import type { Block, BlockType } from './blocks';
import { takeOut } from './groups';
import type { Saved } from './groups';
import { cablesOf, connect, emptyPatch, nextId } from './patch';
import type { Patch } from './patch';

/** A block's output, or a plain number. */
export type Node = { id: number } | number;
type Port = { id: number; input: string };
interface Shape { from?: number; to?: number; size?: number; quality?: '1x' | '2x' | '4x'; outside?: 'hold' | 'extend' | 'wrap' }

export class Workshop {
  p: Patch = emptyPatch();

  private put(type: BlockType, change: (b: Block) => void = () => {}): { id: number } {
    const id = nextId(this.p.blocks);
    const b = newBlock(id, type, 0, 0);
    change(b);
    this.p = { ...this.p, blocks: { ...this.p.blocks, [id]: b } };
    return { id };
  }
  /** Connect something to an input, or set its number. Closing a loop marks the cable by itself. */
  plug(from: Node, to: Port) {
    if (typeof from !== 'number') { this.p = connect(this.p, from.id, to.id, to.input); return; }
    const b = this.p.blocks[to.id]!;
    this.p = { ...this.p, blocks: { ...this.p.blocks, [to.id]: { ...b, numbers: { ...b.numbers, [to.input]: from } } } };
  }
  private made(type: BlockType, inputs: Record<string, Node>, change?: (b: Block) => void) {
    const n = this.put(type, change);
    for (const [input, from] of Object.entries(inputs)) this.plug(from, { id: n.id, input });
    return n;
  }

  // --- Ends and sliders ---
  input = (name = 'in') => this.put('gin', (b) => { b.title = name; });
  output(from: Node) { this.made('gout', { signal: from }); }
  /** The bare slider, 0 to 1. */
  slider = (name: string, start: number) => this.put('gin', (b) => { b.title = name; b.numbers.start = start; b.switches.shown = 'slider'; });
  /** A slider's value in real units. The unit is only for showing. */
  map(from: Node, formula: string, unit = '') {
    const n = this.shape(from, formula, { from: 0, to: 1, size: 256, outside: 'hold' });
    if (unit) this.p.blocks[n.id]!.title = unit;
    return n;
  }
  /** The same, gliding, so that turning it doesn't click. */
  knob = (from: Node, formula: string, unit = '', ms = 25) => this.slow(this.map(from, formula, unit), ms);

  // --- Arithmetic ---
  add = (a: Node, b: Node = 0) => this.made('add', { a, b });
  mul = (a: Node, b: Node = 1) => this.made('multiply', { a, b });
  neg = (a: Node) => this.mul(a, -1);
  sub = (a: Node, b: Node) => this.add(a, this.neg(b));
  sum = (...all: Node[]) => all.reduce((a, b) => this.add(a, b));
  above = (a: Node, b: Node) => this.made('compare', { a, b });
  /** a when k is 0, b when k is 1. */
  fade = (a: Node, b: Node, k: Node) => this.add(a, this.mul(this.sub(b, a), k));

  shape(from: Node, text: string, o: Shape = {}) {
    return this.made('curve', { signal: from }, (b) => {
      b.shape = { kind: 'formula', text };
      const { from: xmin = -1, to: xmax = 1, size = 1024, quality = '1x', outside = 'extend' } = o;
      Object.assign(b.numbers, { xmin, xmax, size });
      Object.assign(b.switches, { quality, outside });
    });
  }

  // --- Time and tone ---
  slow = (x: Node, ms: Node) => this.made('smooth', { signal: x, amount: ms });
  low = (x: Node, hz: Node) => this.made('smooth', { signal: x, amount: hz }, (b) => { b.switches.unit = 'Hz'; });
  high = (x: Node, hz: Node) => this.sub(x, this.low(x, hz));
  delay = (x: Node, time: Node, max: number, unit: 'samples' | 'ms' = 'samples', interp = 'none', storage = 'float32') =>
    this.made('delay', { signal: x, time }, (b) => { b.numbers.max = max; Object.assign(b.switches, { unit, interp, storage }); });
  ramp = (hz: Node, reset: Node = 0) => this.made('ramp', { rate: hz, reset });
  noise = (seed: number) => this.put('noise', (b) => { b.numbers.seed = seed; });
  hold = (x: Node, trigger: Node) => this.made('hold', { signal: x, trigger });
  /** A sine from a ramp, at a place in its turn. */
  sine = (ramp: Node, turn = 0) => this.shape(ramp, `sin(2*pi*(x+${turn}))`, { from: 0 });
  /** A new random value at a rate, gliding to it. */
  wander = (seed: number, hz: Node, ms: Node) => this.slow(this.hold(this.noise(seed), this.above(this.ramp(hz), 0.5)), ms);

  /** How loud something is: quick to rise, slow to fall. */
  follow(x: Node, rise: Node, fall: Node) {
    const size = this.shape(x, 'abs(x)');
    const rising = this.above(size, 0);
    const time = this.fade(fall, rise, rising);
    const env = this.slow(size, time);
    this.plug(env, { ...rising, input: 'b' });
    return env;
  }

  /** Equal-power blend of dry and wet. */
  mix(dry: Node, wet: Node, k: Node) {
    return this.add(this.mul(dry, this.shape(k, 'cos(pi/2*x)', { from: 0, size: 256, outside: 'hold' })),
      this.mul(wet, this.shape(k, 'sin(pi/2*x)', { from: 0, size: 256, outside: 'hold' })));
  }

  /** A state variable filter. edge is 2 sin(pi f / 48000), damping from 2 (flat) to near 0 (ringing). */
  svf(x: Node, edge: Node, damping: Node) {
    const low = this.add(0);
    const band = this.add(0);
    const high = this.add(this.add(x, 0));
    const inner = cablesOf(this.p).at(-1)!.from; // the first sum: x minus low
    const minus = this.neg(low);
    const damped = this.neg(this.mul(0, damping));
    const damper = cablesOf(this.p).at(-1)!.from;
    this.plug(damped, { ...high, input: 'b' });
    this.plug(this.mul(high, edge), { ...band, input: 'a' });
    const up = this.mul(0, edge);
    this.plug(up, { ...low, input: 'a' });
    this.plug(minus, { id: inner, input: 'b' });
    // The loops close here, each with its one-sample delay.
    this.plug(band, { ...up, input: 'a' });
    this.plug(band, { id: damper, input: 'a' });
    this.plug(band, { ...band, input: 'b' });
    this.plug(low, { ...low, input: 'b' });
    return { low, band, high };
  }

  /** A first-order all-pass: every pitch as loud as before, but turned by an amount that depends on it. */
  allpass(x: Node, a: Node) {
    const diff = this.add(x, 0);
    const out = this.add(this.mul(diff, a), this.delay(x, 1, 1));
    this.plug(this.neg(out), { ...diff, input: 'b' });
    return out;
  }
  /** A delay that smears sound without colouring it. */
  diffuse(x: Node, samples: number, g: number) {
    const into = this.add(x, 0);
    const line = this.delay(into, samples, samples);
    this.plug(this.mul(line, g), { ...into, input: 'b' });
    return this.add(line, this.mul(into, -g));
  }

  /** Two heads crossing a delay line and fading into each other. `speed` is in turns per second. */
  heads(x: Node, speed: Node, span: Node, max: number, storage = 'float32', shift = 0) {
    const turn = this.ramp(speed);
    const one = (offset: number) => {
      const at = offset ? this.shape(turn, `mod(x+${offset},1)`, { from: 0, size: 4097 }) : turn;
      const time = this.add(this.mul(at, span), 0.1 + shift);
      return this.mul(this.delay(x, time, max, 'ms', 'linear', storage), this.shape(turn, `sin(pi*(x+${offset}))^2`, { from: 0 }));
    };
    return this.add(one(0), one(0.5));
  }

  /** Eight delay lines feeding one another. Every line loses sound at the rate that makes the whole die away together. */
  hall(x: Node, seconds: Node, damp: Node, motion: Node | null, scale = 1) {
    const lengths = [1423, 1637, 1871, 2137, 2423, 2777, 3169, 3571].map((n) => Math.round(n * scale));
    const turns = motion === null ? [] : [this.ramp(0.37), this.ramp(0.53)];
    const into = lengths.map((_, i) => this.add(i % 2 ? this.neg(x) : x, 0));
    const lines = lengths.map((n, i) => {
      const time = motion !== null && i % 2 === 0
        ? this.add(this.mul(this.sine(turns[i % 4 ? 1 : 0]!, i / 8), motion), n) : n;
      const max = motion !== null && i % 2 === 0 ? n + 40 : n;
      const line = this.delay(into[i]!, time, max, 'samples', max === n ? 'none' : 'linear');
      return this.mul(this.low(line, damp), this.map(seconds, `10^(-3*${n}/48000/(0.4*30^x))`));
    });
    const all = lines.reduce((a, b) => this.add(a, b));
    const shared = this.mul(all, -2 / lengths.length);
    lines.forEach((line, i) => this.plug(this.add(line, shared), { ...into[i]!, input: 'b' }));
    return this.sub(this.sum(lines[0]!, lines[3]!, lines[5]!, lines[6]!), this.sum(lines[1]!, lines[2]!, lines[4]!, lines[7]!));
  }
}

/** Finish an effect: arrange it, name it, and take it out as a group of its own. */
export function effect(name: string, face: string, tint: number, build: (w: Workshop) => void): Saved {
  const w = new Workshop();
  build(w);
  const p = arrange(w.p);
  const group = nextId(p.groups);
  return takeOut({ ...p, groups: { ...p.groups, [group]: { id: group, name, face, tint, blocks: p.blocks, cables: p.cables } } }, group);
}

/**
 * Lay blocks out left to right in the order sound passes through them, controls just before the
 * block they turn, and blocks that only feed back facing left underneath.
 */
export function arrange(p: Patch): Patch {
  const ids = Object.keys(p.blocks).map(Number);
  const into = new Map<number, number[]>(ids.map((id) => [id, []]));
  const out = new Map<number, number[]>(ids.map((id) => [id, []]));
  for (const c of cablesOf(p)) { into.get(c.to)!.push(c.from); out.get(c.from)!.push(c.to); }

  // Cables that close a loop are left out of the ordering.
  const back = new Set<string>();
  const state = new Map<number, 1 | 2>();
  const visit = (id: number) => {
    state.set(id, 1);
    for (const to of out.get(id)!) {
      if (state.get(to) === 1) back.add(`${id} ${to}`); else if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  const isPin = (id: number) => p.blocks[id]!.type === 'gin';
  for (const id of ids.filter((k) => isPin(k) && p.blocks[k]!.switches.shown === 'cable')) if (!state.has(id)) visit(id);
  for (const id of ids) if (!state.has(id)) visit(id);
  const fwdIn = (id: number) => into.get(id)!.filter((f) => !back.has(`${f} ${id}`));
  const fwdOut = (id: number) => out.get(id)!.filter((t) => !back.has(`${id} ${t}`));

  const col = new Map<number, number>();
  const place = (id: number): number => {
    let c = col.get(id);
    if (c === undefined) col.set(id, c = Math.max(-1, ...fwdIn(id).map(place)) + 1);
    return c;
  };
  ids.forEach(place);
  // Controls move right, to sit next to what they turn.
  const main = new Set<number>();
  const mark = (id: number) => { if (!main.has(id)) { main.add(id); fwdOut(id).forEach(mark); } };
  ids.filter((k) => isPin(k) && p.blocks[k]!.switches.shown === 'cable').forEach(mark);
  for (const id of [...ids].sort((a, b) => col.get(b)! - col.get(a)!)) {
    const to = fwdOut(id);
    if (!main.has(id) && to.length) col.set(id, Math.min(...to.map((t) => col.get(t)!)) - 1);
  }
  const returns = ids.filter((id) => main.has(id) && out.get(id)!.length && !fwdOut(id).length);
  for (const id of returns) col.set(id, Math.max(0, Math.min(...out.get(id)!.map((t) => col.get(t)!)) + 1));

  const columns = new Map<number, number[]>();
  for (const id of ids) { const c = col.get(id)!; columns.set(c, [...(columns.get(c) ?? []), id]); }
  const y = new Map<number, number>(ids.map((id) => [id, main.has(id) ? 0 : 40]));
  const order = [...columns.keys()].sort((a, b) => a - b);
  const settle = (c: number, near: (id: number) => number[]) => {
    const list = columns.get(c)!.map((id) => {
      const ys = near(id).map((k) => y.get(k)!);
      const want = ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : y.get(id)!;
      return { id, want: want + (returns.includes(id) ? 9 : main.has(id) ? 0 : 6) };
    }).sort((a, b) => a.want - b.want || a.id - b.id);
    let floor = -Infinity;
    for (const o of list) { const at = Math.max(o.want, floor); y.set(o.id, at); floor = at + 9; }
    const shift = list.reduce((a, o) => a + y.get(o.id)! - o.want, 0) / list.length;
    for (const o of list) y.set(o.id, y.get(o.id)! - shift);
  };
  for (let round = 0; round < 6; round++) {
    for (const c of order) settle(c, (id) => into.get(id)!);
    for (const c of [...order].reverse()) settle(c, (id) => out.get(id)!);
  }
  // Take out small steps, so a run of blocks reads as one straight line.
  for (const c of order) for (const id of columns.get(c)!) {
    const from = fwdIn(id).filter((f) => main.has(f) === main.has(id))[0];
    if (from === undefined || returns.includes(id)) continue;
    const want = Math.round(y.get(from)!);
    if (Math.abs(want - y.get(id)!) <= 3 && columns.get(c)!.every((o) => o === id || Math.abs(y.get(o)! - want) >= 6)) y.set(id, want);
  }
  const wide = (c: number) => (columns.get(c)!.some((id) => p.blocks[id]!.type === 'delay' || p.blocks[id]!.type === 'group') ? 15 : 12);
  let x = 0;
  const at = new Map<number, number>();
  for (const c of order) { at.set(c, x + Math.floor(wide(c) / 2)); x += wide(c); }
  return {
    ...p, blocks: Object.fromEntries(ids.map((id) => {
      const b = p.blocks[id]!;
      return [id, { ...b, x: at.get(col.get(id)!)! * GRID, y: Math.round(y.get(id)!) * GRID, flip: returns.includes(id) && BLOCK_DEFS[b.type].hasOutput }];
    })),
  };
}
