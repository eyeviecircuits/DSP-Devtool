// Making, editing and placing groups. A group's contents are shared by all its copies in the
// patch; each copy has its own input numbers and, once running, its own state.
import { BLOCK_DEFS, inputsOf, mainInput, newBlock, snap } from './blocks';
import type { Block } from './blocks';
import {
  blocksOf, cableInto, cablesOf, clearStaleMarks, freshName, groupsInside, holds, innerFirst, markLoops, nextId, portsOfGroup,
} from './patch';
import type { Cable, Group, Patch } from './patch';

// --- Looking inside -------------------------------------------------------

/** The contents of a group as a patch of its own, so every ordinary edit works on it. 0 is the patch itself. */
export function viewOf(root: Patch, group: number): Patch {
  const g = root.groups[group];
  return g ? { ...root, blocks: g.blocks, cables: g.cables } : root;
}

/** Put an edited view back where it came from. */
export function putBack(root: Patch, group: number, view: Patch): Patch {
  if (!group) return settle(view, root);
  const g = view.groups[group];
  if (!g) return root;
  return settle({
    ...view, blocks: root.blocks, cables: root.cables,
    groups: { ...view.groups, [group]: { ...g, blocks: view.blocks, cables: view.cables } },
  }, root);
}

/** The group reached by opening these copies one inside the other, or null if the path has gone. */
export function groupAt(root: Patch, path: number[]): number | null {
  let blocks = root.blocks;
  let at = 0;
  for (const id of path) {
    const b = blocks[id];
    if (b?.type !== 'group') return null;
    at = b.group!;
    blocks = root.groups[at]!.blocks;
  }
  return at;
}

/** Some way in to a group. */
export function pathTo(root: Patch, group: number): number[] {
  const look = (blocks: Record<number, Block>): number[] | null => {
    for (const b of Object.values(blocks)) {
      if (b.type !== 'group') continue;
      if (b.group === group) return [b.id];
      const deeper = look(root.groups[b.group!]!.blocks);
      if (deeper) return [b.id, ...deeper];
    }
    return null;
  };
  return look(root.blocks) ?? [];
}

// --- Keeping copies in step -------------------------------------------------

/**
 * After an edit: drop groups nothing uses, give every copy its group's current name and inputs,
 * remove cables to inputs that have gone, and put loop delays right, from the inside out.
 */
export function settle(p: Patch, before?: Patch): Patch {
  if (p.groups === before?.groups && !Object.keys(p.groups).length) return p;
  const used = new Set<number>();
  const visit = (id: number) => { if (!used.has(id)) { used.add(id); groupsInside(p.groups[id]!.blocks).forEach(visit); } };
  groupsInside(p.blocks).forEach(visit);

  let groups: Patch['groups'] = {};
  for (const id of innerFirst(p.groups)) {
    if (!used.has(id)) continue;
    const g = p.groups[id]!;
    const inner = refresh({ ...p, blocks: g.blocks, cables: g.cables, groups });
    groups = { ...groups, [id]: inner.blocks === g.blocks && inner.cables === g.cables ? g : { ...g, blocks: inner.blocks, cables: inner.cables } };
  }
  const same = Object.keys(groups).length === Object.keys(p.groups).length && Object.values(groups).every((g) => p.groups[g.id] === g);
  if (same) groups = p.groups;
  return refresh({ ...p, groups });
}

function refresh(p: Patch): Patch {
  let { blocks } = p;
  for (const b of blocksOf(p)) {
    if (b.type !== 'group') continue;
    const g = p.groups[b.group!]!;
    const ports = portsOfGroup(g);
    if (b.title === g.name && JSON.stringify(b.ports) === JSON.stringify(ports)) continue;
    const numbers = Object.fromEntries(ports.map(({ key, start }) => [key, b.numbers[key] ?? start]));
    blocks = { ...blocks, [b.id]: { ...b, title: g.name, ports, numbers } };
  }
  const lost = cablesOf(p).filter((c) => !inputsOf(blocks[c.to]!).some((n) => n.key === c.input));
  let { cables } = p;
  if (lost.length) { cables = { ...cables }; for (const c of lost) delete cables[c.id]; }
  return markLoops(clearStaleMarks(blocks === p.blocks && cables === p.cables ? p : { ...p, blocks, cables }));
}

// --- Making and unmaking ------------------------------------------------------

const middle = (blocks: Block[]) => {
  const xs = blocks.map((b) => b.x);
  const ys = blocks.map((b) => b.y);
  return {
    x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
    x: snap((Math.min(...xs) + Math.max(...xs)) / 2), y: snap((Math.min(...ys) + Math.max(...ys)) / 2),
  };
};

/** "time" says what an input is for; "a" doesn't, so then it is named after what feeds it. */
function inputName(label: string, from: Block): string {
  if (!['a', 'b', 'signal'].includes(label)) return label;
  if (from.type === 'pot' || from.type === 'toggle') return `${from.type} ${from.switches.index}`;
  return (from.title ?? BLOCK_DEFS[from.type].title).toLowerCase();
}

/** Turn some blocks into one. Throws an Error with the reason if that can't be done. */
export function groupBlocks(p: Patch, ids: number[], name: string): { patch: Patch; id: number; group: number } {
  const inside = new Set(ids);
  const chosen = ids.map((id) => p.blocks[id]!);
  if (chosen.some((b) => b.type === 'out')) throw new Error('Out stays outside: a group ends in its own output.');
  if (chosen.some((b) => b.type === 'gin' || b.type === 'gout')) throw new Error("This group's own inputs and output can't go into another group.");
  const leaving = cablesOf(p).filter((c) => inside.has(c.from) && !inside.has(c.to));
  const sources = [...new Set(leaving.map((c) => c.from))];
  if (sources.length > 1) throw new Error(`These blocks feed the rest from ${sources.length} places. A group has one output.`);
  // With nothing connected outside, the output is whatever is left unused, the rightmost if several.
  const source = sources[0] ?? chosen.filter((b) => BLOCK_DEFS[b.type].hasOutput && !cablesOf(p).some((c) => c.from === b.id))
    .sort((a, b) => b.x - a.x)[0]?.id ?? chosen.filter((b) => BLOCK_DEFS[b.type].hasOutput).sort((a, b) => b.x - a.x)[0]?.id;
  if (source === undefined) throw new Error('These blocks have no output.');

  const box = middle(chosen);
  const group = nextId(p.groups);
  const g: Group = { id: group, name, blocks: Object.fromEntries(chosen.map((b) => [b.id, b])), cables: {} };
  for (const c of cablesOf(p)) if (inside.has(c.from) && inside.has(c.to)) g.cables[c.id] = c;
  let block = Math.max(...Object.keys(p.blocks).map(Number)) + 1;
  let cable = nextId(p.cables);

  // One input for each thing outside that feeds these blocks.
  const entering = new Map<string, { first: Cable; pin: number }>();
  for (const c of cablesOf(p).filter((k) => inside.has(k.to) && !inside.has(k.from))) {
    const key = `${c.from} ${c.loopDelay}`;
    if (!entering.has(key)) {
      const pin = newBlock(block++, 'gin', snap(box.x0 - 176), snap(box.y0 + entering.size * 66));
      const to = p.blocks[c.to]!;
      pin.title = freshName(g, inputName(inputsOf(to).find((n) => n.key === c.input)!.label, p.blocks[c.from]!));
      pin.numbers.start = to.numbers[c.input]!;
      g.blocks[pin.id] = pin;
      entering.set(key, { first: c, pin: pin.id });
    }
    g.cables[cable] = { id: cable++, from: entering.get(key)!.pin, to: c.to, input: c.input, loopDelay: false };
  }
  const out = newBlock(block++, 'gout', snap(box.x1 + 176), p.blocks[source]!.y);
  g.blocks[out.id] = out;
  g.cables[cable] = { id: cable++, from: source, to: out.id, input: 'signal', loopDelay: false };

  const id = nextId(p.blocks);
  const copy: Block = { ...newBlock(id, 'group', box.x, box.y), group, title: name, ports: portsOfGroup(g) };
  copy.numbers = Object.fromEntries(copy.ports!.map((n) => [n.key, n.start]));
  const blocks = Object.fromEntries(Object.entries(p.blocks).filter(([k]) => !inside.has(Number(k))));
  const cables: Patch['cables'] = {};
  for (const c of cablesOf(p)) {
    if (!inside.has(c.from) && !inside.has(c.to)) cables[c.id] = c;
    else if (!inside.has(c.to)) cables[c.id] = { id: c.id, from: id, to: c.to, input: c.input, loopDelay: c.loopDelay };
  }
  for (const { first, pin } of entering.values()) cables[first.id] = { id: first.id, from: first.from, to: id, input: `i${pin}`, loopDelay: first.loopDelay };
  return { patch: { ...p, blocks: { ...blocks, [id]: copy }, cables, groups: { ...p.groups, [group]: g } }, id, group };
}

/** Put a copy's contents back in its place. Returns which new block each inner one became. */
export function ungroup(p: Patch, id: number): { patch: Patch; became: Map<number, number> } {
  const copy = p.blocks[id]!;
  const g = p.groups[copy.group!]!;
  const inner = Object.values(g.blocks).filter((b) => b.type !== 'gin' && b.type !== 'gout');
  const box = inner.length ? middle(inner) : { x: 0, y: 0 };
  const blocks = { ...p.blocks };
  delete blocks[id];
  const became = new Map<number, number>();
  let next = nextId(p.blocks);
  for (const b of inner) {
    became.set(b.id, next);
    blocks[next] = { ...b, id: next++, x: b.x - box.x + copy.x, y: b.y - box.y + copy.y };
  }
  const cables = Object.fromEntries(Object.entries(p.cables).filter(([, c]) => c.from !== id && c.to !== id));
  let cable = nextId(p.cables);
  type From = { from: number; loopDelay: boolean } | { value: number };
  /** What an inner output is outside: a block, the source of one of the copy's inputs, or its number. */
  const source = (from: number): From => {
    const b = g.blocks[from]!;
    if (b.type !== 'gin') return { from: became.get(from)!, loopDelay: false };
    const c = cableInto(p, id, `i${from}`);
    if (!c) return { value: copy.numbers[`i${from}`]! };
    return c.from === id ? result() : { from: c.from, loopDelay: c.loopDelay };
  };
  let looking = false;
  const result = (): From => {
    const out = Object.values(g.blocks).find((b) => b.type === 'gout');
    const c = out && Object.values(g.cables).find((k) => k.to === out.id);
    if (!c || looking) return { value: out && !c ? out.numbers.signal! : 0 };
    looking = true;
    const s = source(c.from);
    looking = false;
    return s;
  };
  const join = (s: From, to: number, input: string, loopDelay: boolean) => {
    if ('value' in s) blocks[to] = { ...blocks[to]!, numbers: { ...blocks[to]!.numbers, [input]: s.value } };
    else cables[cable] = { id: cable++, from: s.from, to, input, loopDelay: loopDelay || s.loopDelay };
  };
  for (const c of Object.values(g.cables)) if (became.has(c.to)) join(source(c.from), became.get(c.to)!, c.input, c.loopDelay);
  for (const c of cablesOf(p)) if (c.from === id && c.to !== id) join(result(), c.to, c.input, c.loopDelay);
  return { patch: { ...p, blocks, cables }, became };
}

/** Copies of blocks with the cables between them, a little below the originals. */
export function duplicateBlocks(p: Patch, ids: number[]): { patch: Patch; ids: number[] } {
  const became = new Map<number, number>();
  const blocks = { ...p.blocks };
  let next = nextId(p.blocks);
  for (const id of ids) {
    const b = p.blocks[id]!;
    if (b.type === 'out' || b.type === 'gout') continue;
    became.set(id, next);
    blocks[next] = { ...b, id: next++, x: b.x + 44, y: b.y + 66, ...(b.type === 'gin' ? { title: freshName({ blocks }, b.title!) } : {}) };
  }
  // A copied group is a block of its own, so changing one doesn't change the other.
  let own: Patch = { ...p, blocks };
  for (const id of became.values()) if (own.blocks[id]!.type === 'group') own = makeSeparate(own, id);
  const cables = { ...p.cables };
  let cable = nextId(p.cables);
  for (const c of cablesOf(p)) {
    if (became.has(c.from) && became.has(c.to)) cables[cable] = { id: cable++, from: became.get(c.from)!, to: became.get(c.to)!, input: c.input, loopDelay: c.loopDelay };
  }
  return { patch: { ...own, cables }, ids: [...became.values()] };
}

export const renameGroup = (p: Patch, group: number, name: string): Patch =>
  ({ ...p, groups: { ...p.groups, [group]: { ...p.groups[group]!, name } } });

/** Give one copy contents of its own, so editing it leaves the others alone. */
export function makeSeparate(p: Patch, id: number): Patch {
  const b = p.blocks[id]!;
  const group = nextId(p.groups);
  return {
    ...p, groups: { ...p.groups, [group]: { ...p.groups[b.group!]!, id: group } },
    blocks: { ...p.blocks, [id]: { ...b, group } },
  };
}

/** Bring an unconnected number inside a group out as an input of its own. */
export function expose(view: Patch, id: number, input: string): Patch {
  const b = view.blocks[id]!;
  const pin = newBlock(nextId(view.blocks), 'gin', b.x - 176, b.y + 88);
  pin.title = freshName(view, inputsOf(b).find((n) => n.key === input)!.label);
  pin.numbers.start = b.numbers[input]!;
  const c = nextId(view.cables);
  return {
    ...view, blocks: { ...view.blocks, [pin.id]: pin },
    cables: { ...view.cables, [c]: { id: c, from: pin.id, to: id, input, loopDelay: false } },
  };
}

/** Bring a number out as a slider that covers 0 to twice its present value. */
export function exposeSlider(view: Patch, id: number, input: string): Patch {
  const b = view.blocks[id]!;
  const now = b.numbers[input]!;
  const pin = nextId(view.blocks);
  const knob = newBlock(pin, 'gin', b.x - 352, b.y + 110);
  knob.title = freshName(view, inputsOf(b).find((n) => n.key === input)!.label);
  knob.numbers.start = now ? 0.5 : 0;
  knob.switches.shown = 'slider';
  const range = newBlock(pin + 1, 'curve', b.x - 176, b.y + 110);
  range.shape = { kind: 'formula', text: `${Number((now ? 2 * now : 1).toPrecision(6))}*x` };
  Object.assign(range.numbers, { xmin: 0, ymin: Math.min(0, 2 * now), ymax: Math.max(0, 2 * now) || 1, size: 256 });
  range.switches.outside = 'hold';
  const c = nextId(view.cables);
  return {
    ...view, blocks: { ...view.blocks, [pin]: knob, [pin + 1]: range },
    cables: {
      ...view.cables,
      [c]: { id: c, from: pin, to: pin + 1, input: 'signal', loopDelay: false },
      [c + 1]: { id: c + 1, from: pin + 1, to: id, input, loopDelay: false },
    },
  };
}

/** Put one group in another's place, keeping the cables. Inputs are matched by name, then in order. */
export function swapGroup(p: Patch, old: number, s: Saved): { patch: Patch; id: number } {
  const was = p.blocks[old]!;
  const brought = bringIn(p, s, true);
  const g = brought.patch.groups[brought.group]!;
  const ports = portsOfGroup(g);
  const numbers = Object.fromEntries(ports.map((n) => [n.key, n.start]));
  const match = new Map<string, string>();
  const main = [mainInput(was), ports.find((n) => !n.slider)?.key];
  if (main[0] && main[1]) match.set(main[0], main[1]);
  for (const n of was.ports!) {
    const same = ports.find((q) => q.label === n.label && !!q.slider === !!n.slider);
    if (same && !match.has(n.key)) match.set(n.key, same.key);
  }
  const id = nextId(p.blocks);
  const blocks = { ...brought.patch.blocks };
  delete blocks[old];
  blocks[id] = { ...newBlock(id, 'group', was.x, was.y), flip: was.flip, group: brought.group, title: g.name, ports, numbers };
  const cables: Patch['cables'] = {};
  for (const c of cablesOf(p)) {
    const to = c.to === old ? match.get(c.input) : c.input;
    if (to === undefined) continue;
    const { route: _route, ...rest } = c;
    cables[c.id] = c.from === old || c.to === old ? { ...rest, from: c.from === old ? id : c.from, to: c.to === old ? id : c.to, input: to } : c;
  }
  return { patch: { ...brought.patch, blocks, cables }, id };
}

// --- The library ----------------------------------------------------------------

/** A saved group with everything inside it, independent of any patch. */
export interface Saved { group: number; groups: Patch['groups'] }

export function takeOut(p: Patch, group: number): Saved {
  const ids = innerFirst(p.groups).filter((id) => holds(p.groups, group, id));
  return { group, groups: Object.fromEntries(ids.map((id) => [id, p.groups[id]!])) };
}

/** Text that is equal for groups that are the same in every way that matters. */
export function sameness(s: Saved): string {
  const of = (id: number): string => {
    const g = s.groups[id]!;
    return JSON.stringify([g.name, Object.values(g.blocks).map((b) => (b.type === 'group' ? { ...b, group: of(b.group!) } : b)), Object.values(g.cables)]);
  };
  return of(s.group);
}

/**
 * Bring a saved group into a patch, reusing one that is already there if it is
 * identical, unless it should have contents of its own. */
export function bringIn(p: Patch, s: Saved, own = false): { patch: Patch; group: number } {
  const wanted = own ? '' : sameness(s);
  for (const g of Object.values(p.groups)) if (sameness({ group: g.id, groups: p.groups }) === wanted) return { patch: p, group: g.id };
  const became = new Map<number, number>();
  const groups = { ...p.groups };
  for (const id of innerFirst(s.groups)) {
    const to = nextId(groups);
    became.set(id, to);
    const g = s.groups[id]!;
    groups[to] = {
      ...g, id: to,
      blocks: Object.fromEntries(Object.values(g.blocks).map((b) => [b.id, b.type === 'group' ? { ...b, group: became.get(b.group!)! } : b])),
    };
  }
  return { patch: { ...p, groups }, group: became.get(s.group)! };
}

/** Place a copy of a group. */
export function addCopy(p: Patch, group: number, x: number, y: number): { patch: Patch; id: number } {
  const g = p.groups[group]!;
  const id = nextId(p.blocks);
  const b: Block = { ...newBlock(id, 'group', x, y), group, title: g.name, ports: portsOfGroup(g) };
  b.numbers = Object.fromEntries(b.ports!.map((n) => [n.key, n.start]));
  return { patch: { ...p, blocks: { ...p.blocks, [id]: b } }, id };
}
