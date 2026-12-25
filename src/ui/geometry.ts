// Where everything on a block sits, in canvas units (1 unit = 1 pt at zoom 1).
import { BLOCK_DEFS, delayBytes, formatKB, isWarning, limitNotes, minDelay } from '../model/blocks';
import type { Block } from '../model/blocks';
import { formatNumber } from '../model/decimal';
import { blockName, cableInto } from '../model/patch';
import type { Cable, Patch } from '../model/patch';

export const WIDTH = 160;
export const HEAD = 28; // title and output port
export const ROW = 44; // between input ports, so each one is a full touch target
export const LINE = 14;
export const PLOT = 40;
const FIRST = 36; // first input port, close under the title
const PAD = 6;

export interface Point { x: number; y: number }
export interface Port extends Point { block: number; input: string | null } // null input = the output

export interface TextLine { label: string; value?: string; loud?: boolean }

const inputCount = (b: Block) => BLOCK_DEFS[b.type].inputs.length;

export const inputPort = (b: Block, i: number): Port =>
  ({ block: b.id, input: BLOCK_DEFS[b.type].inputs[i]!.key, x: b.x, y: b.y + FIRST + ROW * i });
export const outputPort = (b: Block): Port | null =>
  BLOCK_DEFS[b.type].hasOutput ? { block: b.id, input: null, x: b.x + WIDTH, y: b.y + HEAD / 2 } : null;

export function portsOf(b: Block): Port[] {
  const ports = BLOCK_DEFS[b.type].inputs.map((_, i) => inputPort(b, i));
  const out = outputPort(b);
  return out ? [...ports, out] : ports;
}

export function cableEnds(p: Patch, c: Cable): [Point, Point] {
  const to = p.blocks[c.to]!;
  const i = BLOCK_DEFS[to.type].inputs.findIndex((n) => n.key === c.input);
  return [outputPort(p.blocks[c.from]!)!, inputPort(to, i)];
}

/** The four Bézier points of a cable. */
export function cableCurve(a: Point, b: Point): [Point, Point, Point, Point] {
  const bend = Math.min(220, Math.max(30, Math.hypot(b.x - a.x, b.y - a.y) / 2));
  return [a, { x: a.x + bend, y: a.y }, { x: b.x - bend, y: b.y }, b];
}

export function curveAt([a, b, c, d]: [Point, Point, Point, Point], t: number): Point {
  const u = 1 - t;
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t] as const;
  return {
    x: k[0] * a.x + k[1] * b.x + k[2] * c.x + k[3] * d.x,
    y: k[0] * a.y + k[1] * b.y + k[2] * c.y + k[3] * d.y,
  };
}

/** Bottom of the input rows, where the settings start. */
export const bodyTop = (b: Block) => (inputCount(b) ? FIRST + ROW * (inputCount(b) - 1) + 20 : HEAD);
/** The input row at a height within the block, or -1. */
export const rowAt = (b: Block, y: number) => (y < HEAD || y >= bodyTop(b) ? -1 : Math.round((y - FIRST) / ROW));

/** What an input row shows: its cable's source, or the number used without one. */
export function inputValue(p: Patch, b: Block, key: string): string {
  const c = cableInto(p, b.id, key);
  return c ? `<${blockName(p.blocks[c.from]!)}` : formatNumber(b.numbers[key]!);
}

/** Everything below the input rows: every setting, kept short. The panel spells them out. */
export function textLines(p: Patch, b: Block): TextLine[] {
  const w = b.switches;
  const n = (key: string) => formatNumber(b.numbers[key]!);
  const lines: TextLine[] = [];
  if (b.type === 'pot') lines.push({ label: 'position', value: formatNumber(p.pots[Number(w.index) - 1]!) });
  if (b.type === 'toggle') lines.push({ label: 'position', value: String(p.toggles[Number(w.index) - 1]!) });
  if (b.type === 'delay') {
    lines.push({ label: `${w.unit} ${w.interp} ${w.storage}` },
      { label: `${minDelay(b)}..${n('max')}`, value: formatKB(delayBytes(b)) });
  }
  if (b.type === 'curve') {
    const x = `x ${n('xmin')}..${n('xmax')}`;
    const y = `y ${n('ymin')}..${n('ymax')}`;
    if (x.length + y.length <= 20) lines.push({ label: x, value: y });
    else lines.push({ label: x }, { label: y });
    lines.push({ label: `${w.outside} ${w.join}`, value: n('size') });
  }
  if (b.type === 'smooth') lines.push({ label: 'unit', value: w.unit! });
  if (b.type === 'ramp') lines.push({ label: 'rate in Hz' });
  if (b.type === 'noise') lines.push({ label: 'seed', value: n('seed') });
  for (const label of limitNotes(b, !!cableInto(p, b.id, 'time'))) if (isWarning(label)) lines.push({ label, loud: true });
  return lines;
}

export function blockHeight(p: Patch, b: Block): number {
  const lines = textLines(p, b).length;
  return bodyTop(b) + (b.shape ? PLOT + PAD : 0) + (lines ? lines * LINE + PAD : 0);
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
export const blockBox = (p: Patch, b: Block): Box =>
  ({ x0: b.x, y0: b.y, x1: b.x + WIDTH, y1: b.y + blockHeight(p, b) });

export function patchBox(p: Patch): Box | null {
  const boxes = Object.values(p.blocks).map((b) => blockBox(p, b));
  if (!boxes.length) return null;
  return {
    x0: Math.min(...boxes.map((b) => b.x0)), y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)), y1: Math.max(...boxes.map((b) => b.y1)),
  };
}
