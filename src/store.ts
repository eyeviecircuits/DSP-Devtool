// The one place the current patch lives. Edits either preview (mid-gesture) or commit (one undo step).
//
// Inside a group, `patch` and `base` are that group's contents, so everything that edits a patch
// edits a group the same way. `whole` is always the complete patch.
import { groupAt, pathTo, putBack, viewOf } from './model/groups';
import { applyDelta, diff } from './model/history';
import type { Delta } from './model/history';
import { emptyPatch } from './model/patch';
import type { Patch } from './model/patch';
import type { Saved, Storage } from './storage';

export type Event = 'commit' | 'preview';

export class Store {
  private root = emptyPatch();
  private live: Patch | null = null;
  private history: Delta[] = [];
  private cursor = 0;
  private listeners: ((e: Event) => void)[] = [];
  /** The copies opened one inside the other to get here. Empty at the top. */
  path: number[] = [];
  onPath: () => void = () => {};
  storage: Storage | null = null;
  onStorageError: (e: unknown) => void = () => {};

  get whole(): Patch { return this.live ?? this.root; }
  get group(): number { return groupAt(this.root, this.path) ?? 0; }
  get patch(): Patch { return viewOf(this.whole, this.group); }
  get base(): Patch { return viewOf(this.root, this.group); }
  get canUndo() { return this.cursor > 0; }
  get canRedo() { return this.cursor < this.history.length; }

  subscribe(f: (e: Event) => void) { this.listeners.push(f); }
  private emit(e: Event) { for (const f of this.listeners) f(e); }

  restore(s: Saved) {
    this.root = s.patch;
    this.history = s.history;
    this.cursor = s.cursor;
    this.emit('commit');
  }

  /** Look inside a group, or back out. */
  go(path: number[]) {
    this.live = null;
    if (path.join() === this.path.join()) return;
    this.path = groupAt(this.root, path) === null ? [] : path;
    this.onPath();
    this.emit('commit');
  }

  preview(view: Patch) { this.live = putBack(this.root, this.group, view); this.emit('preview'); }
  cancel() { if (this.live) { this.live = null; this.emit('commit'); } }
  commit(view: Patch) { this.replace(putBack(this.root, this.group, view)); }

  /** Commit a complete patch: a file, a snapshot. */
  replace(next: Patch) {
    this.live = null;
    const d = diff(this.root, next);
    if (d) {
      this.history.length = this.cursor;
      this.history.push(d);
      this.cursor++;
      this.root = next;
      this.persist(d);
    }
    this.stay();
    this.emit('commit');
  }

  undo() { this.step('undo'); }
  redo() { this.step('redo'); }

  private step(way: 'undo' | 'redo') {
    this.live = null;
    if (way === 'undo' ? !this.canUndo : !this.canRedo) return;
    const d = this.history[way === 'undo' ? --this.cursor : this.cursor++]!;
    this.root = applyDelta(this.root, d, way);
    this.persist();
    this.follow(d);
    this.emit('commit');
  }

  /** Leave a group that no longer exists. */
  private stay() { if (groupAt(this.root, this.path) === null) { this.path = []; this.onPath(); } }

  /** Undo should be seen: go to where the change was. */
  private follow(d: Delta) {
    this.stay();
    const here = this.group;
    const groups = (d.groups ?? []).map(([id]) => id).filter((id) => this.root.groups[id]);
    const outside = d.blocks.length || d.cables.length;
    if (here && (groups.includes(here) || (!outside && !groups.length))) return;
    const path = outside || !groups.length ? [] : pathTo(this.root, groups[0]!);
    if (path.join() !== this.path.join()) { this.path = path; this.onPath(); }
  }

  private persist(added?: Delta) {
    try {
      this.storage?.save(this.root, this.cursor, added).catch(this.onStorageError);
    } catch (e) { this.onStorageError(e); }
  }
}
