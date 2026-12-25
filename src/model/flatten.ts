// Replaces every copy of a group with its contents, leaving only blocks the engine knows.
import { inputsOf, mainInput, newBlock } from './blocks';
import type { Block } from './blocks';
import type { Cable, Patch } from './patch';

/**
 * Steady numbers for running blocks, so each keeps its state from edit to edit. A block is known
 * by the copies it sits in: "4" is block 4, "7/4" is block 4 inside copy 7.
 */
export class IdBook {
  private ids = new Map<string, number>();
  private names = new Map<number, string>();
  private next = 1e6;
  get(path: string): number {
    let id = this.ids.get(path);
    if (id === undefined) {
      const own = /^\d+$/.test(path) ? Number(path) : 0;
      id = own && !this.names.has(own) ? own : this.next++;
      this.ids.set(path, id);
      this.names.set(id, path);
    }
    return id;
  }
  pathOf(id: number): string | undefined { return this.names.get(id); }
  /** The block at one path is now at another: grouping must not make its delay forget. */
  move(from: string, to: string) {
    for (const [path, id] of [...this.ids]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      const there = to + path.slice(from.length);
      this.ids.delete(path);
      const old = this.ids.get(there);
      if (old !== undefined) this.names.delete(old);
      this.ids.set(there, id);
      this.names.set(id, there);
    }
  }
}

export interface Flat {
  patch: Patch;
  /** The running block whose output appears at any block's output, by path. Missing if it is a plain number. */
  heard: Map<string, number>;
}

type Source = { value: number } | { id: number; delays: number };
interface Place { path: string; blocks: Record<number, Block>; into: Map<string, Cable>; parent: Place | null; copy: Block | null }

export function flatten(p: Patch, book = new IdBook()): Flat {
  const heard = new Map<string, number>();
  const index = (cables: Record<number, Cable>) => new Map(Object.values(cables).map((c) => [`${c.to} ${c.input}`, c]));
  const blocks: Record<number, Block> = {};
  const cables: Record<number, Cable> = {};
  let nextCable = 1;
  const places = new Map<string, Place>();
  const inside = (at: Place, b: Block): Place => {
    const path = `${at.path}${b.id}/`;
    let place = places.get(path);
    if (!place) {
      const g = p.groups[b.group!]!;
      places.set(path, place = { path, blocks: g.blocks, into: index(g.cables), parent: at, copy: b });
    }
    return place;
  };

  // Follow a cable back through group ends to the block, or the number, it really comes from.
  const busy = new Set<string>();
  const input = (at: Place, b: Block, key: string): Source => {
    const c = at.into.get(`${b.id} ${key}`);
    if (!c) return { value: b.numbers[key]! };
    const s = output(at, at.blocks[c.from]!);
    return 'value' in s || !c.loopDelay ? s : { id: s.id, delays: s.delays + 1 };
  };
  const output = (at: Place, b: Block): Source => {
    const path = `${at.path}${b.id}`;
    if (b.type !== 'group' && b.type !== 'gin') return { id: book.get(path), delays: 0 };
    if (busy.has(path)) return { value: 0 }; // a loop of bare wire holds nothing
    busy.add(path);
    let s: Source = { value: 0 };
    if (b.type === 'gin') s = input(at.parent!, at.copy!, `i${b.id}`);
    else if (b.off) { const main = mainInput(b); if (main) s = input(at, b, main); }
    else {
      const inner = inside(at, b);
      const end = Object.values(inner.blocks).find((k) => k.type === 'gout');
      if (end) s = input(inner, end, 'signal');
    }
    busy.delete(path);
    return s;
  };

  const waits = new Map<string, number>();
  /** A block whose previous output is `id` delayed by `delays` samples. */
  const wait = (id: number, delays: number): number => {
    if (delays <= 1) return id;
    const key = `${id}~${delays}`;
    let to = waits.get(key);
    if (to === undefined) {
      waits.set(key, to = book.get(key));
      blocks[to] = newBlock(to, 'add', 0, 0);
      cables[nextCable] = { id: nextCable++, from: wait(id, delays - 1), to, input: 'a', loopDelay: true };
    }
    return to;
  };

  const walk = (at: Place) => {
    for (const b of Object.values(at.blocks)) {
      const s = b.type === 'gout' || b.type === 'out' ? null : output(at, b);
      if (s && 'id' in s) heard.set(`${at.path}${b.id}`, s.id);
      if (b.type === 'group') { walk(inside(at, b)); continue; }
      if (b.type === 'gin' || b.type === 'gout') continue;
      const id = book.get(`${at.path}${b.id}`);
      const flat: Block = { ...b, id };
      for (const { key } of inputsOf(b)) {
        const from = input(at, b, key);
        if ('value' in from) {
          if (from.value !== b.numbers[key]) flat.numbers = { ...flat.numbers, [key]: from.value };
        } else cables[nextCable] = { id: nextCable++, from: wait(from.id, from.delays), to: id, input: key, loopDelay: from.delays > 0 };
      }
      blocks[id] = flat;
    }
  };
  walk({ path: '', blocks: p.blocks, into: index(p.cables), parent: null, copy: null });
  return { patch: { ...p, blocks, cables, groups: {} }, heard };
}
