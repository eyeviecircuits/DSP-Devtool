// The one place the current patch lives. Edits either preview (mid-gesture) or commit (one undo step).
import { applyDelta, diff } from './model/history';
import type { Delta } from './model/history';
import { emptyPatch } from './model/patch';
import type { Patch } from './model/patch';
import type { Saved, Storage } from './storage';

export type Event = 'commit' | 'preview';

export class Store {
  private committed = emptyPatch();
  private live: Patch | null = null;
  private history: Delta[] = [];
  private cursor = 0;
  private listeners: ((e: Event) => void)[] = [];
  storage: Storage | null = null;
  onStorageError: (e: unknown) => void = () => {};

  get patch(): Patch { return this.live ?? this.committed; }
  get base(): Patch { return this.committed; }
  get canUndo() { return this.cursor > 0; }
  get canRedo() { return this.cursor < this.history.length; }

  subscribe(f: (e: Event) => void) { this.listeners.push(f); }
  private emit(e: Event) { for (const f of this.listeners) f(e); }

  restore(s: Saved) {
    this.committed = s.patch;
    this.history = s.history;
    this.cursor = s.cursor;
    this.emit('commit');
  }

  preview(p: Patch) { this.live = p; this.emit('preview'); }
  cancel() { if (this.live) { this.live = null; this.emit('commit'); } }

  commit(p: Patch) {
    this.live = null;
    const d = diff(this.committed, p);
    if (d) {
      this.history.length = this.cursor;
      this.history.push(d);
      this.cursor++;
      this.committed = p;
      this.persist(d);
    }
    this.emit('commit');
  }

  undo() {
    this.live = null;
    if (!this.canUndo) return;
    this.committed = applyDelta(this.committed, this.history[--this.cursor]!, 'undo');
    this.persist();
    this.emit('commit');
  }

  redo() {
    this.live = null;
    if (!this.canRedo) return;
    this.committed = applyDelta(this.committed, this.history[this.cursor++]!, 'redo');
    this.persist();
    this.emit('commit');
  }

  private persist(added?: Delta) {
    try {
      this.storage?.save(this.committed, this.cursor, added).catch(this.onStorageError);
    } catch (e) { this.onStorageError(e); }
  }
}
