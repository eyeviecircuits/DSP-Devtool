// The panel for the selected block or cable: every number, switch and limit.
import { BLOCK_DEFS, delayBytes, formatKB, limitNotes, numberProblem } from '../model/blocks';
import type { Block, NumberDef } from '../model/blocks';
import { digitAt, formatNumber, leadingPlace, parseNumber, stepAtPlace } from '../model/decimal';
import { blockName, cableInto, removeBlock, removeCable, setNumber, setPot, setSwitch, setToggle } from '../model/patch';
import type { Patch } from '../model/patch';
import type { Store } from '../store';
import type { Selection } from './canvas';

const COLUMNS = 6;
const DRAG_STEP = 16; // points of finger travel per digit step

type Child = Node | string | null;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...kids.filter((k): k is Node | string => k !== null));
  return el;
}
export function button(text: string, onTap: () => void, cls = ''): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onTap);
  return b;
}

/** A number the editor can change: a block's own, or a pot position. */
interface Field {
  get: (p: Patch) => number;
  set: (p: Patch, v: number) => Patch;
  problem: (v: number) => string | null;
}

export class Inspector {
  private selection: Selection = null;
  private editing: string | null = null;
  private typed: string | null = null; // keypad text not yet applied
  private top = 2; // decimal place of the leftmost column
  private refresh: (() => void) | null = null;
  private message = '';
  private frozen = false;

  constructor(private el: HTMLElement, private store: Store, private close: () => void) {
    store.subscribe((e) => (e === 'commit' ? this.render() : this.refresh?.()));
    addEventListener('keydown', (e) => this.key(e));
  }

  show(s: Selection) {
    this.flush();
    this.selection = s;
    this.editing = null;
    if (s?.kind === 'block' && s.edit) this.edit(s.edit);
    this.render();
  }

  /** Apply typed digits that were never confirmed. */
  private flush() {
    if (this.typed === null || !this.editing) return;
    this.apply();
    this.typed = null;
  }

  /** Forget typed digits, so undo acts on the last real change. */
  discardTyped() { this.typed = null; this.message = ''; }

  private block(): Block | null {
    return this.selection?.kind === 'block' ? this.store.patch.blocks[this.selection.id] ?? null : null;
  }

  private field(key: string): Field | null {
    const b = this.block();
    if (!b) return null;
    if (b.type === 'pot') {
      const i = Number(b.switches.index) - 1;
      return {
        get: (p) => p.pots[i]!, set: (p, v) => setPot(p, i, v),
        problem: (v) => (v >= 0 && v <= 1 ? null : 'a pot goes from 0 to 1'),
      };
    }
    return {
      get: (p) => p.blocks[b.id]!.numbers[key]!, set: (p, v) => setNumber(p, b.id, key, v),
      problem: (v) => numberProblem(this.block() ?? b, key, v),
    };
  }

  private edit(key: string) {
    this.flush();
    this.editing = this.editing === key ? null : key;
    this.typed = null;
    this.message = '';
    const f = this.editing ? this.field(key) : null;
    if (f) this.top = Math.max(2, leadingPlace(f.get(this.store.patch)));
  }

  private render() {
    if (this.frozen) return;
    this.refresh = null;
    const s = this.selection;
    const p = this.store.patch;
    const gone = !s || (s.kind === 'block' ? !p.blocks[s.id] : !p.cables[s.id]);
    this.el.hidden = gone;
    const scroll = this.el.scrollTop;
    this.el.replaceChildren();
    if (gone) { if (s) { this.selection = null; this.typed = null; this.editing = null; this.close(); } return; }
    if (s.kind === 'cable') this.renderCable(p, s.id); else this.renderBlock(p, p.blocks[s.id]!);
    this.el.scrollTop = scroll;
  }

  private head(title: string) {
    this.el.append(h('div', 'panel-head', h('span', 'title', title), button('close', () => { this.flush(); this.close(); })));
  }

  private renderCable(p: Patch, id: number) {
    const c = p.cables[id]!;
    this.head('Cable');
    this.el.append(
      h('div', 'note', `${blockName(p.blocks[c.from]!)} > ${blockName(p.blocks[c.to]!)} ${c.input}`),
    );
    if (c.loopDelay) this.el.append(h('div', 'note loud', 'Closed a loop: carries a 1-sample delay.'));
    this.el.append(button('Delete cable', () => this.store.commit(removeCable(this.store.base, id)), 'delete'));
  }

  private renderBlock(p: Patch, b: Block) {
    const d = BLOCK_DEFS[b.type];
    this.head(blockName(b));
    for (const n of d.inputs) this.numberRow(p, b, n, cableInto(p, b.id, n.key)?.id ?? null);
    for (const sw of d.switches) {
      this.el.append(h('div', 'label', sw.label), this.choices(sw.options, b.switches[sw.key]!, (v) => {
        this.flush();
        this.commitSwitch(b, sw.key, v);
      }));
    }
    for (const n of d.numbers) this.numberRow(p, b, n, null);
    if (b.type === 'pot') {
      this.numberRow(p, b, { key: 'position', label: 'position', start: 0 }, null);
      this.slider(Number(b.switches.index) - 1);
    }
    if (b.type === 'toggle') {
      const i = Number(b.switches.index) - 1;
      this.el.append(h('div', 'label', 'position'), this.choices(['-1', '0', '1'], String(p.toggles[i]),
        (v) => this.store.commit(setToggle(this.store.base, i, Number(v)))));
    }
    if (b.type === 'delay') this.el.append(h('div', 'note', `memory ${formatKB(delayBytes(b))}`));
    for (const note of limitNotes(b, !!cableInto(p, b.id, 'time'))) {
      this.el.append(h('div', /^(CLIPS|held|no sound)/.test(note) ? 'note loud' : 'note', note));
    }
    this.el.append(button('Delete block', () => { this.typed = null; this.store.commit(removeBlock(this.store.base, b.id)); }, 'delete'));
  }

  private commitSwitch(b: Block, key: string, v: string) {
    let next = setSwitch(this.store.base, b.id, key, v);
    // Cubic needs a buffer of at least two samples.
    const nb = next.blocks[b.id]!;
    if (nb.type === 'delay' && numberProblem(nb, 'max', nb.numbers.max!)) next = setNumber(next, b.id, 'max', 2);
    this.store.commit(next);
  }

  private choices(options: string[], current: string, pick: (v: string) => void): HTMLElement {
    const row = h('div', options.length > 4 ? 'choices many' : 'choices');
    for (const o of options) {
      const btn = button(o, () => pick(o), o === current ? 'on' : '');
      btn.setAttribute('aria-pressed', String(o === current));
      row.append(btn);
    }
    return row;
  }

  private numberRow(p: Patch, b: Block, n: NumberDef, cable: number | null) {
    const f = this.field(n.key)!;
    const value = h('span', 'value', formatNumber(f.get(p)));
    const row = h('button', 'number-row', h('span', '', n.label), value);
    row.type = 'button';
    row.dataset.key = n.key;
    row.addEventListener('click', () => { this.edit(n.key); this.render(); });
    this.el.append(row);
    if (cable !== null) {
      const from = blockName(p.blocks[p.cables[cable]!.from]!);
      this.el.append(h('div', 'note', `Using ${from}. This number applies when unplugged.`),
        button('Unplug', () => { this.flush(); this.store.commit(removeCable(this.store.base, cable)); }));
    }
    if (this.editing === n.key) this.numberEditor(f, value);
    else if (b.type === 'pot') this.refresh = () => { value.textContent = formatNumber(f.get(this.store.patch)); };
  }

  private numberEditor(f: Field, rowValue: HTMLElement) {
    const digits: [HTMLElement, number][] = [];
    const columns = h('div', 'columns');
    columns.append(button('<', () => { this.top++; this.render(); }, 'shift'));
    for (let i = 0; i < COLUMNS; i++) {
      const place = this.top - i;
      const digit = h('span', 'digit');
      const col = h('div', 'column', digit, h('span', 'place', placeName(place)));
      col.dataset.place = String(place);
      digits.push([digit, place]);
      this.dragDigit(col, place, f);
      columns.append(col);
    }
    columns.append(button('>', () => { this.top--; this.render(); }, 'shift'));

    const note = h('div', 'note loud');
    const refresh = () => {
      const v = f.get(this.store.patch);
      rowValue.textContent = this.typed ?? formatNumber(v);
      rowValue.classList.toggle('typing', this.typed !== null);
      for (const [el, place] of digits) el.textContent = String(digitAt(v, place));
      note.textContent = this.message;
    };
    this.refresh = refresh;

    const pad = h('div', 'keypad');
    for (const k of ['7', '8', '9', 'del', '4', '5', '6', '+/-', '1', '2', '3', 'clear', '0', '.', 'ok']) {
      pad.append(button(k, () => this.press(k), k === 'ok' ? 'wide' : ''));
    }
    this.el.append(columns, note, pad);
    refresh();
  }

  private dragDigit(col: HTMLElement, place: number, f: Field) {
    col.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) return;
      e.preventDefault();
      col.setPointerCapture(e.pointerId);
      this.flushQuietly(f);
      const start = f.get(this.store.base);
      const y0 = e.clientY;
      col.classList.add('active');
      const move = (m: PointerEvent) => {
        if (m.pointerId !== e.pointerId || !col.isConnected) return;
        let steps = Math.trunc((y0 - m.clientY) / DRAG_STEP);
        this.message = '';
        // At a real limit, stop at the last value that is allowed.
        while (steps) {
          const why = f.problem(stepAtPlace(start, place, steps));
          if (!why) break;
          this.message = why;
          steps -= Math.sign(steps);
        }
        this.store.preview(f.set(this.store.base, stepAtPlace(start, place, steps)));
      };
      const end = (u: PointerEvent) => {
        if (u.pointerId !== e.pointerId) return;
        col.removeEventListener('pointermove', move);
        if (u.type === 'pointerup') this.store.commit(this.store.patch); else this.store.cancel();
      };
      col.addEventListener('pointermove', move);
      col.addEventListener('pointerup', end, { once: true });
      col.addEventListener('pointercancel', end, { once: true });
    });
  }

  /** Apply typed digits without rebuilding the panel, which would drop the finger's column. */
  private flushQuietly(f: Field) {
    const v = this.typed === null ? null : parseNumber(this.typed);
    this.typed = null;
    this.message = '';
    if (v !== null && !f.problem(v)) {
      this.frozen = true;
      this.store.commit(f.set(this.store.base, v));
      this.frozen = false;
    }
    this.refresh?.();
  }

  private slider(i: number) {
    const fill = h('div', 'fill');
    const bar = h('div', 'slider', fill);
    const paint = () => { fill.style.width = `${this.store.patch.pots[i]! * 100}%`; };
    paint();
    const before = this.refresh;
    this.refresh = () => { before?.(); paint(); };
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.typed = null;
      bar.setPointerCapture(e.pointerId);
      const at = (m: PointerEvent) => {
        if (!bar.isConnected) return;
        const r = bar.getBoundingClientRect();
        const v = Math.min(1, Math.max(0, (m.clientX - r.left) / r.width));
        this.store.preview(setPot(this.store.base, i, Math.round(v * 1000) / 1000));
      };
      at(e);
      bar.addEventListener('pointermove', at);
      bar.addEventListener('pointerup', () => this.store.commit(this.store.patch), { once: true });
      bar.addEventListener('pointercancel', () => this.store.cancel(), { once: true });
    });
    this.el.append(bar);
  }

  private press(k: string) {
    if (!this.editing) return;
    this.message = '';
    const t = this.typed ?? '';
    if (k === 'ok') { this.apply(); return; }
    if (k === 'clear') this.typed = '';
    else if (k === 'del') this.typed = (this.typed ?? formatNumber(this.field(this.editing)!.get(this.store.patch))).slice(0, -1);
    else if (k === '+/-') {
      const from = this.typed ?? formatNumber(this.field(this.editing)!.get(this.store.patch));
      this.typed = from.startsWith('-') ? from.slice(1) : `-${from}`;
    } else this.typed = t + k;
    this.refresh?.();
  }

  private apply() {
    const f = this.editing ? this.field(this.editing) : null;
    if (!f || this.typed === null) return;
    const v = parseNumber(this.typed);
    const why = v === null ? 'not a number' : f.problem(v);
    if (why) { this.message = why; this.refresh?.(); return; }
    this.typed = null;
    this.message = '';
    this.top = Math.max(2, leadingPlace(v!));
    this.store.commit(f.set(this.store.base, v!));
  }

  private key(e: KeyboardEvent) {
    if (!this.editing || e.metaKey || e.ctrlKey || e.altKey || e.target instanceof HTMLInputElement) return;
    const k = e.key;
    const name = k === 'Enter' ? 'ok' : k === 'Backspace' ? 'del' : /^[0-9.eE]$/.test(k) ? k : null;
    if (k === '-') {
      // After an exponent the minus belongs there; otherwise it flips the sign.
      if (/e$/i.test(this.typed ?? '')) { this.typed += '-'; this.refresh?.(); } else this.press('+/-');
    } else if (name) this.press(name);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}

function placeName(place: number): string {
  if (place > 5 || place < -4) return `1e${place}`;
  return place >= 0 ? String(10 ** place) : (10 ** place).toFixed(-place).replace(/^0/, '');
}
