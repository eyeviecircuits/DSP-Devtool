// The bar for the selected block or cable: every number, switch and limit.
import { BLOCK_DEFS, inputsOf, mainInput, delayBytes, formatKB, isWarning, limitNotes, numberProblem } from '../model/blocks';
import type { Block, BlockType, NumberDef } from '../model/blocks';
import { digitAt, formatNumber, leadingPlace, parseNumber, stepAtPlace } from '../model/decimal';
import { blockName, cableInto, flipBlock, removeBlock, removeCable, setRoute, setNumber, setPot, setSwitch, setToggle } from '../model/patch';
import type { Patch } from '../model/patch';
import type { Store } from '../store';
import type { Selection } from './canvas';
import { readout } from './faces';

const COLUMNS = 7;
/** The number whose digits show as soon as a block is selected. */
const FIRST: Partial<Record<BlockType, string>> = {
  delay: 'time', add: 'b', multiply: 'b', smooth: 'amount', ramp: 'rate', noise: 'seed', compare: 'b', pot: 'position', gin: 'start',
};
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

/** Things the bar can ask for that reach beyond one block. */
export interface BarActions {
  expose: ((id: number, input: string, slider: boolean) => void) | null; // only inside a group
  power: (id: number) => void;
  surprise: (id: number) => void;
  group: (ids: number[]) => void;
  duplicate: (ids: number[]) => void;
  mutate: (ids: number[]) => void;
  remove: (ids: number[]) => void;
  open: (id: number) => void;
  ungroup: (id: number) => void;
  rename: (id: number) => void;
  separate: ((id: number) => void) | null; // only if there are other copies
  save: ((id: number) => void) | null; // only if the library doesn't have it as it is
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
  private keypad = false;
  private typed: string | null = null; // keypad text not yet applied
  private top = 2; // decimal place of the leftmost column
  private refresh: (() => void) | null = null;
  private message = '';
  private frozen = false;

  /** Opens or closes the shape editor of the selected Curve. */
  onShape: () => void = () => {};
  actions: (id: number) => BarActions = () => { throw new Error('not connected'); };

  constructor(private el: HTMLElement, private pad: HTMLElement, private store: Store, private close: () => void) {
    store.subscribe((e) => (e === 'commit' ? this.render() : this.refresh?.()));
    addEventListener('keydown', (e) => this.key(e));
  }

  show(s: Selection) {
    this.flush();
    this.selection = s;
    this.editing = null;
    this.keypad = false;
    const b = this.block();
    const first = (s?.kind === 'block' && s.edit) || (b && b.type !== 'group' && FIRST[b.type]);
    if (b && first && !cableInto(this.store.patch, b.id, first)) this.edit(first);
    this.el.scrollLeft = 0;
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
    this.editing = key;
    this.typed = null;
    this.message = '';
    const f = this.field(key);
    if (f) this.top = Math.max(2, leadingPlace(f.get(this.store.patch)));
  }

  private render() {
    if (this.frozen) return;
    this.refresh = null;
    const s = this.selection;
    const p = this.store.patch;
    const gone = !s || (s.kind === 'block' ? !p.blocks[s.id] : s.kind === 'blocks' ? !s.ids.every((id) => p.blocks[id]) : !p.cables[s.id]);
    this.el.hidden = gone;
    const scroll = this.el.scrollLeft;
    this.el.replaceChildren();
    this.pad.hidden = gone || !this.keypad || !this.editing;
    if (gone) { if (s) { this.selection = null; this.typed = null; this.editing = null; this.close(); } return; }
    if (s.kind === 'cable') this.renderCable(p, s.id);
    else if (s.kind === 'blocks') this.renderMany(s.ids);
    else this.renderBlock(p, p.blocks[s.id]!);
    this.el.scrollLeft = scroll;
    this.placePad();
  }

  private head(title: string, ...actions: HTMLElement[]) {
    this.el.append(h('div', 'group', h('div', 'caption title', title),
      h('div', 'row', ...actions, button('Close', () => { this.flush(); this.close(); }))));
  }

  private notes(...lines: [text: string, loud?: boolean][]) {
    if (lines.length) this.el.append(h('div', 'notes', ...lines.map(([t, loud]) => h('div', loud ? 'loud' : '', t))));
  }

  private renderCable(p: Patch, id: number) {
    const c = p.cables[id]!;
    this.head('Cable',
      button('Delete cable', () => this.store.commit(removeCable(this.store.base, id)), 'delete'),
      ...(c.route ? [button('Route automatically', () => this.store.commit(setRoute(this.store.base, id, null)))] : []));
    this.notes([`${blockName(p.blocks[c.from]!)} to ${blockName(p.blocks[c.to]!)} ${c.input}`],
      ...(c.loopDelay ? [['Closed a loop: carries a 1-sample delay.', true] as [string, boolean]] : []),
      ['Drag any part of a cable to move it.']);
  }

  private renderMany(ids: number[]) {
    const act = this.actions(0);
    this.head(`${ids.length} blocks`,
      button('Make group', () => act.group(ids), 'strong'),
      button('Duplicate', () => act.duplicate(ids)),
      button('Mutate these', () => act.mutate(ids)),
      button('Delete blocks', () => act.remove(ids), 'delete'));
    this.notes(['Drag any of them to move them all.']);
  }

  private renderBlock(p: Patch, b: Block) {
    const d = BLOCK_DEFS[b.type];
    const act = this.actions(b.id);
    if (b.type === 'group') { this.renderGroup(p, b, act); return; }
    this.head(blockName(b),
      button('Flip', () => { this.flush(); this.store.commit(flipBlock(this.store.base, b.id)); }),
      ...(b.type === 'out' || b.type === 'gout' ? [] : [button('Duplicate', () => { this.flush(); act.duplicate([b.id]); })]),
      button('Delete block', () => { this.typed = null; this.store.commit(removeBlock(this.store.base, b.id)); }, 'delete'));
    if (b.type === 'gin') this.group('name', button(b.title!, () => act.rename(b.id), 'plain'));
    if (b.type === 'curve') this.group('shape', button('Edit shape', () => this.onShape()));
    // The main number and the switches first. Other inputs, often plugged in, come last.
    const numbers = [...inputsOf(b), ...d.numbers.filter((n) => n.key === FIRST[b.type]), ...(b.type === 'pot' ? [{ key: 'position', label: 'position', start: 0 }] : [])];
    numbers.sort((x, y) => Number(y.key === FIRST[b.type]) - Number(x.key === FIRST[b.type]));
    const main = numbers[0]?.key === FIRST[b.type] ? numbers.shift() : undefined;
    if (main) this.numberField(p, b, main, cableInto(p, b.id, main.key)?.id ?? null);
    if (b.type === 'pot') this.slider(Number(b.switches.index) - 1);
    if (b.type === 'toggle') {
      const i = Number(b.switches.index) - 1;
      this.group('position', this.choices(['-1', '0', '1'], String(p.toggles[i]),
        (v) => this.store.commit(setToggle(this.store.base, i, Number(v)))));
    }
    for (const sw of d.switches) {
      this.group(sw.label, this.choices(sw.options, b.switches[sw.key]!, (v) => {
        this.flush();
        this.commitSwitch(b, sw.key, v);
      }));
    }
    for (const n of d.numbers) if (n !== main) this.numberField(p, b, n, null);
    for (const n of numbers) this.numberField(p, b, n, cableInto(p, b.id, n.key)?.id ?? null);
    this.notes(...(b.type === 'delay' ? [[`memory ${formatKB(delayBytes(b))}`] as [string]] : []),
      ...limitNotes(b, !!cableInto(p, b.id, 'time')).map((t) => [t, isWarning(t)] as [string, boolean]));
  }

  private group(caption: string, ...kids: HTMLElement[]) {
    this.el.append(h('div', 'group', h('div', 'caption', caption), h('div', 'row', ...kids)));
  }

  /** A big block: what you play with first, the workings last. */
  private renderGroup(p: Patch, b: Block, act: BarActions) {
    this.head(b.title!,
      button('Look inside', () => act.open(b.id), 'strong'),
      button('Surprise me', () => act.surprise(b.id)),
      button(b.off ? 'Turn on' : 'Turn off', () => act.power(b.id)),
      button('Duplicate', () => act.duplicate([b.id])),
      button('Delete block', () => this.store.commit(removeBlock(this.store.base, b.id)), 'delete'));
    for (const n of b.ports!) {
      const cable = cableInto(p, b.id, n.key);
      if (!n.slider) { if (n.key !== mainInput(b)) this.numberField(p, b, n, cable?.id ?? null); continue; }
      if (cable) {
        this.group(n.label, h('div', 'turned', `turned by ${blockName(p.blocks[cable.from]!)}`),
          button('Unplug', () => this.store.commit(removeCable(this.store.base, cable.id))));
      } else this.group(n.label, this.fader(b.id, n.key));
    }
    this.group('this block', button('Rename', () => act.rename(b.id)), button('Flip', () => this.store.commit(flipBlock(this.store.base, b.id))),
      button('Ungroup', () => act.ungroup(b.id)),
      ...(act.separate ? [button('Make separate', () => act.separate!(b.id))] : []),
      ...(act.save ? [button('Save as mine', () => act.save!(b.id))] : []));
  }

  private say(id: number, key: string, v: number) {
    const b = this.store.patch.blocks[id];
    return readout(b && this.store.patch.groups[b.group!], key, v);
  }

  private fader(id: number, key: string): HTMLElement {
    const bar = h('div', 'fader');
    const { tint } = this.store.patch.groups[this.store.patch.blocks[id]!.group!]!;
    if (tint !== undefined) bar.style.setProperty('--fill', `color-mix(in srgb, hsl(${tint} 72% 50%) 38%, var(--bg))`);
    const show = () => {
      const v = this.store.patch.blocks[id]?.numbers[key] ?? 0;
      bar.style.setProperty('--at', `${v * 100}%`);
      bar.textContent = this.say(id, key, v);
    };
    show();
    const before = this.refresh;
    this.refresh = () => { before?.(); show(); };
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      const set = (m: PointerEvent) => {
        if (!bar.isConnected) return;
        const r = bar.getBoundingClientRect();
        this.store.preview(setNumber(this.store.base, id, key, Math.round(Math.min(1, Math.max(0, (m.clientX - r.left) / r.width)) * 1000) / 1000));
      };
      set(e);
      bar.addEventListener('pointermove', set);
      bar.addEventListener('pointerup', () => this.store.commit(this.store.patch), { once: true });
      bar.addEventListener('pointercancel', () => this.store.cancel(), { once: true });
    });
    return bar;
  }

  private commitSwitch(b: Block, key: string, v: string) {
    let next = setSwitch(this.store.base, b.id, key, v);
    // Cubic needs a buffer of at least two samples.
    const nb = next.blocks[b.id]!;
    if (nb.type === 'delay' && numberProblem(nb, 'max', nb.numbers.max!)) next = setNumber(next, b.id, 'max', 2);
    this.store.commit(next);
  }

  private choices(options: string[], current: string, pick: (v: string) => void): HTMLElement {
    const row = h('div', 'choices');
    for (const o of options) {
      const btn = button(o, () => pick(o), o === current ? 'on' : '');
      btn.setAttribute('aria-pressed', String(o === current));
      row.append(btn);
    }
    return row;
  }

  private numberField(p: Patch, b: Block, n: NumberDef, cable: number | null) {
    const f = this.field(n.key)!;
    const active = this.editing === n.key;
    const value = h('button', active ? 'number on-edit' : 'number', formatNumber(f.get(p)));
    value.type = 'button';
    value.dataset.key = n.key;
    value.setAttribute('aria-label', `${n.label} value`);
    value.addEventListener('click', () => {
      if (active) this.keypad = !this.keypad; else { this.edit(n.key); this.keypad = true; }
      this.render();
    });
    const kids: HTMLElement[] = [value];
    if (active) kids.push(this.digits(f, value));
    const act = this.actions(b.id);
    if (active && cable === null && act.expose && inputsOf(b).some((k) => k.key === n.key)) {
      kids.push(button('Make slider', () => { this.flush(); act.expose!(b.id, n.key, true); }), button('Make input', () => { this.flush(); act.expose!(b.id, n.key, false); }));
    }
    if (cable !== null) kids.push(button('Unplug', () => { this.flush(); this.store.commit(removeCable(this.store.base, cable)); }));
    const from = cable === null ? '' : ` < ${blockName(p.blocks[p.cables[cable]!.from]!)}, unplugged value:`;
    this.group(n.label + from, ...kids);
    if (!active && b.type === 'pot') this.refresh = () => { value.textContent = formatNumber(f.get(this.store.patch)); };
  }

  private digits(f: Field, value: HTMLElement): HTMLElement {
    const digits: [HTMLElement, number][] = [];
    const columns = h('div', 'columns');
    columns.append(button('<', () => { this.top++; this.render(); }, 'shift'));
    for (let i = 0; i < COLUMNS; i++) {
      const place = this.top - i;
      const digit = h('span', 'digit');
      const col = h('div', place === -1 && i ? 'column point' : 'column', digit, h('span', 'place', placeName(place)));
      col.dataset.place = String(place);
      digits.push([digit, place]);
      this.dragDigit(col, place, f);
      columns.append(col);
    }
    columns.append(button('>', () => { this.top--; this.render(); }, 'shift'));

    const note = h('div', 'loud');
    this.pad.replaceChildren(note);
    for (const k of ['7', '8', '9', 'del', '4', '5', '6', '+/-', '1', '2', '3', 'clear', '0', '.', 'ok']) {
      this.pad.append(button(k, () => this.press(k), k === 'ok' ? 'wide' : ''));
    }
    const lead = () => leadingPlace(f.get(this.store.patch));
    const refresh = () => {
      const v = f.get(this.store.patch);
      value.textContent = this.typed ?? formatNumber(v);
      value.classList.toggle('typing', this.typed !== null);
      for (const [el, place] of digits) {
        el.textContent = String(digitAt(v, place));
        el.classList.toggle('unused', place > Math.max(0, lead()));
      }
      note.textContent = this.message;
      if (this.message) this.pad.hidden = false;
    };
    this.refresh = refresh;
    refresh();
    return columns;
  }

  /** The keypad opens above the number it edits. */
  private placePad() {
    const anchor = this.el.querySelector('.on-edit');
    if (this.pad.hidden || !anchor) return;
    this.pad.style.left = `${Math.max(8, Math.min(innerWidth - this.pad.offsetWidth - 8, anchor.getBoundingClientRect().left))}px`;
    this.pad.style.bottom = `${innerHeight - this.el.getBoundingClientRect().top + 8}px`;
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
    this.group('drag to set', bar);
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
