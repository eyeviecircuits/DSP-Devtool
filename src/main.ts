import './style.css';
import { BLOCK_DEFS, BLOCK_ORDER, DELAY_BUDGET, formatKB, mainInput, newBlock, snap } from './model/blocks';
import type { BlockType } from './model/blocks';
import { steady } from './model/compile';
import { flatten } from './model/flatten';
import {
  addCopy, bringIn, duplicateBlocks, expose, exposeSlider, groupBlocks, makeSeparate, renameGroup, sameness, swapGroup, takeOut, ungroup,
} from './model/groups';
import type { Saved } from './model/groups';
import { EFFECTS, FAMILIES, MOVERS, nameOf } from './model/effects';
import { mutate } from './model/mutate';
import type { MutateOptions } from './model/mutate';
import {
  addBlock, blockName, blocksOf, cableInto, canAdd, connect, emptyPatch, fromFile, insertInto, moveBlock, parsePatch, portsOfGroup, removeBlock, removeCable,
  serialize, switchGroup, toFile, totalDelayBytes,
} from './model/patch';
import type { Patch } from './model/patch';
import { Player } from './audio/player';
import { describeWav, readWav } from './audio/wav';
import type { Wav } from './audio/wav';
import { Storage } from './storage';
import { Store } from './store';
import { PatchCanvas, stampOf } from './ui/canvas';
import type { Stamp, View } from './ui/canvas';
import { CurveEditor } from './ui/curve-editor';
import { Deck } from './ui/deck';
import { Faces, readout } from './ui/faces';
import { Inspector, button, h } from './ui/inspector';
import { bodyBox, portsOf, slidersOf } from './ui/geometry';
import { drawSymbol, math } from './ui/symbols';

declare const __BUILD__: string;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const store = new Store();
const canvas = new PatchCanvas($<HTMLCanvasElement>('canvas'), store);
const player = new Player(__BUILD__);
const inspector = new Inspector($('panel'), $('keypad'), store, () => canvas.select(null));
const curveEditor = new CurveEditor($('curve'), store, () => canvas.colors);
inspector.onShape = () => curveEditor.toggle(canvas.selection?.kind === 'block' ? canvas.selection.id : 0);
canvas.onSelect = (s) => {
  curveEditor.close();
  inspector.show(s);
  $('deck').hidden = !$('panel').hidden;
};
/** A block's path in the copy being looked at. */
const pathOf = (id: number) => [...store.path, id].join('/');
canvas.scope = (id) => player.scope.get(player.heard.get(pathOf(id)) ?? -1);
canvas.scopeHead = () => player.scopeHead;
player.onScope = () => canvas.redraw();
const faces = new Faces(__BUILD__);
faces.onReady = () => canvas.redraw();
canvas.dress = (p, b) => {
  const g = p.groups[b.group!];
  return { tint: g?.tint, face: b.off ? null : faces.of(p, b, pathOf(b.id)), text: (key, v) => readout(g, key, v) };
};
canvas.clearArea = () => ({
  x0: 0, y0: $($('crumbs').hidden ? 'toolbar' : 'crumbs').getBoundingClientRect().bottom, x1: innerWidth,
  y1: $($('panel').hidden ? 'deck' : 'panel').getBoundingClientRect().top,
});

// --- Messages --------------------------------------------------------------

function message(text: string, action?: [string, () => void]) {
  const box = h('div', 'message', h('span', '', text));
  if (action) box.append(button(...action));
  box.append(button('dismiss', () => box.remove()));
  $('messages').append(box);
}

/** Ask for a name at the top of the screen, where the iPad's keyboard doesn't cover it. */
function ask(title: string, value: string, then: (name: string) => void) {
  const box = $('ask');
  const field = h('input', '');
  field.type = 'text';
  field.value = value;
  field.maxLength = 24;
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.setAttribute('aria-label', title);
  const done = (ok: boolean) => {
    box.hidden = true;
    box.replaceChildren();
    scrollTo(0, 0);
    if (ok && field.value.trim()) then(field.value.trim());
  };
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
  box.replaceChildren(h('div', 'caption', title), h('div', 'row', field, button('OK', () => done(true), 'on'), button('Cancel', () => done(false))));
  box.hidden = false;
  field.focus();
  field.select();
}

// --- Toolbar ---------------------------------------------------------------

const name = $<HTMLInputElement>('name');
name.addEventListener('change', () => {
  store.commit({ ...store.base, name: name.value.trim() || 'patch' });
});
name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
name.addEventListener('blur', () => scrollTo(0, 0)); // iPadOS leaves the page shifted after its keyboard closes

// Safari keeps the field focused when something else is tapped, so finish the edit here.
addEventListener('pointerdown', (e) => {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement && field !== e.target) field.blur();
}, { capture: true });

const step = (which: 'undo' | 'redo') => {
  inspector.discardTyped();
  canvas.reset();
  store[which]();
};
const undo = button('Undo', () => step('undo'));
const redo = button('Redo', () => step('redo'));

async function save() {
  const patch = store.whole;
  const file = new File([serialize(patch)], `${patch.name.replace(/[\\/:*?"<>|]/g, '-')}.json`, { type: 'application/json' });
  // On the iPad the share sheet offers "Save to Files". Laptops just download.
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  const a = h('a', '');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

const picker = $<HTMLInputElement>('picker');
picker.addEventListener('change', async () => {
  const file = picker.files?.[0];
  picker.value = '';
  if (!file) return;
  try {
    const patch = parsePatch(await file.text());
    canvas.reset();
    canvas.select(null);
    store.go([]);
    views.clear();
    store.replace(patch);
    player.reset(); // a different patch: don't let old delay contents leak into it
    canvas.fit();
  } catch (e) { message(`Couldn't open ${file.name}: ${(e as Error).message}`); }
});

$('buttons').append(
  button('New', () => { canvas.reset(); canvas.select(null); store.go([]); views.clear(); store.replace(emptyPatch()); canvas.fit(); }),
  button('Open', () => picker.click()),
  button('Save', () => void save()),
  undo, redo,
  button('Fit', () => canvas.fit()),
);

// --- Sound -------------------------------------------------------------------

const play = button('Play', () => {
  if (player.playing) void player.pause();
  else player.play().catch((e) => message(`Couldn't start audio: ${(e as Error).message}`));
}, 'transport');
const wavPicker = $<HTMLInputElement>('wav-picker');
$('sound').append(play, button('WAV', () => wavPicker.click()), button('Reset audio', () => player.reset()));

let wavText = 'no WAV: In is silent';
function useWav(w: Wav) {
  player.setWav(w.samples);
  wavText = describeWav(w);
  status();
}
wavPicker.addEventListener('change', async () => {
  const file = wavPicker.files?.[0];
  wavPicker.value = '';
  if (!file) return;
  try {
    const w = await readWav(file);
    useWav(w);
    await store.storage?.saveWav(w).catch((e) => message(`The WAV plays now but couldn't be kept for next time: ${String(e)}`));
  } catch (e) { message(`Couldn't open ${file.name}: ${(e as Error).message}`); }
});

/** Put the engine's troubles on the blocks in view. Inside a closed group, on the group. */
function showAlerts() {
  canvas.alerts.clear();
  const at = (id: number, text: string) => {
    const path = (steady.pathOf(id) ?? '').split('/').map(Number);
    if (store.path.every((k, i) => path[i] === k) && path.length > store.path.length) canvas.alerts.set(path[store.path.length]!, text);
  };
  for (const id of player.noMemory) at(id, 'no preview memory: outputs 0');
  if (player.fault) at(player.fault, 'NaN or infinite');
}

/** The names from the outside in, such as "echo > Multiply #4". */
function longName(path: number[]): string {
  let { blocks } = store.whole;
  return path.map((id) => {
    const b = blocks[id];
    if (!b) return `block #${id}`;
    if (b.type === 'group') blocks = store.whole.groups[b.group!]!.blocks;
    return blockName(b);
  }).join(' > ');
}

let shownFault = 0;
player.onChange = () => {
  play.textContent = player.playing ? 'Pause' : 'Play';
  play.classList.toggle('playing', player.playing);
  $('limiter').hidden = !player.peak;
  if (player.peak) $('limiter').textContent = `LIMITING +${(20 * Math.log10(player.peak) + 1).toFixed(1)} dB`;

  const bad = player.fault;
  showAlerts();
  canvas.redraw();
  if (bad === shownFault) return;
  shownFault = bad;
  const path = (steady.pathOf(bad) ?? '').split('/').map(Number);
  $('fault').hidden = !bad;
  $('fault').replaceChildren(
    h('span', '', `MUTED: ${bad ? longName(path) : ''} went to NaN or infinity.`),
    button('Show', () => { store.go(path.slice(0, -1)); canvas.centre(path.at(-1)!); }), button('Reset', () => player.reset()));
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) player.returned(); });

// --- Palette: tap to add, or drag onto the canvas ----------------------------

function paletteButton(label: string, stamp: () => Stamp | null, icon: (() => HTMLCanvasElement) | null, tap = (s: Stamp) => canvas.addAtCentre(s)) {
  let dragged = false;
  const b = button(label, () => {
    const s = dragged ? null : stamp();
    if (s) { canvas.reset(); tap(s); }
  });
  b.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    dragged = false;
    let held: Stamp | null = null;
    let scrolling: number | null = null; // where the row was when a sideways swipe began
    const strip = b.parentElement!;
    b.setPointerCapture(e.pointerId);
    const edge = $('palette').getBoundingClientRect().top;
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      const [dx, dy] = [m.clientX - e.clientX, m.clientY - e.clientY];
      if (!dragged && Math.hypot(dx, dy) > 10) {
        dragged = true;
        // Sideways scrolls the row, upward picks the block up. The browser's own scrolling
        // would claim diagonal drags too.
        if (Math.abs(dx) > 2 * Math.abs(dy) && strip.scrollWidth > strip.clientWidth) scrolling = strip.scrollLeft; else held = stamp();
      }
      if (scrolling !== null) { strip.scrollLeft = scrolling - dx; return; }
      canvas.setGhost(dragged && m.clientY < edge ? held : null, { x: m.clientX, y: m.clientY });
    };
    const end = (u: PointerEvent) => {
      if (u.pointerId !== e.pointerId) return;
      b.removeEventListener('pointermove', move);
      b.removeEventListener('pointerup', end);
      b.removeEventListener('pointercancel', end);
      if (u.type === 'pointerup') canvas.dropGhost(); else canvas.setGhost(null);
    };
    b.addEventListener('pointermove', move);
    b.addEventListener('pointerup', end);
    b.addEventListener('pointercancel', end);
  });
  if (icon) b.prepend(icon());
  return b;
}

/** A palette button's picture: the bare symbol, with no numbers on it. */
function symbolIcon(type: BlockType): HTMLCanvasElement {
  const icon = document.createElement('canvas');
  icon.width = 56 * devicePixelRatio;
  icon.height = 36 * devicePixelRatio;
  const ctx = icon.getContext('2d')!;
  const sample = newBlock(0, type, 0, 0);
  if (type === 'gin') sample.title = 'in';
  const k = bodyBox(sample);
  const small = ['in', 'out', 'gin', 'gout'].includes(type);
  const scale = Math.min(0.72, 50 / (k.x1 - k.x0), 32 / (k.y1 - k.y0));
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.translate(28 - (k.x0 + k.x1) / 2 * scale, small ? 28 : 18);
  ctx.scale(scale, scale);
  ctx.beginPath(); ctx.rect(-100, small ? -40 : k.y0 - 2, 200, small ? 80 : k.y1 - k.y0 + 4); ctx.clip();
  const wired = { ...emptyPatch(), cables: { 1: { id: 1, from: 0, to: 0, input: type === 'delay' ? 'time' : 'b', loopDelay: false } } };
  ctx.fillStyle = canvas.colors.line;
  ctx.textBaseline = 'middle';
  if (type === 'delay') math(ctx, [['z', 'italic'], ['\u2212M', 'sup']], 0, 3, 34);
  else if (type === 'compare') math(ctx, [['a', 'italic'], [' > '], ['b', 'italic']], 11, 0, 30);
  else drawSymbol(ctx, wired, sample, canvas.colors, 1.6);
  return icon;
}

/** An effect, yours or one that comes with the app. Each one placed has contents of its own. */
function effectStamp(saved: Saved): Stamp {
  const g = saved.groups[saved.group]!;
  const ports = portsOfGroup(g);
  return {
    live: { tint: g.tint, text: (key, v) => readout(g, key, v) },
    sample: { ...newBlock(0, 'group', 0, 0), group: saved.group, title: g.name, ports, numbers: Object.fromEntries(ports.map((n) => [n.key, n.start])) },
    add: (p, x, y) => { const q = bringIn(p, saved, true); return addCopy(q.patch, q.group, x, y); },
    swap: (p, old) => swapGroup(p, old, saved),
  };
}

/** Tapping an effect puts it at the end of the line, so sound comes out with no wiring at all. */
function addToLine(s: Stamp) {
  let p = store.base;
  if (!mainInput(s.sample)) { canvas.addAtCentre(s); return; }
  if (!blocksOf(p).length) {
    p = addBlock(p, 'in', 0, 0).patch;
    p = connect(addBlock(p, 'out', 198, 0).patch, 1, 2, 'signal');
  }
  const out = blocksOf(p).find((b) => b.type === 'out' || b.type === 'gout');
  const cable = out && cableInto(p, out.id, 'signal');
  if (!cable) { canvas.addAtCentre(s); return; }
  const from = p.blocks[cable.from]!;
  const x = Math.max(snap(from.x + (from.type === 'group' ? 132 : 44) + 88 + 132), snap(out.x + 110));
  const made = s.add(p, x, from.y);
  p = insertInto(moveBlock(made.patch, out.id, x + 242, from.y), made.id, cable.id);
  store.commit(p);
  canvas.keepInView([made.id, out.id]);
}

/** A block of your own, starting as a bare wire, opened ready to fill. */
function newEffect() {
  ask('Name your block', '', (title) => {
    let q = addBlock(addBlock(emptyPatch(), 'gin', 0, 0).patch, 'gout', 440, 0).patch;
    q = connect(q, 1, 2, 'signal');
    const mine: Saved = { group: 1, groups: { 1: { id: 1, name: title, blocks: q.blocks, cables: q.cables } } };
    addToLine(effectStamp(mine));
    const made = blocksOf(store.base).filter((b) => b.type === 'group').at(-1)!;
    store.go([...store.path, made.id]);
  });
}

let library: Saved[] = [];
type Page = 'effects' | 'parts';
const page: Record<'top' | 'inside', Page> = { top: 'effects', inside: 'parts' };
let paletteButtons: (readonly [BlockType, HTMLButtonElement])[] = [];
function drawPalette() {
  const where = store.path.length ? 'inside' : 'top';
  const tabs = h('div', 'tabs', ...(['effects', 'parts'] as const).map((k) => {
    const b = button(k, () => { page[where] = k; drawPalette(); }, page[where] === k ? 'on' : '');
    b.setAttribute('aria-pressed', String(page[where] === k));
    return b;
  }));
  const strip = h('div', 'strip');
  paletteButtons = [];
  if (page[where] === 'parts') {
    const types: BlockType[] = store.path.length ? ['gin', 'gout', ...BLOCK_ORDER.filter((t) => t !== 'out')] : BLOCK_ORDER;
    paletteButtons = types.map((type) => [type, paletteButton(BLOCK_DEFS[type].title, () => stampOf(type), () => symbolIcon(type))] as const);
    strip.append(...paletteButtons.map(([, b]) => b));
  } else {
    const make = (s: Saved, cls: string) => {
      const b = paletteButton(nameOf(s), () => effectStamp(s), null, addToLine);
      b.className = `effect ${cls}`;
      const { tint } = s.groups[s.group]!;
      if (tint !== undefined) b.style.setProperty('--hue', String(tint));
      return b;
    };
    strip.append(...FAMILIES.flatMap((f) => [...f.map((s) => make(s, '')), h('span', 'gap')]), ...MOVERS.map((s) => make(s, 'mover')),
      ...(library.length ? [h('span', 'gap')] : []), ...library.map((s) => make(s, 'own')), button('+ new', newEffect, 'effect new'));
  }
  const scroll = $('palette').querySelector('.strip')?.scrollLeft ?? 0;
  $('palette').replaceChildren(tabs, strip);
  strip.scrollLeft = scroll;
  syncControls();
}
canvas.onColors = () => { drawPalette(); curveEditor.draw(); };

// --- Groups --------------------------------------------------------------------

const views = new Map<string, View>();
let lastPath = '';
store.onPath = () => {
  views.set(lastPath, canvas.view);
  lastPath = store.path.join('/');
  canvas.reset();
  canvas.select(null);
  const crumbs = $('crumbs');
  crumbs.hidden = !store.path.length;
  let { blocks } = store.whole;
  const steps = store.path.map((id, i) => {
    const b = blocks[id]!;
    blocks = store.whole.groups[b.group!]!.blocks;
    return button(b.title!, () => store.go(store.path.slice(0, i + 1)), i === store.path.length - 1 ? 'here' : '');
  });
  crumbs.replaceChildren(button('\u2190 Back', () => store.go(store.path.slice(0, -1)), 'back'), button(store.whole.name, () => store.go([])), ...steps);
  drawPalette();
  showAlerts();
  // Wait for the bars to settle before measuring what is free.
  requestAnimationFrame(() => { const view = views.get(lastPath); if (view) canvas.setView(view); else canvas.fit(); });
};
canvas.onOpen = (id) => store.go([...store.path, id]);

const saveLibrary = () => { store.storage?.saveExtra('library', library).catch((e) => message(`The library couldn't be saved: ${String(e)}`)); drawPalette(); };
function saveGroup(p: Patch, group: number) {
  const own = takeOut(p, group);
  const { name: title } = own.groups[own.group]!;
  // A group saved again under the same name replaces the old one.
  library = [...library.filter((s) => s.groups[s.group]!.name !== title), own];
  saveLibrary();
}
const inLibrary = (p: Patch, group: number) => { const now = sameness(takeOut(p, group)); return [...EFFECTS, ...MOVERS, ...library].some((s) => sameness(s) === now); };

function change(o: MutateOptions, only?: number[]) {
  const { patch, changed } = mutate(store.base, o, only && new Set(only));
  store.commit(patch);
  canvas.light(changed);
}

inspector.actions = (id) => {
  const p = store.base;
  const b = p.blocks[id];
  const copies = b?.type === 'group' ? [store.whole.blocks, ...Object.values(store.whole.groups).map((g) => g.blocks)]
    .flatMap((k) => Object.values(k)).filter((k) => k.group === b.group).length : 0;
  return {
    expose: store.path.length && b?.type !== 'gout' ? (block, input, slider) => { store.commit((slider ? exposeSlider : expose)(store.base, block, input)); canvas.select({ kind: 'block', id: block }); } : null,
    surprise: (block) => change({ amount: 0.6, numbers: true, cables: false, curves: false }, [block]),
    power: (block) => store.commit(switchGroup(store.base, block)),
    group: (ids) => ask('Name this group', '', (title) => {
      try {
        const made = groupBlocks(store.base, ids, title);
        for (const k of ids) steady.move(pathOf(k), pathOf(made.id) + `/${k}`); // delays keep what they hold
        store.commit(made.patch);
        saveGroup(store.whole, made.group);
        canvas.select({ kind: 'block', id: made.id });
      } catch (e) { message((e as Error).message); }
    }),
    duplicate: (ids) => {
      const made = duplicateBlocks(store.base, ids);
      store.commit(made.patch);
      canvas.select(made.ids.length === 1 ? { kind: 'block', id: made.ids[0]! } : { kind: 'blocks', ids: made.ids });
    },
    mutate: (ids) => change(deck.options, ids),
    remove: (ids) => store.commit(ids.reduce(removeBlock, store.base)),
    open: (block) => store.go([...store.path, block]),
    ungroup: (block) => {
      const made = ungroup(store.base, block);
      for (const [from, to] of made.became) steady.move(`${pathOf(block)}/${from}`, pathOf(to));
      store.commit(made.patch);
      canvas.select({ kind: 'blocks', ids: [...made.became.values()] });
    },
    rename: (block) => {
      const k = store.base.blocks[block]!;
      ask(k.type === 'group' ? 'Name this group' : 'Name this input', k.title!, (title) => {
        if (k.type === 'group') { store.commit(renameGroup(store.base, k.group!, title)); return; }
        store.commit({ ...store.base, blocks: { ...store.base.blocks, [block]: { ...k, title } } });
      });
    },
    separate: copies > 1 ? (block) => store.commit(makeSeparate(store.base, block)) : null,
    save: b?.type === 'group' && !inLibrary(store.whole, b.group!) ? (block) => { saveGroup(store.whole, store.base.blocks[block]!.group!); store.cancel(); inspector.show({ kind: 'block', id: block }); } : null,
  };
};

// --- Snapshots --------------------------------------------------------------------

let snapshots: unknown[] = [];
const saveSnapshots = () => { store.storage?.saveExtra('snapshots', snapshots).catch((e) => message(`Snapshots couldn't be saved: ${String(e)}`)); deck.render(); };
const current = () => { const now = JSON.stringify(toFile(store.whole)); return snapshots.findIndex((s) => JSON.stringify(s) === now); };

const deck = new Deck($('deck'), store, {
  snapshots: () => ({ count: snapshots.length, current: current() }),
  keep: () => { if (current() < 0) { snapshots = [...snapshots, toFile(store.whole)]; saveSnapshots(); } },
  recall: (i) => {
    canvas.reset();
    store.replace(fromFile(structuredClone(snapshots[i])));
  },
  forget: (i) => { snapshots = snapshots.filter((_, k) => k !== i); saveSnapshots(); },
  mutate: (o) => change(o),
});

// --- Keyboard, for the laptop ------------------------------------------------

addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'z') step(e.shiftKey ? 'redo' : 'undo');
  else if (mod && k === 'y') step('redo');
  else if (k === 'escape') canvas.select(null);
  else if ((k === 'delete' || k === 'backspace') && canvas.selection) {
    const s = canvas.selection;
    store.commit(s.kind === 'blocks' ? s.ids.reduce(removeBlock, store.base) : (s.kind === 'block' ? removeBlock : removeCable)(store.base, s.id));
  } else return;
  e.preventDefault();
});

// --- Keeping the page in step with the patch -----------------------------------

let autosave = 'autosave starting';
let offline = 'offline: not ready';
function status() {
  $('state').textContent = `${wavText} | ${autosave} | ${offline} | build ${__BUILD__}`;
}
function sync() {
  const used = totalDelayBytes(flatten(store.whole).patch);
  const over = used > DELAY_BUDGET;
  $('memory').textContent = `delay memory ${formatKB(used)} of 512 KB, shared${over ? '. OVER: will not fit on the pedal' : ''}`;
  $('memory').classList.toggle('loud', over);
}
store.subscribe((e) => {
  // Mid-gesture, once per frame is as often as anyone can hear or see.
  if (e === 'preview') {
    waiting ||= requestAnimationFrame(() => { waiting = 0; send(); });
    return;
  }
  sync();
  send();
  syncControls();
});
let waiting = 0;
function send() {
  try { player.setPatch(store.whole); } catch (err) { message((err as Error).message); }
}
function syncControls() {
  undo.disabled = !store.canUndo;
  redo.disabled = !store.canRedo;
  if (document.activeElement !== name) name.value = store.patch.name;
  for (const [type, b] of paletteButtons) b.disabled = !canAdd(store.patch, type);
  const empty = !Object.keys(store.patch.blocks).length;
  $('hint').hidden = !empty;
}

let viewTimer = 0;
const saveView = () => { try { localStorage.setItem('view', JSON.stringify(canvas.view)); } catch { /* only the view */ } };
canvas.onViewChange = () => { clearTimeout(viewTimer); viewTimer = window.setTimeout(saveView, 300); };
addEventListener('pagehide', saveView);

// --- Start ---------------------------------------------------------------------

/** Two open tabs would overwrite each other's history, so only one of them saves. */
async function claimAutosave(): Promise<boolean> {
  if (!navigator.locks) return true;
  return new Promise((ok) => {
    navigator.locks.request('autosave', { signal: AbortSignal.timeout(1500) }, () => {
      ok(true);
      return new Promise(() => {}); // held until this page closes
    }).catch(() => ok(false));
  });
}

async function start() {
  store.onStorageError = (e) => {
    if (autosave !== 'AUTOSAVE FAILED') message(`Autosave failed: ${String(e)}. Use Save to keep your work.`);
    autosave = 'AUTOSAVE FAILED';
    status();
  };
  try {
    const mine = await claimAutosave();
    const storage = await Storage.open();
    try {
      const saved = await storage.load();
      if (saved) store.restore(saved);
    } catch (e) { message(`The autosaved patch couldn't be read: ${(e as Error).message} A copy was kept.`); }
    const wav = await storage.loadWav().catch(() => null);
    if (wav) useWav(wav);
    const kept = await storage.loadExtra('snapshots').catch(() => null);
    if (Array.isArray(kept)) snapshots = kept.filter((k) => { try { fromFile(k); return true; } catch { return false; } });
    const own = await storage.loadExtra('library').catch(() => null);
    if (Array.isArray(own)) library = own as Saved[];
    if (mine) {
      store.storage = storage;
      autosave = 'autosave on';
      void navigator.storage?.persist?.();
    } else {
      autosave = 'AUTOSAVE OFF';
      message('This app is open in another tab, so changes here are not autosaved.');
    }
  } catch (e) { store.onStorageError(e); }

  let view: View | null = null;
  try { view = JSON.parse(localStorage.getItem('view') ?? 'null') as View | null; } catch { /* use fit */ }
  if (view && [view.x, view.y, view.z].every(Number.isFinite) && view.z > 0) canvas.setView(view); else canvas.fit();
  player.setPatch(store.whole);
  sync();
  drawPalette();
  deck.render();
  status();
  document.body.dataset.ready = 'yes';
}

function offlineSupport() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const sw = navigator.serviceWorker;
  const hadOne = !!sw.controller;
  sw.addEventListener('controllerchange', () => {
    if (hadOne) message('A new version is ready.', ['reload', () => location.reload()]);
  });
  sw.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch((e) => message(`Offline use isn't available: ${String(e)}`));
  void sw.ready.then(() => { offline = 'offline ready'; status(); });
}

// Read by the browser tests.
Object.assign(window, { patcher: {
  sliders: (id: number) => slidersOf(store.patch.blocks[id]!),
  store, canvas, player,
  /** Screen position of an input by index, or of the output. */
  port: (id: number, input: number | null) => canvas.toScreen(
    (input === null ? portsOf(store.patch.blocks[id]!).at(-1)! : portsOf(store.patch.blocks[id]!)[input]!).tail),
} });

await start();
offlineSupport();
