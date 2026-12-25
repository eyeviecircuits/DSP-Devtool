// The size of each symbol and where its inputs and output are, facing right.
// Everything a cable can touch is on the grid, so level blocks give straight cables.
import { BLOCK_DEFS, GRID, inputsOf, mainInput, delayBytes, formatKB, isWarning, limitNotes, minDelay } from '../model/blocks';
import type { Block, BlockType } from '../model/blocks';
import { formatNumber } from '../model/decimal';
import { cableInto } from '../model/patch';
import type { Patch } from '../model/patch';

export interface Point { x: number; y: number }
export interface Box { x0: number; y0: number; x1: number; y1: number }

/** A connection point. The tip touches the symbol; the tail, one grid step out, is what a finger grabs. */
export interface Port { block: number; input: string | null; tip: Point; tail: Point; below: boolean }

interface Shape { w0: number; w1: number; h: number; h1?: number; tip?: number; below?: { key: string; x: number }; rows?: number[] }
// w0, w1: extent left and right of the centre. h: half height (h1: below the centre, if different). tip: where lines meet a symbol smaller than its box.
const SHAPES: Record<Exclude<BlockType, 'group'>, Shape> = {
  gin: { w0: 22, w1: 22, h: 22, tip: 5 },
  gout: { w0: 22, w1: 22, h: 22, tip: 5 },
  in: { w0: 22, w1: 22, h: 22, tip: 5 },
  out: { w0: 22, w1: 22, h: 22, tip: 5 },
  delay: { w0: 66, w1: 66, h: 22, below: { key: 'time', x: -44 } },
  add: { w0: 22, w1: 22, h: 22, below: { key: 'b', x: 0 } },
  multiply: { w0: 22, w1: 22, h: 22, below: { key: 'b', x: 0 } },
  curve: { w0: 44, w1: 44, h: 33 },
  smooth: { w0: 44, w1: 44, h: 22, below: { key: 'amount', x: 0 } },
  ramp: { w0: 44, w1: 44, h: 22, below: { key: 'reset', x: 0 } },
  noise: { w0: 22, w1: 22, h: 22 },
  compare: { w0: 22, w1: 44, h: 38, rows: [-22, 22] },
  hold: { w0: 44, w1: 44, h: 22, below: { key: 'trigger', x: 0 } },
  pot: { w0: 22, w1: 22, h: 22 },
  toggle: { w0: 22, w1: 22, h: 22 },
};

/** A group is a big block: its name and live output on top, then a row for each input after the main one. */
export const PIECE = { half: 132, top: 88, first: 66, row: 44, face: { top: -58, bottom: 38 } };
function shapeOf(b: Block): Shape {
  if (b.type !== 'group') return SHAPES[b.type];
  const main = mainInput(b);
  let row = 0;
  const rows = b.ports!.map((n) => (n.key === main ? 0 : PIECE.first + row++ * PIECE.row));
  return { w0: PIECE.half, w1: PIECE.half, h: PIECE.top, h1: row ? PIECE.first + (row - 1) * PIECE.row + GRID + 4 : PIECE.first - GRID, rows };
}

/** Where a group's sliders are. They run left to right even when it is flipped. */
export function slidersOf(b: Block): { key: string; label: string; box: Box }[] {
  if (b.type !== 'group') return [];
  const { rows } = shapeOf(b);
  return b.ports!.flatMap((n, i) => (n.slider ? [{
    key: n.key, label: n.label,
    box: { x0: b.x - PIECE.half + 14, x1: b.x + PIECE.half - 14, y0: b.y + rows![i]! - 17, y1: b.y + rows![i]! + 17 },
  }] : []));
}

export function portsOf(b: Block): Port[] {
  const s = shapeOf(b);
  const d = b.flip ? -1 : 1;
  const at = (x: number, y: number): Point => ({ x: b.x + d * x, y: b.y + y });
  const side = inputsOf(b).filter((n) => n.key !== s.below?.key);
  const ports: Port[] = side.map((n, i) => {
    const y = s.rows?.[i] ?? 0;
    return { block: b.id, input: n.key, tip: at(-(s.tip ?? s.w0), y), tail: at(-s.w0 - GRID, y), below: false };
  });
  if (s.below) ports.push({ block: b.id, input: s.below.key, tip: at(s.below.x, s.h), tail: at(s.below.x, s.h + GRID), below: true });
  if (BLOCK_DEFS[b.type].hasOutput) ports.push({ block: b.id, input: null, tip: at(s.tip ?? s.w1, 0), tail: at(s.w1 + GRID, 0), below: false });
  return ports;
}

export const findPort = (b: Block, input: string | null) => portsOf(b).find((p) => p.input === input)!;

/** The symbol itself. */
export function bodyBox(b: Block): Box {
  const s = shapeOf(b);
  const [l, r] = b.flip ? [s.w1, s.w0] : [s.w0, s.w1];
  return { x0: b.x - l, y0: b.y - s.h, x1: b.x + r, y1: b.y + (s.h1 ?? s.h) };
}

/** Text beside a symbol. x and align are for a block facing right, and mirror when it is flipped. */
export interface Label { x: number; y: number; text: string; align: 'left' | 'right' | 'center'; tone: 'dim' | 'value' | 'warn' }

/** True when the gain triangle has room for its number. */
export const fitsInside = (text: string) => text.length <= 3;

/** Every value the symbol does not show itself. */
export function labelsOf(p: Patch, b: Block): Label[] {
  const s = shapeOf(b);
  const w = b.switches;
  const num = (key: string) => formatNumber(b.numbers[key]!);
  const open = (key: string) => !cableInto(p, b.id, key);
  const out: Label[] = [];
  const unit = b.type === 'smooth' ? ` ${w.unit}` : '';

  // Side inputs: name and number above the stub. Connected ones need no label, except Ramp's rate.
  const side = inputsOf(b).filter((n) => n.key !== s.below?.key);
  side.forEach((n, i) => {
    const y = (s.rows?.[i] ?? 0) - 11;
    const x = -(b.type === 'out' || b.type === 'gout' ? 24 : s.w0 + 5); // clear of y[n]
    if (n.slider) return;
    if (b.type === 'ramp') out.push({ x, y, text: open('rate') ? `rate ${num('rate')} Hz` : 'rate Hz', align: 'right', tone: 'value' });
    else if (open(n.key)) out.push({ x, y, text: b.type === 'compare' || (b.type === 'group' && n.key !== mainInput(b)) ? num(n.key) : `${n.label} ${num(n.key)}`, align: 'right', tone: 'value' });
  });

  // The input from below, then the block's settings.
  let y = s.h + 13;
  const x = s.below ? s.below.x + 9 : 0;
  const align = s.below ? 'left' : 'center';
  const line = (text: string, tone: Label['tone'] = 'dim') => { out.push({ x, y, text, align, tone }); y += 13; };
  if (b.type === 'delay') {
    out.push({ x: x - 18, y, text: 'time', align: 'right', tone: 'dim' });
    line(`${w.unit} ${w.interp} ${w.storage}`);
    line(`${minDelay(b)}..${num('max')}  ${formatKB(delayBytes(b))}`);
  } else if (s.below) {
    const { key } = s.below;
    const shown = b.type === 'multiply' && fitsInside(num(key));
    if (open(key) && !shown) line(`${key} ${num(key)}${unit}`, 'value'); else line(key + (open(key) ? '' : unit));
  }
  if (b.type === 'curve') {
    line(`x ${num('xmin')}..${num('xmax')}`);
    line(`y ${num('ymin')}..${num('ymax')}`);
    const shape = b.shape!;
    line(`${w.outside} ${shape.kind === 'points' ? w.join : shape.kind} ${num('size')}${w.quality === '1x' ? '' : ` ${w.quality}`}`);
    if (shape.kind === 'formula') line(shape.text);
  }
  if (b.type === 'gin' && w.shown === 'slider') line(`slider, starts at ${num('start')}`);
  if (b.type === 'noise') line(`seed ${num('seed')}`);
  if (b.type === 'pot') line(formatNumber(p.pots[Number(w.index) - 1]!), 'value');
  if (b.type === 'toggle') line(String(p.toggles[Number(w.index) - 1]!), 'value');
  for (const note of limitNotes(b, !open('time'))) if (isWarning(note)) line(note, 'warn');
  return out;
}

const CHAR = 6.7; // width of one label character

/** The symbol with its stubs and text. */
export function fullBox(p: Patch, b: Block): Box {
  const box = bodyBox(b);
  for (const port of portsOf(b)) {
    box.x0 = Math.min(box.x0, port.tail.x); box.x1 = Math.max(box.x1, port.tail.x); box.y1 = Math.max(box.y1, port.tail.y);
  }
  if (['in', 'out', 'gin', 'gout', 'noise', 'pot', 'toggle', 'curve'].includes(b.type)) box.y0 -= 24; // the name above
  for (const l of labelsOf(p, b)) {
    const w = l.text.length * CHAR;
    const left = l.align === 'center' ? -w / 2 : (l.align === 'left') !== b.flip ? 0 : -w;
    const x = b.x + (b.flip ? -l.x : l.x) + left;
    box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x + w); box.y1 = Math.max(box.y1, b.y + l.y + 7);
  }
  return box;
}

export function patchBox(p: Patch): Box | null {
  const boxes = Object.values(p.blocks).map((b) => fullBox(p, b));
  if (!boxes.length) return null;
  return {
    x0: Math.min(...boxes.map((b) => b.x0)), y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)), y1: Math.max(...boxes.map((b) => b.y1)),
  };
}
