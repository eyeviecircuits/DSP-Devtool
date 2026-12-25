// The effects that come with the app. Each is an ordinary group: a starting point to play, open
// and change. Every slider runs from 0 to 1, so a pot, an lfo or a follow can turn any of them;
// the Curve next to each slider's input turns that into real units.
import { GRID, newBlock } from './blocks';
import type { BlockType } from './blocks';
import { addCopy, bringIn, takeOut } from './groups';
import type { Saved } from './groups';
import { connect, emptyPatch, nextId } from './patch';
import type { Patch } from './patch';

interface Options { n?: Record<string, number>; s?: Record<string, string>; f?: string; flip?: boolean }

class Builder {
  p: Patch = emptyPatch();
  add(type: BlockType, x: number, y: number, o: Options = {}): number {
    const id = nextId(this.p.blocks);
    const b = newBlock(id, type, x * GRID, y * GRID);
    Object.assign(b.numbers, o.n);
    Object.assign(b.switches, o.s);
    if (o.f) b.shape = { kind: 'formula', text: o.f };
    b.flip = !!o.flip;
    this.p = { ...this.p, blocks: { ...this.p.blocks, [id]: b } };
    return id;
  }
  /** Connect blocks in a row, each to the next one's first input unless it is named. */
  wire(...steps: (number | [id: number, input: string])[]) {
    for (let i = 0; i + 1 < steps.length; i++) {
      const from = steps[i]!;
      const to = steps[i + 1]!;
      const [id, input] = typeof to === 'number' ? [to, ['add', 'multiply', 'compare'].includes(this.p.blocks[to]!.type) ? 'a' : this.p.blocks[to]!.type === 'ramp' ? 'rate' : 'signal'] : to;
      this.p = connect(this.p, typeof from === 'number' ? from : from[0], id, input);
    }
  }
  input(name: string, x: number, y: number): number {
    const id = this.add('gin', x, y);
    this.p.blocks[id]!.title = name;
    return id;
  }
  /** A slider, the Curve that gives it real units, and a Smooth so that moving it doesn't click. */
  slider(name: string, start: number, formula: string, range: [number, number], x: number, y: number, ms = 20): number {
    const pin = this.input(name, x, y);
    this.p.blocks[pin]!.numbers.start = start;
    this.p.blocks[pin]!.switches.shown = 'slider';
    const curve = this.add('curve', x + 7, y, { f: formula, n: { xmin: 0, ymin: range[0], ymax: range[1], size: 256 }, s: { outside: 'hold' } });
    this.wire(pin, curve);
    if (!ms) return curve;
    const smooth = this.add('smooth', x + 15, y, { n: { amount: ms } });
    this.wire(curve, smooth);
    return smooth;
  }
  output(from: number, x: number, y: number) { this.wire(from, this.add('gout', x, y)); }
  /** A copy of another effect inside this one. */
  use(s: Saved, x: number, y: number): number {
    const there = bringIn(this.p, s);
    const made = addCopy(there.patch, there.group, x * GRID, y * GRID);
    this.p = made.patch;
    return made.id;
  }
  port(id: number, label: string): [number, string] { return [id, this.p.blocks[id]!.ports!.find((n) => n.label === label)!.key]; }
}

function effect(name: string, build: (b: Builder) => void): Saved {
  const b = new Builder();
  build(b);
  const group = nextId(b.p.groups);
  return takeOut({ ...b.p, groups: { ...b.p.groups, [group]: { id: group, name, blocks: b.p.blocks, cables: b.p.cables } } }, group);
}

const level = (b: Builder, from: number, start: number, x: number, y = 0) => {
  const k = b.slider('level', start, 'x^2', [0, 1], x - 19, 10);
  const v = b.add('multiply', x, y);
  b.wire(from, v);
  b.wire(k, [v, 'b']);
  return v;
};

/** Fade between dry and wet. */
const mix = (b: Builder, dry: number, wet: number, start: number, x: number, y: number) => {
  const k = b.slider('mix', start, 'x', [0, 1], x - 24, y + 24);
  const rest = b.add('curve', x - 2, y + 16, { f: '1-x', n: { xmin: 0, ymin: 0, size: 2 } });
  const d = b.add('multiply', x + 5, y);
  const w = b.add('multiply', x + 5, y + 8);
  const sum = b.add('add', x + 13, y);
  b.wire(dry, d, sum);
  b.wire(wet, w, [sum, 'b']);
  b.wire(k, rest, [d, 'b']);
  b.wire(k, [w, 'b']);
  return sum;
};

const drive = effect('drive', (b) => {
  const i = b.input('in', 0, 0);
  const push = b.add('multiply', 20, 0);
  const shape = b.add('curve', 28, 0, { f: 'tanh(x)', n: { xmin: -10, xmax: 10, size: 4096 }, s: { outside: 'hold' } });
  const tone = b.add('smooth', 48, 0, { s: { unit: 'Hz' } });
  b.wire(i, push, shape, tone);
  b.wire(b.slider('drive', 0.5, '1+99*x^2', [1, 100], 1, 10), [push, 'b']);
  b.wire(b.slider('tone', 0.6, '200+11800*x^2', [200, 12000], 28, 10), [tone, 'amount']);
  b.output(level(b, tone, 0.45, 76), 83, 0);
});

const fold = effect('fold', (b) => {
  const i = b.input('in', 0, 0);
  const push = b.add('multiply', 20, 0);
  const shape = b.add('curve', 28, 0, { f: 'sin(x)', n: { xmin: -40, xmax: 40, size: 8192 }, s: { outside: 'wrap' } });
  b.wire(i, push, shape);
  b.wire(b.slider('fold', 0.4, '1+79*x^2', [1, 80], 1, 10), [push, 'b']);
  b.output(level(b, shape, 0.4, 54), 61, 0);
});

const crush = effect('crush', (b) => {
  const i = b.input('in', 0, 0);
  const hold = b.add('hold', 22, 0);
  const up = b.add('multiply', 36, 0);
  const round = b.add('curve', 44, 0, { f: 'round(x)', n: { xmin: -64, xmax: 64, ymin: -64, ymax: 64, size: 16384 }, s: { outside: 'hold' } });
  const down = b.add('multiply', 66, 0);
  b.wire(i, hold, up, round, down);
  const rate = b.slider('rate', 0.45, '300+23700*x^2', [300, 24000], -10, 10);
  const clock = b.add('ramp', 13, 10);
  const half = b.add('compare', 20, 11, { n: { b: 0.5 } });
  b.wire(rate, clock, half, [hold, 'trigger']);
  const steps = b.slider('grit', 0.4, '64-62*sqrt(x)', [2, 64], 26, 18);
  const inverse = b.add('curve', 53, 18, { f: '1/x', n: { xmin: 2, xmax: 64, ymin: 0, ymax: 0.5 }, s: { outside: 'hold' } });
  b.wire(steps, [up, 'b']);
  b.wire(steps, inverse, [down, 'b']);
  b.output(down, 73, 0);
});

const ring = effect('ring', (b) => {
  const i = b.input('in', 0, 0);
  const times = b.add('multiply', 34, 8);
  b.wire(i, times);
  const osc = b.add('ramp', 20, 18);
  const sine = b.add('curve', 28, 18, { f: 'sin(2*pi*x)', n: { xmin: 0, size: 4096 } });
  b.wire(b.slider('pitch', 0.4, '20+2980*x^3', [20, 3000], -3, 18), osc, sine, [times, 'b']);
  b.output(mix(b, i, times, 0.7, 60, 0), 79, 0);
});

const tremolo = effect('tremolo', (b) => {
  const i = b.input('in', 0, 0);
  const times = b.add('multiply', 52, 0);
  b.wire(i, times);
  const osc = b.add('ramp', 20, 10);
  const dip = b.add('curve', 28, 10, { f: '0.5*cos(2*pi*x)-0.5', n: { xmin: 0 } });
  const deep = b.add('multiply', 36, 10);
  const one = b.add('add', 43, 10, { n: { b: 1 } });
  b.wire(b.slider('speed', 0.45, '0.3+17.7*x^2', [0.3, 18], -3, 10), osc, dip, deep, one, [times, 'b']);
  b.wire(b.slider('depth', 0.75, 'x', [0, 1], 16, 20), [deep, 'b']);
  b.output(times, 59, 0);
});

/** Two one-sample loops: a state variable low-pass whose edge can ring. */
const filter = effect('filter', (b) => {
  const i = b.input('in', 0, 0);
  const less = b.add('add', 22, 0);
  const high = b.add('add', 30, 0);
  const f2 = b.add('multiply', 38, 0);
  const band = b.add('add', 46, 0);
  const f1 = b.add('multiply', 56, 0);
  const low = b.add('add', 64, 0);
  const minus = b.add('multiply', 42, -8, { flip: true, n: { b: -1 } });
  const damp = b.add('multiply', 38, 8, { flip: true });
  b.wire(i, less, high, f2, band);
  b.wire(f1, low);
  b.wire(low, minus, [less, 'b']);
  b.wire(damp, [high, 'b']);
  const edge = b.slider('cutoff', 0.5, '2*sin(pi*(60+6940*x^2)/48000)', [0, 1], 14, 18);
  b.wire(edge, [f2, 'b']);
  b.wire(edge, [f1, 'b']);
  b.wire(b.slider('ring', 0.4, '1.3*x-1.4', [-1.4, 0], 14, 26), [damp, 'b']);
  // These close the loops, so they carry the one-sample delays.
  b.wire(band, f1);
  b.wire(band, damp);
  b.wire(band, [band, 'b']);
  b.wire(low, [low, 'b']);
  b.output(low, 72, 0);
});

const wah = effect('wah', (b) => {
  const i = b.input('in', 0, 0);
  const inner = b.use(filter, 58, 0);
  b.wire(i, b.port(inner, 'in'));
  const size = b.add('curve', 6, 12, { f: 'abs(x)' });
  const slow = b.add('smooth', 14, 12, { n: { amount: 35 } });
  const sense = b.add('multiply', 24, 12);
  const base = b.add('add', 42, 12);
  b.wire(i, size, slow, sense, base, b.port(inner, 'cutoff'));
  b.wire(b.slider('sense', 0.5, '14*x^2', [0, 14], 4, 22), [sense, 'b']);
  b.wire(b.slider('from', 0.25, '0.7*x', [0, 0.7], 26, 22), [base, 'b']);
  const ringing = b.slider('ring', 0.75, 'x', [0, 1], 34, 30, 0);
  b.wire(ringing, b.port(inner, 'ring'));
  b.output(inner, 69, 0);
});

const delay = effect('delay', (b) => {
  const i = b.input('in', 0, 0);
  const back = b.add('add', 20, 8);
  const line = b.add('delay', 32, 8, { n: { max: 36000 }, s: { interp: 'linear', unit: 'ms' } });
  const dark = b.add('smooth', 36, 16, { flip: true, s: { unit: 'Hz' } });
  const again = b.add('multiply', 26, 16, { flip: true });
  const wet = b.add('multiply', 52, 8);
  const sum = b.add('add', 60, 0);
  b.wire(i, sum);
  b.wire(i, back, line, wet, [sum, 'b']);
  b.wire(line, dark, again, [back, 'b']);
  b.wire(b.slider('time', 0.65, '20+730*x^2', [20, 750], 6, 38, 150), [line, 'time']);
  b.wire(b.slider('repeats', 0.5, '0.95*x', [0, 0.95], 4, 24), [again, 'b']);
  b.wire(b.slider('tone', 0.5, '300+9700*x^2', [300, 10000], 18, 31), [dark, 'amount']);
  b.wire(b.slider('mix', 0.5, 'x', [0, 1], 36, 24), [wet, 'b']);
  b.output(sum, 67, 0);
});

const reverb = effect('reverb', (b) => {
  const i = b.input('in', 0, 0);
  const quiet = b.add('multiply', 22, 8, { n: { b: 0.3 } });
  b.wire(i, quiet);
  const size = b.slider('size', 0.6, '0.7+0.28*x', [0.7, 0.98], 4, 78);
  const tone = b.slider('tone', 0.5, '500+9500*x^2', [500, 10000], 4, 86);
  const combs = [1557, 1617, 1491, 1422].map((time, k) => {
    const y = 8 + k * 17;
    const a = b.add('add', 30, y);
    const d = b.add('delay', 41, y, { n: { time, max: time } });
    const s = b.add('smooth', 45, y + 8, { flip: true, s: { unit: 'Hz' } });
    const g = b.add('multiply', 36, y + 8, { flip: true });
    b.wire(quiet, a, d, s, g, [a, 'b']);
    b.wire(size, [g, 'b']);
    b.wire(tone, [s, 'amount']);
    return d;
  });
  const s3 = b.add('add', 54, 42);
  const s2 = b.add('add', 59, 25);
  const s1 = b.add('add', 64, 8);
  b.wire(combs[2]!, s3, [s2, 'b']);
  b.wire(combs[3]!, [s3, 'b']);
  b.wire(combs[1]!, s2, [s1, 'b']);
  b.wire(combs[0]!, s1);
  let from = s1;
  [556, 225].forEach((time, k) => {
    const x = 71 + k * 32;
    const v = b.add('add', x, 8);
    const d = b.add('delay', x + 10, 8, { n: { time, max: time } });
    const y = b.add('add', x + 23, 8);
    const g1 = b.add('multiply', x + 9, 15, { flip: true, n: { b: 0.5 } });
    const g2 = b.add('multiply', x + 11, 21, { n: { b: -0.5 } });
    b.wire(from, v, d, y);
    b.wire(d, g1, [v, 'b']);
    b.wire(v, g2, [y, 'b']);
    from = y;
  });
  const wet = b.add('multiply', 134, 8);
  const sum = b.add('add', 142, 0);
  b.wire(from, wet, [sum, 'b']);
  b.wire(i, sum);
  b.wire(b.slider('mix', 0.45, 'x', [0, 1], 114, 28), [wet, 'b']);
  b.output(sum, 149, 0);
});

const chorus = effect('chorus', (b) => {
  const i = b.input('in', 0, 0);
  const line = b.add('delay', 52, 8, { n: { max: 1000 }, s: { interp: 'cubic' } });
  b.wire(i, line);
  const osc = b.add('ramp', 20, 18);
  const sine = b.add('curve', 28, 18, { f: 'sin(2*pi*x)', n: { xmin: 0 } });
  const deep = b.add('multiply', 36, 18);
  const base = b.add('add', 43, 18, { n: { b: 420 } });
  b.wire(b.slider('speed', 0.35, '0.05+5.95*x^2', [0.05, 6], -3, 18), osc, sine, deep, base, [line, 'time']);
  b.wire(b.slider('depth', 0.45, '400*x^2', [0, 400], 16, 28), [deep, 'b']);
  b.output(mix(b, i, line, 0.5, 78, 0), 97, 0);
});

const volume = effect('volume', (b) => {
  const i = b.input('in', 0, 0);
  const v = b.add('multiply', 20, 0);
  b.wire(i, v);
  b.wire(b.slider('level', 0.5, '4*x^2', [0, 4], 1, 10), [v, 'b']);
  b.output(v, 27, 0);
});

// Movers give a value from 0 to 1, to turn other blocks' sliders.

const lfo = effect('lfo', (b) => {
  const osc = b.add('ramp', 20, 0);
  const sine = b.add('curve', 28, 0, { f: '0.5*sin(2*pi*x)', n: { xmin: 0 } });
  const deep = b.add('multiply', 38, 0);
  const sum = b.add('add', 46, 0);
  b.wire(b.slider('speed', 0.35, '0.05+11.95*x^2', [0.05, 12], -3, 0), osc, sine, deep, sum);
  b.wire(b.slider('amount', 0.5, 'x', [0, 1], 18, 10), [deep, 'b']);
  b.wire(b.slider('around', 0.5, 'x', [0, 1], 26, 18), [sum, 'b']);
  b.output(sum, 53, 0);
});

const follow = effect('follow', (b) => {
  const i = b.input('in', 0, 0);
  const size = b.add('curve', 8, 0, { f: 'abs(x)' });
  const slow = b.add('smooth', 30, 0);
  const sense = b.add('multiply', 48, 0);
  const cap = b.add('curve', 56, 0, { f: 'min(x,1)', n: { xmin: 0, ymin: 0, xmax: 2 }, s: { outside: 'hold' } });
  b.wire(i, size, slow, sense, cap);
  b.wire(b.slider('slowness', 0.35, '2+498*x^2', [2, 500], 11, 10), [slow, 'amount']);
  b.wire(b.slider('sense', 0.5, '40*x^2', [0, 40], 29, 18), [sense, 'b']);
  b.output(cap, 64, 0);
});

const random = effect('random', (b) => {
  const noise = b.add('noise', 28, 0);
  const pick = b.add('hold', 36, 0);
  const osc = b.add('ramp', 20, 10);
  const half = b.add('compare', 28, 11, { n: { b: 0.5 } });
  const slow = b.add('smooth', 56, 0);
  const deep = b.add('multiply', 66, 0);
  const sum = b.add('add', 74, 0);
  b.wire(noise, pick, slow, deep, sum);
  b.wire(b.slider('speed', 0.4, '0.2+19.8*x^2', [0.2, 20], -3, 10), osc, half, [pick, 'trigger']);
  b.wire(b.slider('glide', 0.3, '1000*x^2', [0, 1000], 37, 18), [slow, 'amount']);
  b.wire(b.slider('amount', 0.5, '0.5*x', [0, 0.5], 47, 26), [deep, 'b']);
  b.wire(b.slider('around', 0.5, 'x', [0, 1], 55, 34), [sum, 'b']);
  b.output(sum, 81, 0);
});

export const EFFECTS: Saved[] = [drive, fold, filter, wah, delay, reverb, chorus, tremolo, crush, ring, volume];
export const MOVERS: Saved[] = [lfo, follow, random];
export const nameOf = (s: Saved) => s.groups[s.group]!.name;
