// The play strip, shown whenever nothing is selected: snapshots, mutate, and the pots and
// toggles this patch uses. Several faders can be moved at once.
import { formatNumber } from '../model/decimal';
import { describeAmount } from '../model/mutate';
import type { MutateOptions } from '../model/mutate';
import { setPot, setToggle } from '../model/patch';
import type { Patch } from '../model/patch';
import type { Store } from '../store';
import { button, h } from './inspector';

export interface DeckActions {
  snapshots: () => { count: number; current: number };
  keep: () => void;
  recall: (i: number) => void;
  forget: (i: number) => void;
  mutate: (o: MutateOptions) => void;
}

export class Deck {
  private o: MutateOptions = { amount: 0.3, numbers: true, effects: false, cables: false, curves: false };
  private fingers = 0;
  private refresh: (() => void)[] = [];

  constructor(private el: HTMLElement, private store: Store, private act: DeckActions) {
    try { Object.assign(this.o, JSON.parse(localStorage.getItem('mutate') ?? '{}')); } catch { /* starting values */ }
    store.subscribe((e) => { if (e === 'commit') this.render(); else for (const f of this.refresh) f(); });
  }

  get options() { return this.o; }

  render() {
    if (this.fingers) return; // rebuilding would drop a fader someone is holding
    const scroll = this.el.scrollLeft;
    this.refresh = [];
    this.el.replaceChildren(...this.controls(), this.snapshots(), this.mutation());
    this.el.scrollLeft = scroll;
  }

  private group(caption: string, ...kids: HTMLElement[]) {
    return h('div', 'group', h('div', 'caption', caption), h('div', 'row', ...kids));
  }

  private snapshots() {
    const { count, current } = this.act.snapshots();
    const kids = [button('Keep', () => this.act.keep(), 'strong')];
    for (let i = 0; i < count; i++) kids.push(button(String(i + 1), () => this.act.recall(i), i === current ? 'chip on' : 'chip'));
    if (current >= 0) kids.push(button('Forget', () => this.act.forget(current), 'quiet'));
    return this.group('snapshots', ...kids);
  }

  private mutation() {
    const caption = h('div', 'caption');
    const bar = h('div', 'fader amount');
    const save = () => { try { localStorage.setItem('mutate', JSON.stringify(this.o)); } catch { /* only a setting */ } };
    const show = () => {
      bar.style.setProperty('--at', `${this.o.amount * 100}%`);
      bar.textContent = `amount ${Math.round(this.o.amount * 100)}%`;
      caption.textContent = describeAmount(this.store.patch, this.o);
    };
    this.hold(bar, (at) => { this.o.amount = Math.max(0.01, Math.round(at * 100) / 100); show(); }, save);
    const part = (key: 'numbers' | 'effects' | 'cables' | 'curves') => {
      const b = button(key === 'numbers' ? 'sliders' : key, () => { this.o[key] = !this.o[key]; save(); this.render(); }, this.o[key] ? 'on' : '');
      b.setAttribute('aria-pressed', String(this.o[key]));
      return b;
    };
    show();
    return h('div', 'group', caption, h('div', 'row',
      button('Mutate', () => this.act.mutate(this.o), 'strong'), bar, h('div', 'choices', part('numbers'), part('effects'), part('cables'), part('curves'))));
  }

  private controls(): HTMLElement[] {
    const used = controlsUsed(this.store.whole);
    const out: HTMLElement[] = [];
    if (used.pots.length) {
      out.push(this.group('pots', ...used.pots.map((i) => {
        const bar = h('div', 'fader');
        const show = () => {
          const v = this.store.patch.pots[i]!;
          bar.style.setProperty('--at', `${v * 100}%`);
          bar.textContent = `p${i + 1}  ${formatNumber(v)}`;
        };
        bar.setAttribute('aria-label', `pot ${i + 1}`);
        // From the live patch, so two hands can turn two pots.
        this.hold(bar, (at) => this.store.preview(setPot(this.store.patch, i, Math.round(at * 1000) / 1000)), () => { if (!this.fingers) this.store.commit(this.store.patch); });
        show();
        this.refresh.push(show);
        return bar;
      })));
    }
    if (used.toggles.length) {
      out.push(this.group('toggles', ...used.toggles.map((i) => h('div', 'choices', h('span', 'tag', `t${i + 1}`),
        ...[-1, 0, 1].map((v) => button(String(v), () => this.store.commit(setToggle(this.store.base, i, v)), this.store.patch.toggles[i] === v ? 'on' : ''))))));
    }
    if (!out.length) out.push(h('div', 'notes', h('div', '', 'Pots and toggles you add'), h('div', '', 'can be played from here.')));
    return out;
  }

  /** Drag anywhere along a bar to set it. */
  private hold(bar: HTMLElement, set: (at: number) => void, done: () => void) {
    bar.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      this.fingers++;
      const move = (m: PointerEvent) => {
        if (m.pointerId !== e.pointerId) return;
        const r = bar.getBoundingClientRect();
        set(Math.min(1, Math.max(0, (m.clientX - r.left) / r.width)));
      };
      const end = (u: PointerEvent) => {
        if (u.pointerId !== e.pointerId) return;
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', end);
        bar.removeEventListener('pointercancel', end);
        this.fingers--;
        done();
      };
      move(e);
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', end);
      bar.addEventListener('pointercancel', end);
    });
  }
}

/** The pots and toggles that appear anywhere in the patch, groups included. */
function controlsUsed(p: Patch) {
  const all = [p.blocks, ...Object.values(p.groups).map((g) => g.blocks)].flatMap((b) => Object.values(b));
  const of = (type: string) => [...new Set(all.filter((b) => b.type === type).map((b) => Number(b.switches.index) - 1))].sort((a, b) => a - b);
  return { pots: of('pot'), toggles: of('toggle') };
}
