// Autosave. The patch and its whole undo history live in IndexedDB.
import type { Delta } from './model/history';
import { fromFile, toFile, upgradeBlock } from './model/patch';
import type { Patch } from './model/patch';
import type { Wav } from './audio/wav';

export interface Saved { patch: Patch; history: Delta[]; cursor: number }

const done = (t: IDBTransaction) => new Promise<void>((ok, no) => {
  t.oncomplete = () => ok();
  t.onabort = t.onerror = () => no(t.error ?? new Error('storage failed'));
});
const result = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => {
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

export class Storage {
  private constructor(private db: IDBDatabase) {}

  static async open(): Promise<Storage> {
    const r = indexedDB.open('dsp-patcher', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('state');
      r.result.createObjectStore('history');
    };
    return new Storage(await result(r));
  }

  async load(): Promise<Saved | null> {
    const t = this.db.transaction(['state', 'history']);
    const [state, history] = await Promise.all([
      result(t.objectStore('state').get('main')) as Promise<{ file: unknown; cursor: number } | undefined>,
      result(t.objectStore('history').getAll()) as Promise<Delta[]>,
    ]);
    if (!state) return null;
    try {
      const patch = fromFile(state.file);
      if ((state.file as { version: number }).version === 1) {
        for (const d of history) for (const c of d.blocks) { c[1] &&= upgradeBlock(c[1]); c[2] &&= upgradeBlock(c[2]); }
        const w = this.db.transaction(['state', 'history'], 'readwrite');
        history.forEach((d, i) => w.objectStore('history').put(d, i));
        w.objectStore('state').put({ file: toFile(patch), cursor: state.cursor }, 'main');
        await done(w);
      }
      return { patch, history, cursor: state.cursor };
    } catch (e) {
      // Keep the unreadable copy instead of letting the next change overwrite it.
      const w = this.db.transaction('state', 'readwrite');
      w.objectStore('state').put(state, `unreadable-${Date.now()}`);
      await done(w);
      throw e;
    }
  }

  /** The last imported WAV. It stays on this device and never goes into patch files. */
  async loadWav(): Promise<Wav | null> {
    return (await result(this.db.transaction('state').objectStore('state').get('wav')) as Wav | undefined) ?? null;
  }
  /** Snapshots and the group library, kept beside the patch. */
  async loadExtra(key: 'snapshots' | 'library'): Promise<unknown> {
    return result(this.db.transaction('state').objectStore('state').get(key));
  }
  saveExtra(key: 'snapshots' | 'library', value: unknown): Promise<void> {
    const t = this.db.transaction('state', 'readwrite');
    t.objectStore('state').put(value, key);
    return done(t);
  }
  saveWav(wav: Wav): Promise<void> {
    const t = this.db.transaction('state', 'readwrite');
    t.objectStore('state').put(wav, 'wav');
    return done(t);
  }

  /** One transaction, so a sudden close can't leave the patch and history out of step. */
  save(patch: Patch, cursor: number, added?: Delta): Promise<void> {
    const t = this.db.transaction(['state', 'history'], 'readwrite');
    if (added) {
      const h = t.objectStore('history');
      h.delete(IDBKeyRange.lowerBound(cursor - 1));
      h.put(added, cursor - 1);
    }
    t.objectStore('state').put({ file: toFile(patch), cursor }, 'main');
    t.commit(); // don't wait for the page to come back to it: the app may be closing
    return done(t);
  }
}
