import './style.css';
import { BLOCK_DEFS, BLOCK_ORDER, DELAY_BUDGET, formatKB, newBlock } from './model/blocks';
import { blockName, canAdd, emptyPatch, parsePatch, removeBlock, removeCable, serialize, totalDelayBytes } from './model/patch';
import { Player } from './audio/player';
import { describeWav, readWav } from './audio/wav';
import type { Wav } from './audio/wav';
import { Storage } from './storage';
import { Store } from './store';
import { PatchCanvas } from './ui/canvas';
import type { View } from './ui/canvas';
import { CurveEditor } from './ui/curve-editor';
import { Inspector, button, h } from './ui/inspector';
import { bodyBox, portsOf } from './ui/geometry';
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
};
canvas.scope = (id) => player.scope.get(id);
canvas.scopeHead = () => player.scopeHead;
player.onScope = () => canvas.redraw();
canvas.clearArea = () => ({
  x0: 0, y0: $('toolbar').getBoundingClientRect().bottom, x1: innerWidth,
  y1: ($('panel').hidden ? $('palette') : $('panel')).getBoundingClientRect().top,
});

// --- Messages --------------------------------------------------------------

function message(text: string, action?: [string, () => void]) {
  const box = h('div', 'message', h('span', '', text));
  if (action) box.append(button(...action));
  box.append(button('dismiss', () => box.remove()));
  $('messages').append(box);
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
  const patch = store.base;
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
    store.commit(patch);
    player.reset(); // a different patch: don't let old delay contents leak into it
    canvas.fit();
  } catch (e) { message(`Couldn't open ${file.name}: ${(e as Error).message}`); }
});

$('buttons').append(
  button('New', () => { canvas.reset(); canvas.select(null); store.commit(emptyPatch()); }),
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

let shownFault = 0;
player.onChange = () => {
  play.textContent = player.playing ? 'Pause' : 'Play';
  play.classList.toggle('playing', player.playing);
  $('limiter').hidden = !player.peak;
  if (player.peak) $('limiter').textContent = `LIMITING +${(20 * Math.log10(player.peak) + 1).toFixed(1)} dB`;

  const bad = player.fault;
  canvas.alerts = new Map(player.noMemory.map((id) => [id, 'no preview memory: outputs 0']));
  if (bad) canvas.alerts.set(bad, 'NaN or infinite');
  canvas.redraw();
  if (bad === shownFault) return;
  shownFault = bad;
  const b = store.patch.blocks[bad];
  $('fault').hidden = !bad;
  $('fault').replaceChildren(
    h('span', '', `MUTED: ${b ? blockName(b) : `block #${bad}`} went to NaN or infinity.`),
    button('Show', () => canvas.centre(bad)), button('Reset', () => player.reset()));
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) player.returned(); });

// --- Palette: tap to add, or drag onto the canvas ----------------------------

const paletteButtons = BLOCK_ORDER.map((type) => {
  let dragged = false;
  const b = button(BLOCK_DEFS[type].title, () => { if (!dragged) { canvas.reset(); canvas.addAtCentre(type); } });
  b.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    dragged = false;
    b.setPointerCapture(e.pointerId);
    const edge = $('palette').getBoundingClientRect().top;
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 10) dragged = true;
      canvas.setGhost(dragged && m.clientY < edge ? type : null, { x: m.clientX, y: m.clientY });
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
  $('palette').append(b);
  return [type, b] as const;
});

/** Each palette button shows its block's symbol. */
function drawPalette() {
  for (const [type, b] of paletteButtons) {
    b.querySelector('canvas')?.remove();
    const icon = document.createElement('canvas');
    icon.width = 56 * devicePixelRatio;
    icon.height = 36 * devicePixelRatio;
    const ctx = icon.getContext('2d')!;
    const sample = newBlock(0, type, 0, 0);
    const k = bodyBox(sample);
    const small = type === 'in' || type === 'out';
    const scale = Math.min(0.72, 50 / (k.x1 - k.x0), 32 / (k.y1 - k.y0));
    ctx.scale(devicePixelRatio, devicePixelRatio);
    ctx.translate(28 - (k.x0 + k.x1) / 2 * scale, small ? 28 : 18);
    ctx.scale(scale, scale);
    // The icon is the bare symbol: no numbers, and nothing above it.
    ctx.beginPath(); ctx.rect(-100, small ? -40 : k.y0 - 2, 200, small ? 80 : k.y1 - k.y0 + 4); ctx.clip();
    const wired = { ...emptyPatch(), cables: { 1: { id: 1, from: 0, to: 0, input: type === 'delay' ? 'time' : 'b', loopDelay: false } } };
    ctx.fillStyle = canvas.colors.line;
    ctx.textBaseline = 'middle';
    if (type === 'delay') math(ctx, [['z', 'italic'], ['\u2212M', 'sup']], 0, 3, 34);
    else if (type === 'compare') math(ctx, [['a', 'italic'], [' > '], ['b', 'italic']], 11, 0, 30);
    else drawSymbol(ctx, wired, sample, canvas.colors, 1.6);
    b.prepend(icon);
  }
}
canvas.onColors = () => { drawPalette(); curveEditor.draw(); };
drawPalette();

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
    store.commit((s.kind === 'block' ? removeBlock : removeCable)(store.base, s.id));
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
  const used = totalDelayBytes(store.patch);
  const over = used > DELAY_BUDGET;
  $('memory').textContent = `delay memory ${formatKB(used)} of 512 KB, shared${over ? '. OVER: will not fit on the pedal' : ''}`;
  $('memory').classList.toggle('loud', over);
}
store.subscribe((e) => {
  sync();
  try { player.setPatch(store.patch); } catch (err) { message((err as Error).message); }
  if (e === 'commit') syncControls();
});
function syncControls() {
  undo.disabled = !store.canUndo;
  redo.disabled = !store.canRedo;
  if (document.activeElement !== name) name.value = store.patch.name;
  for (const [type, b] of paletteButtons) b.disabled = !canAdd(store.patch, type);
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
  player.setPatch(store.patch);
  sync();
  syncControls();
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
  store, canvas, player,
  /** Screen position of an input by index, or of the output. */
  port: (id: number, input: number | null) => canvas.toScreen(
    (input === null ? portsOf(store.patch.blocks[id]!).at(-1)! : portsOf(store.patch.blocks[id]!)[input]!).tail),
} });

await start();
offlineSupport();
