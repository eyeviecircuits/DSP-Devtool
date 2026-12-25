// What each block is: its inputs, numbers and switches, and their starting values.
import { formulaProblem } from './curve';
import { FLOAT32_MAX, formatNumber } from './decimal';

export type BlockType =
  | 'delay' | 'add' | 'multiply' | 'curve' | 'smooth' | 'ramp' | 'noise' | 'compare' | 'hold'
  | 'in' | 'out' | 'pot' | 'toggle'
  // A copy of a group, and the ends seen inside one.
  | 'group' | 'gin' | 'gout';

/** Drawn values and points are 0..1 within the block's x and y range. A formula gives y itself. */
export type CurveShape =
  | { kind: 'points'; points: [number, number][] }
  | { kind: 'drawn'; values: number[] }
  | { kind: 'formula'; text: string };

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
  /** group: which one this is a copy of. Its title and inputs are kept in step by settle() in groups.ts. */
  group?: number;
  title?: string; // group: its name; gin: the input's name; curve: the unit its values are shown in
  ports?: NumberDef[];
  /** group: switched off, so its first cable input goes straight through. */
  off?: boolean;
}

/** The input that carries a group's main signal: its first that isn't a slider. */
export const mainInput = (b: Block) => b.ports?.find((n) => !n.slider)?.key;

export const inputsOf = (b: Block): NumberDef[] => b.ports ?? BLOCK_DEFS[b.type].inputs;

/** slider: shown on a group as a slider from 0 to 1 instead of a plain input. */
export interface NumberDef { key: string; label: string; start: number; slider?: boolean; unit?: string }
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
      s('join', ['straight', 'smooth'], 'straight', 'join points'),
      s('quality', ['1x', '2x', '4x'], '1x', 'oversampling')]),
  smooth: def('smooth', 'Smooth', [n('signal'), n('amount')], [],
    [s('unit', ['Hz', 'ms', 'coeff'], 'ms')]),
  ramp: def('ramp', 'Ramp', [n('rate'), n('reset')]),
  noise: def('noise', 'Noise', [], [n('seed')]),
  compare: def('compare', 'Compare', [n('a'), n('b')]),
  hold: def('hold', 'Hold', [n('signal'), n('trigger')]),
  pot: def('pot', 'Pot', [], [], [s('index', count(8), '1', 'pot')]),
  toggle: def('toggle', 'Toggle', [], [], [s('index', count(4), '1', 'toggle')]),
  group: def('group', 'Group', []),
  gin: def('gin', 'Input', [], [n('start', 0, 'starts at')], [s('shown', ['cable', 'slider'], 'cable', 'shown as')]),
  gout: def('gout', 'Output', [n('signal')], [], [], false),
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
    if (key === 'size' && whole(2, 0x7fffffff)) return whole(2, 0x7fffffff);
    if (key === 'xmin' && !(Math.fround(v) < Math.fround(b.numbers.xmax!))) return `must be below x max (${formatNumber(b.numbers.xmax!)})`;
    if (key === 'xmax' && !(Math.fround(v) > Math.fround(b.numbers.xmin!))) return `must be above x min (${formatNumber(b.numbers.xmin!)})`;
    if (b.shape?.kind === 'formula' && ['size', 'xmin', 'xmax'].includes(key)) {
      return formulaProblem(b.shape.text, { ...b.numbers, [key]: v });
    }
  }
  return null;
}

/** Notes that must stand out, and that the block itself always shows. */
export const isWarning = (note: string) => /^(CLIPS|held)/.test(note);

/** Real limits and units, shown on the block and in the inspector. */
export function limitNotes(b: Block, timeConnected: boolean): string[] {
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
    if (b.switches.unit === 'ms') return ['ms to 63% of a step', '0 or less = no smoothing'];
    if (b.switches.unit === 'coeff') return ['1 = no smoothing, 0 = frozen', 'below 0 or above 2 runs away'];
    return ['0 or less = output frozen'];
  }
  if (b.type === 'ramp') return ['rate in Hz'];
  if (b.type === 'curve' && b.switches.quality !== '1x') return ['oversampled: a few samples late'];
  return [];
}
