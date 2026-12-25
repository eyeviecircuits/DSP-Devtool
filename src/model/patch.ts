// The patch and every edit that can be made to it. Patches are never mutated.
import { BLOCK_DEFS, inputsOf, mainInput, delayBytes, newBlock, numberProblem, snap } from './blocks';
import type { Block, BlockType, CurveShape, NumberDef } from './blocks';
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

/** The blocks inside a group. Every copy in the patch shares them. */
export interface Group {
  id: number;
  name: string;
  /** Which picture of itself it shows. See src/ui/faces.ts. */
  face?: string;
  /** Its colour, as a hue from 0 to 360. */
  tint?: number;
  blocks: Record<number, Block>;
  cables: Record<number, Cable>;
}

export interface Patch {
  name: string;
  // Integer keys, so iteration is always in id order.
  blocks: Record<number, Block>;
  cables: Record<number, Cable>;
  pots: number[];
  toggles: number[];
  groups: Record<number, Group>;
}

export const emptyPatch = (): Patch =>
  ({ name: 'patch', blocks: {}, cables: {}, pots: Array(8).fill(0), toggles: Array(4).fill(0), groups: {} });

export const blocksOf = (p: Patch) => Object.values(p.blocks);
export const cablesOf = (p: Patch) => Object.values(p.cables);
export const cableInto = (p: Patch, to: number, input: string) =>
  cablesOf(p).find((c) => c.to === to && c.input === input);
export const totalDelayBytes = (p: Patch) => blocksOf(p).reduce((t, b) => t + delayBytes(b), 0);
export const blockName = (b: Block) =>
  b.type === 'pot' || b.type === 'toggle' ? `${BLOCK_DEFS[b.type].title} ${b.switches.index} #${b.id}`
    : `${(b.type !== 'curve' && b.title) || BLOCK_DEFS[b.type].title} #${b.id}`;

export const nextId = (rec: Record<number, unknown>) => Math.max(0, ...Object.keys(rec).map(Number)) + 1;

export const canAdd = (p: Patch, type: BlockType) =>
  !['out', 'gout'].includes(type) || !blocksOf(p).some((b) => b.type === type);

export function addBlock(p: Patch, type: BlockType, x: number, y: number): { patch: Patch; id: number } {
  if (!canAdd(p, type)) throw new Error('only one output');
  const id = nextId(p.blocks);
  const b = newBlock(id, type, x, y);
  if (type === 'gin') b.title = freshName(p, 'in');
  if (type === 'pot' || type === 'toggle') {
    // Start on the first control not already on the canvas.
    const used = new Set(blocksOf(p).filter((o) => o.type === type).map((o) => o.switches.index));
    const free = BLOCK_DEFS[type].switches[0]!.options.find((i) => !used.has(i));
    if (free) b.switches.index = free;
  }
  return { patch: { ...p, blocks: { ...p.blocks, [id]: b } }, id };
}

/** A name no other input of this group has. */
export function freshName(p: Pick<Patch, 'blocks'>, want: string): string {
  const taken = new Set(blocksOf(p as Patch).map((b) => (b.type === 'gin' ? b.title : '')));
  let name = want;
  for (let k = 2; taken.has(name); k++) name = `${want} ${k}`;
  return name;
}

const withBlock = (p: Patch, b: Block): Patch => ({ ...p, blocks: { ...p.blocks, [b.id]: b } });

export const moveBlock = (p: Patch, id: number, x: number, y: number) =>
  withBlock(p, { ...p.blocks[id]!, x, y });

export function switchGroup(p: Patch, id: number): Patch {
  const { off, ...b } = p.blocks[id]!;
  return withBlock(p, off ? b : { ...b, off: true });
}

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
  const input = b.type === 'group' ? mainInput(b) : inputsOf(b)[0]?.key;
  if (!input || !BLOCK_DEFS[b.type].hasOutput) return null;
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
export function sameSample(p: Pick<Patch, 'blocks' | 'groups'>, c: Cable): boolean {
  const to = p.blocks[c.to]!;
  if (to.type === 'group' && to.off) return c.input === mainInput(to);
  if (to.type === 'group') return passesAtOnce(p.groups, to.group!, c.input);
  return !(to.type === 'delay' && c.input === 'signal');
}

const passing = new WeakMap<object, Map<string, boolean>>();
/** Whether a group's input affects its output within the same sample. */
function passesAtOnce(groups: Patch['groups'], id: number, input: string): boolean {
  let known = passing.get(groups);
  if (!known) passing.set(groups, known = new Map());
  const key = `${id} ${input}`;
  let is = known.get(key);
  if (is === undefined) {
    const g = groups[id]!;
    const out = Object.values(g.blocks).find((b) => b.type === 'gout');
    const inner = { blocks: g.blocks, groups };
    is = !!out && reaches(Object.values(g.cables).filter((c) => !c.loopDelay && sameSample(inner, c)), Number(input.slice(1)), out.id);
    known.set(key, is);
  }
  return is;
}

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
export function clearStaleMarks(p: Patch): Patch {
  const live = cablesOf(p).filter((c) => sameSample(p, c));
  const stale = cablesOf(p).filter((c) => c.loopDelay && !(sameSample(p, c) && reaches(live, c.to, c.from)));
  if (!stale.length) return p;
  const cables = { ...p.cables };
  for (const c of stale) cables[c.id] = { ...c, loopDelay: false };
  return { ...p, cables };
}

/** Mark whatever cables are needed so that no loop is left without a delay. */
export function markLoops(p: Patch): Patch {
  if (!hasUnmarkedLoop(p)) return p;
  const cables = { ...p.cables };
  const kept: Cable[] = [];
  for (const c of cablesOf(p)) {
    if (c.loopDelay || !sameSample(p, c)) continue;
    if (reaches(kept, c.to, c.from)) cables[c.id] = { ...c, loopDelay: true }; else kept.push(c);
  }
  return { ...p, cables };
}

/** True if some loop has no Delay and no marked cable, so it could not be computed. */
export function hasUnmarkedLoop(p: Patch): boolean {
  const live = cablesOf(p).filter((c) => !c.loopDelay && sameSample(p, c));
  return live.some((c) => reaches(live, c.to, c.from));
}

// --- File format ---------------------------------------------------------

export const FORMAT = 'dsp-patcher';
export const VERSION = 6; // 3 added drawn and formula curves, 4 groups, 5 sliders and switching groups off, 6 oversampling and faces

/** Version 1 stored the top left corner of a 160 wide box, and had no flip. */
export const upgradeBlock = <B extends { x: number; y: number }>(b: B): B & { flip: boolean } =>
  ({ ...b, x: snap(b.x + 80), y: snap(b.y + 50), flip: false });

export const toFile = (p: Patch) => ({
  format: FORMAT, version: VERSION, name: p.name,
  blocks: blocksOf(p), cables: cablesOf(p), pots: p.pots, toggles: p.toggles,
  groups: Object.values(p.groups).map((g) => ({ id: g.id, name: g.name, ...(g.face ? { face: g.face } : {}), ...(g.tint === undefined ? {} : { tint: g.tint }), blocks: Object.values(g.blocks), cables: Object.values(g.cables) })),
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
  if (![1, 2, 3, 4, 5, 6].includes(raw.version)) return fail(`Unknown patch version ${raw.version}.`);
  if (typeof raw.name !== 'string' || !Array.isArray(raw.blocks) || !Array.isArray(raw.cables)) return fail('The patch is incomplete.');

  const p = emptyPatch();
  p.name = raw.name;
  const old = raw.version === 1;
  if (raw.version >= 4) {
    if (!Array.isArray(raw.groups)) return fail('The patch is incomplete.');
    for (const g of raw.groups as unknown[]) {
      if (!isObj(g) || !isId(g.id) || typeof g.name !== 'string' || p.groups[g.id] || !Array.isArray(g.blocks) || !Array.isArray(g.cables)) return fail('A group is damaged.');
      p.groups[g.id] = { id: g.id, name: g.name, ...(typeof g.face === 'string' ? { face: g.face } : {}), ...(isNum(g.tint) ? { tint: g.tint } : {}), blocks: readBlocks(g.blocks, false, true), cables: {} };
    }
    for (const g of raw.groups as { id: number; cables: unknown[] }[]) checkContents(p, p.groups[g.id]!.blocks, []);
    if (nestsItself(p.groups)) fail('A group contains itself.');
    for (const g of raw.groups as { id: number; cables: unknown[] }[]) p.groups[g.id]!.cables = readCables(g.cables, p.groups[g.id]!.blocks);
    // Inner groups first, since a loop outside depends on what is inside.
    for (const id of innerFirst(p.groups)) if (hasUnmarkedLoop({ ...p, ...p.groups[id]! } as Patch)) fail('A group has a loop with no marked cable.');
  }
  p.blocks = readBlocks(raw.blocks, old, false);
  checkContents(p, p.blocks, ['gin', 'gout']);
  if (blocksOf(p).filter((b) => b.type === 'out').length > 1) fail('The patch has more than one Out.');
  p.cables = readCables(raw.cables, p.blocks);
  if (hasUnmarkedLoop(p)) fail('The patch has a loop with no marked cable.');

  p.pots = readList(raw.pots, 8, (v) => v >= 0 && v <= 1, 'pot');
  p.toggles = readList(raw.toggles, 4, (v) => v === -1 || v === 0 || v === 1, 'toggle');
  return p;
}

function readBlocks(raw: unknown[], old: boolean, inside: boolean): Record<number, Block> {
  const blocks: Record<number, Block> = {};
  for (const b of raw) {
    const block = readBlock(b, old);
    if (blocks[block.id]) fail(`Two blocks share the number ${block.id}.`);
    if (inside && block.type === 'out') fail('A group holds an Out.');
    blocks[block.id] = block;
  }
  if (Object.values(blocks).filter((b) => b.type === 'gout').length > 1) fail('A group has more than one output.');
  return blocks;
}

function checkContents(p: Patch, blocks: Record<number, Block>, banned: BlockType[]) {
  for (const b of Object.values(blocks)) {
    if (banned.includes(b.type)) fail('A group input or output is outside its group.');
    if (b.type !== 'group') continue;
    const g = p.groups[b.group!];
    if (!g) return fail(`${blockName(b)} is a copy of a group that isn't in the file.`);
    b.title = g.name;
    b.ports = portsOfGroup(g);
    for (const { key } of b.ports) if (!isNum(b.numbers[key])) fail(`${blockName(b)} is missing a number.`);
    b.numbers = Object.fromEntries(b.ports.map(({ key }) => [key, b.numbers[key]!]));
  }
}

function readCables(raw: unknown[], blocks: Record<number, Block>): Record<number, Cable> {
  const cables: Record<number, Cable> = {};
  const taken = new Set<string>();
  for (const c of raw) {
    if (!isObj(c) || !isId(c.id) || !isId(c.from) || !isId(c.to) || typeof c.input !== 'string' || typeof c.loopDelay !== 'boolean') return fail('A cable is damaged.');
    const from = blocks[c.from];
    const to = blocks[c.to];
    if (!from || !BLOCK_DEFS[from.type].hasOutput || !to || !inputsOf(to).some((i) => i.key === c.input)) return fail(`Cable ${c.id} goes to something that isn't there.`);
    if (cables[c.id] || taken.has(`${c.to} ${c.input}`)) return fail(`Cable ${c.id} is a duplicate.`);
    taken.add(`${c.to} ${c.input}`);
    cables[c.id] = { id: c.id, from: c.from, to: c.to, input: c.input, loopDelay: c.loopDelay };
    if (c.route !== undefined) {
      if (!Array.isArray(c.route) || c.route.length > 64 || !c.route.every(isNum)) return fail(`Cable ${c.id} has a damaged route.`);
      cables[c.id]!.route = c.route as number[];
    }
  }
  return cables;
}

// --- Facts about groups that the format and the loops need. Editing them is in groups.ts. ---

/** What a copy of the group can be plugged into: one input per Input block inside. */
export const portsOfGroup = (g: Group): NumberDef[] => Object.values(g.blocks).filter((b) => b.type === 'gin')
  .map((b) => ({ key: `i${b.id}`, label: b.title ?? 'in', start: b.numbers.start!, ...(b.switches.shown === 'slider' ? { slider: true } : {}) }));

export const groupsInside = (blocks: Record<number, Block>) =>
  Object.values(blocks).flatMap((b) => (b.type === 'group' ? [b.group!] : []));

/** Group numbers ordered so that each comes after the groups inside it. */
export function innerFirst(groups: Patch['groups']): number[] {
  const done = new Set<number>();
  const visit = (id: number) => {
    if (done.has(id) || !groups[id]) return;
    done.add(id);
    groupsInside(groups[id]!.blocks).forEach(visit);
    order.push(id);
  };
  const order: number[] = [];
  Object.keys(groups).map(Number).forEach(visit);
  return order;
}

/** Whether `inner` is `outer`, or somewhere inside it. */
export function holds(groups: Patch['groups'], outer: number, inner: number): boolean {
  const seen = new Set<number>();
  const look = (id: number): boolean => id === inner || (!seen.has(id) && !!seen.add(id) && !!groups[id] && groupsInside(groups[id]!.blocks).some(look));
  return look(outer);
}

const nestsItself = (groups: Patch['groups']) =>
  Object.values(groups).some((g) => groupsInside(g.blocks).some((id) => holds(groups, id, g.id)));

function readList(v: unknown, len: number, ok: (v: number) => boolean, what: string): number[] {
  if (!Array.isArray(v) || v.length !== len || !v.every((x) => isNum(x) && ok(x))) return fail(`The ${what} positions are damaged.`);
  return v as number[];
}

function readBlock(raw: unknown, old: boolean): Block {
  if (!isObj(raw) || !isId(raw.id) || !isNum(raw.x) || !isNum(raw.y) || !isObj(raw.numbers) || !isObj(raw.switches)) return fail('A block is damaged.');
  if (typeof raw.type !== 'string' || !Object.hasOwn(BLOCK_DEFS, raw.type)) return fail(`Unknown block type "${String(raw.type)}".`);
  let b = newBlock(raw.id, raw.type as BlockType, raw.x, raw.y);
  if (old) b = upgradeBlock(b);
  else if (typeof raw.flip !== 'boolean') return fail('A block is damaged.');
  else b.flip = raw.flip;
  if (b.type === 'group') {
    if (!isId(raw.group)) return fail('A block is damaged.');
    b.group = raw.group;
    if (raw.off === true) b.off = true;
    for (const [key, v] of Object.entries(raw.numbers)) if (isNum(v)) b.numbers[key] = v;
  }
  if (b.type === 'curve' && typeof raw.title === 'string') b.title = raw.title;
  if (b.type === 'gin') {
    if (typeof raw.title !== 'string') return fail('A block is damaged.');
    b.title = raw.title;
  }
  const d = BLOCK_DEFS[b.type];
  for (const { key } of [...d.inputs, ...d.numbers]) {
    const v = raw.numbers[key];
    if (!isNum(v)) return fail(`${blockName(b)} has no ${key}.`);
    b.numbers[key] = v;
  }
  for (const { key, options } of d.switches) {
    const v = raw.switches[key] ?? (['shown', 'quality'].includes(key) ? b.switches[key] : undefined); // added in versions 5 and 6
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
