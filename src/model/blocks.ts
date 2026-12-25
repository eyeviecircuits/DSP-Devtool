// What each block is: its inputs, numbers and switches, and their starting values.
import { FLOAT32_MAX, formatNumber } from './decimal';

export type BlockType =
  | 'delay' | 'add' | 'multiply' | 'curve' | 'smooth' | 'ramp' | 'noise' | 'compare' | 'hold'
  | 'in' | 'out' | 'pot' | 'toggle';

export interface CurveShape {
  kind: 'points';
  /** 0..1 within the block's x and y range. */
  points: [number, number][];
}

export interface Block {
  id: number;
  type: BlockType;
  /** Centre of the symbol, on the grid. */
  x: number;
  y: number;
  /** Drawn facing left. Never affects the sound. */
  flip: boolean;
  /** Values for unconnected inputs, plus the block's other numbers. */
  numbers: Record<string, number>;
  switches: Record<string, string>;
  shape?: CurveShape;
}

export interface NumberDef { key: string; label: string; start: number }
export interface SwitchDef { key: string; label: string; options: string[]; start: string }
export interface BlockDef {
  type: BlockType;
  title: string;
  inputs: NumberDef[];
  numbers: NumberDef[];
  switches: SwitchDef[];
  hasOutput: boolean;
}

const n = (key: string, start = 0, label = key): NumberDef => ({ key, label, start });
const s = (key: string, options: string[], start = options[0]!, label = key): SwitchDef =>
  ({ key, label, options, start });
const def = (type: BlockType, title: string, inputs: NumberDef[], numbers: NumberDef[] = [],
  switches: SwitchDef[] = [], hasOutput = true): BlockDef =>
  ({ type, title, inputs, numbers, switches, hasOutput });

const count = (k: number) => Array.from({ length: k }, (_, i) => String(i + 1));

export const BLOCK_DEFS: Record<BlockType, BlockDef> = {
  in: def('in', 'In', []),
  out: def('out', 'Out', [n('signal')], [], [], false),
  delay: def('delay', 'Delay', [n('signal'), n('time', 1)], [n('max', 48000, 'max length')], [
    s('unit', ['samples', 'ms'], 'samples', 'time unit'),
    s('interp', ['none', 'linear', 'cubic'], 'none', 'interpolation'),
    s('storage', ['float32', 'int16']),
  ]),
  add: def('add', 'Add', [n('a'), n('b')]),
  multiply: def('multiply', 'Multiply', [n('a'), n('b', 1)]),
  curve: def('curve', 'Curve', [n('signal')],
    [n('xmin', -1, 'x min'), n('xmax', 1, 'x max'), n('ymin', -1, 'y min'), n('ymax', 1, 'y max'),
      n('size', 1024, 'table size')],
    [s('outside', ['hold', 'extend', 'wrap'], 'extend', 'outside range'),
      s('join', ['straight', 'smooth'], 'straight', 'join points')]),
  smooth: def('smooth', 'Smooth', [n('signal'), n('amount')], [],
    [s('unit', ['Hz', 'ms', 'coeff'], 'ms')]),
  ramp: def('ramp', 'Ramp', [n('rate'), n('reset')]),
  noise: def('noise', 'Noise', [], [n('seed')]),
  compare: def('compare', 'Compare', [n('a'), n('b')]),
  hold: def('hold', 'Hold', [n('signal'), n('trigger')]),
  pot: def('pot', 'Pot', [], [], [s('index', count(8), '1', 'pot')]),
  toggle: def('toggle', 'Toggle', [], [], [s('index', count(4), '1', 'toggle')]),
};

export const BLOCK_ORDER: BlockType[] = [
  'in', 'out', 'delay', 'add', 'multiply', 'curve', 'smooth', 'ramp', 'noise', 'compare', 'hold',
  'pot', 'toggle',
];

export function newBlock(id: number, type: BlockType, x: number, y: number): Block {
  const d = BLOCK_DEFS[type];
  const b: Block = {
    id, type, x, y, flip: false,
    numbers: Object.fromEntries([...d.inputs, ...d.numbers].map((p) => [p.key, p.start])),
    switches: Object.fromEntries(d.switches.map((p) => [p.key, p.start])),
  };
  if (type === 'curve') b.shape = { kind: 'points', points: [[0, 0], [1, 1]] };
  return b;
}

/** Blocks and cable segments sit on multiples of this. */
export const GRID = 22;
export const snap = (v: number) => Math.round(v / GRID) * GRID || 0;

export const SAMPLE_RATE = 48000;
export const DELAY_BUDGET = 512 * 1024;

export const minDelay = (b: Block) => (b.switches.interp === 'cubic' ? 2 : 1);
/** Cubic reads one sample past the longest delay, so it stores one more. */
export const delayBytes = (b: Block) =>
  b.type === 'delay' ? (b.numbers.max! + (b.switches.interp === 'cubic' ? 1 : 0)) * (b.switches.storage === 'int16' ? 2 : 4) : 0;
export const formatKB = (bytes: number) => `${formatNumber(Math.round(bytes / 1024 * 100) / 100)} KB`;

/** Why a value can't be used, or null. Only limits that really exist are listed here. */
export function numberProblem(b: Block, key: string, v: number): string | null {
  if (!Number.isFinite(v) || Math.abs(v) > FLOAT32_MAX) return 'too large for a 32-bit float';
  const whole = (lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi ? null : `whole number, ${lo} to ${hi}`;
  if (b.type === 'delay' && key === 'max') return whole(minDelay(b), 0x7fffffff);
  if (b.type === 'noise' && key === 'seed') return whole(0, 0xffffffff);
  if (b.type === 'curve') {
    if (key === 'size') return whole(2, 0x7fffffff);
    if (key === 'xmin' && !(v < b.numbers.xmax!)) return `must be below x max (${formatNumber(b.numbers.xmax!)})`;
    if (key === 'xmax' && !(v > b.numbers.xmin!)) return `must be above x min (${formatNumber(b.numbers.xmin!)})`;
  }
  return null;
}

/** Blocks that make sound so far. The rest output 0. */
const SOUNDING: BlockType[] = ['in', 'out', 'delay', 'add', 'multiply'];
export const NO_SOUND = 'no sound until Stage 3';

/** Notes that must stand out, and that the block itself always shows. */
export const isWarning = (note: string) => note === NO_SOUND || /^(CLIPS|held)/.test(note);

/** Real limits and units, shown on the block and in the inspector. */
export function limitNotes(b: Block, timeConnected: boolean): string[] {
  return SOUNDING.includes(b.type) ? unitNotes(b, timeConnected) : [NO_SOUND, ...unitNotes(b, timeConnected)];
}

function unitNotes(b: Block, timeConnected: boolean): string[] {
  if (b.type === 'delay') {
    const min = minDelay(b);
    const max = b.numbers.max!;
    const notes = [`time ${min}..${formatNumber(max)} smp`];
    const t = b.numbers.time! * (b.switches.unit === 'ms' ? SAMPLE_RATE / 1000 : 1);
    if (!timeConnected && t < min) notes.push(`held at min ${min} smp`);
    if (!timeConnected && t > max) notes.push(`held at max ${formatNumber(max)}`);
    if (b.switches.interp === 'none') notes.push('rounds to nearest smp');
    if (b.switches.interp === 'cubic') notes.push('cubic: Lagrange');
    if (b.switches.storage === 'int16') notes.push('CLIPS at -1 and 1');
    return notes;
  }
  if (b.type === 'smooth') {
    if (b.switches.unit === 'ms') return ['ms to 63% of a step', '0 = no smoothing'];
    if (b.switches.unit === 'coeff') return ['1 = no smoothing', '0 = output frozen'];
    return ['0 = output frozen'];
  }
  if (b.type === 'ramp') return ['rate in Hz'];
  return [];
}
