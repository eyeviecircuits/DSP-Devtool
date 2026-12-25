// Undo and redo. Each step stores only what changed, so depth is not limited.
import type { Block } from './blocks';
import type { Cable, Group, Patch } from './patch';

type Change<T> = [id: number, before: T | null, after: T | null];
type Pair<T> = [before: T, after: T];

export interface Delta {
  blocks: Change<Block>[];
  cables: Change<Cable>[];
  name?: Pair<string>;
  pots?: Pair<number[]>;
  toggles?: Pair<number[]>;
  groups?: Change<Group>[]; // absent in history saved before groups
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function diffRecords<T>(a: Record<number, T>, b: Record<number, T>): Change<T>[] {
  const out: Change<T>[] = [];
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)].map(Number))) {
    const x = a[id] ?? null;
    const y = b[id] ?? null;
    if (!same(x, y)) out.push([id, x, y]);
  }
  return out;
}

/** What changed, or null if nothing did. */
export function diff(a: Patch, b: Patch): Delta | null {
  const d: Delta = { blocks: diffRecords(a.blocks, b.blocks), cables: diffRecords(a.cables, b.cables) };
  if (a.name !== b.name) d.name = [a.name, b.name];
  if (!same(a.pots, b.pots)) d.pots = [a.pots, b.pots];
  if (!same(a.toggles, b.toggles)) d.toggles = [a.toggles, b.toggles];
  const groups = diffRecords(a.groups, b.groups);
  if (groups.length) d.groups = groups;
  return d.groups || d.blocks.length || d.cables.length || d.name || d.pots || d.toggles ? d : null;
}

export function applyDelta(p: Patch, d: Delta, direction: 'undo' | 'redo'): Patch {
  const pick = direction === 'undo' ? 0 : 1;
  const patchRecord = <T>(rec: Record<number, T>, changes: Change<T>[]) => {
    const out = { ...rec };
    for (const c of changes) {
      const v = c[pick + 1] as T | null;
      if (v === null) delete out[c[0]]; else out[c[0]] = v;
    }
    return out;
  };
  return {
    name: d.name ? d.name[pick]! : p.name,
    blocks: patchRecord(p.blocks, d.blocks),
    cables: patchRecord(p.cables, d.cables),
    pots: d.pots ? d.pots[pick]! : p.pots,
    toggles: d.toggles ? d.toggles[pick]! : p.toggles,
    groups: d.groups ? patchRecord(p.groups, d.groups) : p.groups,
  };
}
