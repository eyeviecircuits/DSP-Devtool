// The patch and every edit that can be made to it. Patches are never mutated.
import { BLOCK_DEFS, BLOCK_ORDER, delayBytes, newBlock, numberProblem, snap } from './blocks';
import type { Block, BlockType, CurveShape } from './blocks';
import { parseFormula } from './curve';

export interface Cable {
  id: number;
  from: number;
  to: number;
  input: string;
  /** True when this cable closed a loop and so carries a one-sample delay. */
  loopDelay: boolean;
  /** Hand-placed path, see src/ui/routing.ts. Absent means the app routes it. */
  route?: number[];
}

export interface Patch {
  name: string;
  // Integer keys, so iteration is always in id order.
  blocks: Record<number, Block>;
  cables: Record<number, Cable>;
  pots: number[];
  toggles: number[];
}

export const emptyPatch = (): Patch =>
  ({ name: 'patch', blocks: {}, cables: {}, pots: Array(8).fill(0), toggles: Array(4).fill(0) });

export const blocksOf = (p: Patch) => Object.values(p.blocks);
export const cablesOf = (p: Patch) => Object.values(p.cables);
export const cableInto = (p: Patch, to: number, input: string) =>
  cablesOf(p).find((c) => c.to === to && c.input === input);
export const totalDelayBytes = (p: Patch) => blocksOf(p).reduce((t, b) => t + delayBytes(b), 0);
export const blockName = (b: Block) =>
  b.type === 'pot' || b.type === 'toggle' ? `${BLOCK_DEFS[b.type].title} ${b.switches.index} #${b.id}`
    : `${BLOCK_DEFS[b.type].title} #${b.id}`;

const nextId = (rec: Record<number, unknown>) => Math.max(0, ...Object.keys(rec).map(Number)) + 1;

export const canAdd = (p: Patch, type: BlockType) =>
  type !== 'out' || !blocksOf(p).some((b) => b.type === 'out');

export function addBlock(p: Patch, type: BlockType, x: number, y: number): { patch: Patch; id: number } {
  if (!canAdd(p, type)) throw new Error('only one Out');
  const id = nextId(p.blocks);
  const b = newBlock(id, type, x, y);
  if (type === 'pot' || type === 'toggle') {
    // Start on the first control not already on the canvas.
    const used = new Set(blocksOf(p).filter((o) => o.type === type).map((o) => o.switches.index));
    const free = BLOCK_DEFS[type].switches[0]!.options.find((i) => !used.has(i));
    if (free) b.switches.index = free;
  }
  return { patch: { ...p, blocks: { ...p.blocks, [id]: b } }, id };
}

const withBlock = (p: Patch, b: Block): Patch => ({ ...p, blocks: { ...p.blocks, [b.id]: b } });

export const moveBlock = (p: Patch, id: number, x: number, y: number) =>
  withBlock(p, { ...p.blocks[id]!, x, y });

export const flipBlock = (p: Patch, id: number) =>
  withBlock(p, { ...p.blocks[id]!, flip: !p.blocks[id]!.flip });

export function setRoute(p: Patch, id: number, route: number[] | null): Patch {
  const { route: _old, ...cable } = p.cables[id]!;
  return { ...p, cables: { ...p.cables, [id]: route ? { ...cable, route } : cable } };
}

export const setNumber = (p: Patch, id: number, key: string, value: number) => {
  const b = p.blocks[id]!;
  return withBlock(p, { ...b, numbers: { ...b.numbers, [key]: value } });
};

export const setSwitch = (p: Patch, id: number, key: string, value: string) => {
  const b = p.blocks[id]!;
  return withBlock(p, { ...b, switches: { ...b.switches, [key]: value } });
};

export const setShape = (p: Patch, id: number, shape: CurveShape) => withBlock(p, { ...p.blocks[id]!, shape });

export const setPot = (p: Patch, i: number, v: number): Patch =>
  ({ ...p, pots: p.pots.map((o, k) => (k === i ? v : o)) });
export const setToggle = (p: Patch, i: number, v: number): Patch =>
  ({ ...p, toggles: p.toggles.map((o, k) => (k === i ? v : o)) });

export function removeBlock(p: Patch, id: number): Patch {
  const blocks = { ...p.blocks };
  delete blocks[id];
  const cables = Object.fromEntries(
    Object.entries(p.cables).filter(([, c]) => c.from !== id && c.to !== id));
  return clearStaleMarks({ ...p, blocks, cables });
}

export function removeCable(p: Patch, id: number): Patch {
  const cables = { ...p.cables };
  delete cables[id];
  return clearStaleMarks({ ...p, cables });
}

/** Connect an output to an input, replacing whatever cable was there. */
export function connect(p: Patch, from: number, to: number, input: string): Patch {
  const old = cableInto(p, to, input);
  if (old?.from === from) return p;
  const base = old ? removeCable(p, old.id) : p;
  const cable: Cable = { id: nextId(p.cables), from, to, input, loopDelay: false };
  if (sameSample(base, cable)) {
    cable.loopDelay = reaches(cablesOf(base).filter((c) => !c.loopDelay && sameSample(base, c)), to, from);
  }
  return { ...base, cables: { ...base.cables, [cable.id]: cable } };
}

/** The input a block uses when it is placed in series with a cable, if it is free to be. */
export function seriesInput(p: Patch, b: Block): string | null {
  const d = BLOCK_DEFS[b.type];
  const input = d.inputs[0]?.key;
  if (!input || !d.hasOutput) return null;
  return cablesOf(p).some((c) => c.from === b.id || (c.to === b.id && c.input === input)) ? null : input;
}

/** Splice a block into a cable. If the cable carried a loop's delay, its second half still does. */
export function insertInto(p: Patch, id: number, cable: number): Patch {
  const c = p.cables[cable]!;
  const input = seriesInput(p, p.blocks[id]!);
  if (!input) return p;
  const first: Cable = { id: nextId(p.cables), from: c.from, to: id, input, loopDelay: false };
  const second: Cable = { id: c.id, from: id, to: c.to, input: c.input, loopDelay: c.loopDelay };
  return clearStaleMarks({ ...p, cables: { ...p.cables, [first.id]: first, [second.id]: second } });
}

// --- Loops ---------------------------------------------------------------

/** A Delay's signal only affects later samples; every other input affects this one. */
export const sameSample = (p: Patch, c: Cable) => !(p.blocks[c.to]!.type === 'delay' && c.input === 'signal');

function reaches(cables: Cable[], start: number, goal: number): boolean {
  const next = new Map<number, number[]>();
  for (const c of cables) next.set(c.from, [...(next.get(c.from) ?? []), c.to]);
  const seen = new Set([start]);
  const stack = [start];
  while (stack.length) {
    const at = stack.pop()!;
    if (at === goal) return true;
    for (const to of next.get(at) ?? []) if (!seen.has(to)) { seen.add(to); stack.push(to); }
  }
  return false;
}

/** A mark goes away once its cable is no longer part of any same-sample loop. */
function clearStaleMarks(p: Patch): Patch {
  const live = cablesOf(p).filter((c) => sameSample(p, c));
  const stale = cablesOf(p).filter((c) => c.loopDelay && !(sameSample(p, c) && reaches(live, c.to, c.from)));
  if (!stale.length) return p;
  const cables = { ...p.cables };
  for (const c of stale) cables[c.id] = { ...c, loopDelay: false };
  return { ...p, cables };
}

/** True if some loop has no Delay and no marked cable, so it could not be computed. */
export function hasUnmarkedLoop(p: Patch): boolean {
  const live = cablesOf(p).filter((c) => !c.loopDelay && sameSample(p, c));
  return live.some((c) => reaches(live, c.to, c.from));
}

// --- File format ---------------------------------------------------------

export const FORMAT = 'dsp-patcher';
export const VERSION = 3; // 3 added drawn and formula curves

/** Version 1 stored the top left corner of a 160 wide box, and had no flip. */
export const upgradeBlock = <B extends { x: number; y: number }>(b: B): B & { flip: boolean } =>
  ({ ...b, x: snap(b.x + 80), y: snap(b.y + 50), flip: false });

export const toFile = (p: Patch) => ({
  format: FORMAT, version: VERSION, name: p.name,
  blocks: blocksOf(p), cables: cablesOf(p), pots: p.pots, toggles: p.toggles,
});

export const serialize = (p: Patch) => JSON.stringify(toFile(p), null, 1) + '\n';

const fail = (why: string): never => { throw new Error(why); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isId = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v > 0 && v < 2 ** 31;

export function parsePatch(text: string): Patch {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { fail('This file is not JSON.'); }
  return fromFile(raw);
}

export function fromFile(raw: unknown): Patch {
  if (!isObj(raw) || raw.format !== FORMAT) return fail('This file is not a DSP patcher patch.');
  if (!isNum(raw.version) || raw.version > VERSION) return fail(`Patch version ${String(raw.version)} is newer than this app reads (${VERSION}).`);
  if (![1, 2, 3].includes(raw.version)) return fail(`Unknown patch version ${raw.version}.`);
  if (typeof raw.name !== 'string' || !Array.isArray(raw.blocks) || !Array.isArray(raw.cables)) return fail('The patch is incomplete.');

  const p = emptyPatch();
  p.name = raw.name;
  for (const b of raw.blocks as unknown[]) {
    const block = readBlock(b, raw.version === 1);
    if (p.blocks[block.id]) fail(`Two blocks share the number ${block.id}.`);
    p.blocks[block.id] = block;
  }
  if (blocksOf(p).filter((b) => b.type === 'out').length > 1) fail('The patch has more than one Out.');

  for (const c of raw.cables as unknown[]) {
    if (!isObj(c) || !isId(c.id) || !isId(c.from) || !isId(c.to) || typeof c.input !== 'string' || typeof c.loopDelay !== 'boolean') return fail('A cable is damaged.');
    const from = p.blocks[c.from];
    const to = p.blocks[c.to];
    if (!from || !BLOCK_DEFS[from.type].hasOutput || !to || !BLOCK_DEFS[to.type].inputs.some((i) => i.key === c.input)) return fail(`Cable ${c.id} goes to something that isn't there.`);
    if (p.cables[c.id] || cableInto(p, c.to, c.input)) return fail(`Cable ${c.id} is a duplicate.`);
    p.cables[c.id] = { id: c.id, from: c.from, to: c.to, input: c.input, loopDelay: c.loopDelay };
    if (c.route !== undefined) {
      if (!Array.isArray(c.route) || c.route.length > 64 || !c.route.every(isNum)) return fail(`Cable ${c.id} has a damaged route.`);
      p.cables[c.id]!.route = c.route as number[];
    }
  }
  if (hasUnmarkedLoop(p)) fail('The patch has a loop with no marked cable.');

  p.pots = readList(raw.pots, 8, (v) => v >= 0 && v <= 1, 'pot');
  p.toggles = readList(raw.toggles, 4, (v) => v === -1 || v === 0 || v === 1, 'toggle');
  return p;
}

function readList(v: unknown, len: number, ok: (v: number) => boolean, what: string): number[] {
  if (!Array.isArray(v) || v.length !== len || !v.every((x) => isNum(x) && ok(x))) return fail(`The ${what} positions are damaged.`);
  return v as number[];
}

function readBlock(raw: unknown, old: boolean): Block {
  if (!isObj(raw) || !isId(raw.id) || !isNum(raw.x) || !isNum(raw.y) || !isObj(raw.numbers) || !isObj(raw.switches)) return fail('A block is damaged.');
  if (!BLOCK_ORDER.includes(raw.type as BlockType)) return fail(`Unknown block type "${String(raw.type)}".`);
  let b = newBlock(raw.id, raw.type as BlockType, raw.x, raw.y);
  if (old) b = upgradeBlock(b);
  else if (typeof raw.flip !== 'boolean') return fail('A block is damaged.');
  else b.flip = raw.flip;
  const d = BLOCK_DEFS[b.type];
  for (const { key } of [...d.inputs, ...d.numbers]) {
    const v = raw.numbers[key];
    if (!isNum(v)) return fail(`${blockName(b)} has no ${key}.`);
    b.numbers[key] = v;
  }
  for (const { key, options } of d.switches) {
    const v = raw.switches[key];
    if (typeof v !== 'string' || !options.includes(v)) return fail(`${blockName(b)} has no valid ${key}.`);
    b.switches[key] = v;
  }
  if (b.type === 'curve') b.shape = readShape(raw.shape) ?? fail(`${blockName(b)} has a damaged shape.`);
  for (const [key, v] of Object.entries(b.numbers)) {
    const why = numberProblem(b, key, v);
    if (why) fail(`${blockName(b)} ${key}: ${why}.`);
  }
  return b;
}

function readShape(raw: unknown): CurveShape | null {
  if (!isObj(raw)) return null;
  const pair = (q: unknown): q is [number, number] => Array.isArray(q) && q.length === 2 && q.every(isNum);
  if (raw.kind === 'points' && Array.isArray(raw.points) && raw.points.length >= 2 && raw.points.every(pair)) {
    const points = raw.points as [number, number][];
    const rising = points.every((q, i) => !i || q[0] > points[i - 1]![0]);
    return rising && points[0]![0] === 0 && points.at(-1)![0] === 1 ? { kind: 'points', points } : null;
  }
  if (raw.kind === 'drawn' && Array.isArray(raw.values) && raw.values.length >= 2 && raw.values.every(isNum)) return { kind: 'drawn', values: raw.values };
  if (raw.kind === 'formula' && typeof raw.text === 'string') {
    try { parseFormula(raw.text); return { kind: 'formula', text: raw.text }; } catch { return null; }
  }
  return null;
}
