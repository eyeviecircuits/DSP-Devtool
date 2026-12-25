// The effects that come with the app. Each is an ordinary group: a starting point to play, open
// and change. Sliders run from 0 to 1, so a pot, an lfo or a follow can turn any of them.
//
// Levels are set by measurement, not by ear: tests/unit/effects.test.ts renders every one.
import type { Saved } from './groups';
import { effect } from './workshop';
import type { Node, Workshop } from './workshop';

/** The last slider of most effects. 0.7 is the level the effect was matched at. */
const level = (w: Workshop, x: Node, match: number) => w.mul(x, w.knob(w.slider('level', 0.7), `${match}*(x/0.7)^2`));

// --- Grit ---------------------------------------------------------------------

/** Two gain stages: a soft one that leans to one side, like a valve, into a harder one. */
const drive = effect('drive', 'shape', 14, (w) => {
  const x = w.input();
  const gain = w.slider('gain', 0.5);
  const bite = w.knob(w.slider('bite', 0.4), 'x');
  const warmth = w.knob(w.slider('warmth', 0.45), '1.4*x');
  const tone = w.knob(w.slider('tone', 0.55), '900*14^x', 'Hz');
  // More gain needs less bass going in, or it turns to mud.
  const tight = w.high(x, w.knob(gain, '40+280*x', ''));
  const one = w.shape(w.mul(tight, w.knob(gain, '3*70^x', 'x')), '(tanh(x+0.35)-tanh(0.35))/1.1', { from: -16, to: 16, size: 8192, quality: '4x', outside: 'hold' });
  const clean = w.high(one, 25);
  const two = w.shape(w.mul(w.low(clean, 6500), 2.6), 'x/(1+abs(x)^3)^(1/3)', { from: -6, to: 6, size: 4096, quality: '4x', outside: 'hold' });
  const both = w.fade(clean, w.mul(two, 0.85), bite);
  const body = w.add(both, w.mul(w.low(both, 190), warmth));
  const out = w.low(w.low(w.high(body, 25), tone), tone);
  // Keeps the loudness steady as the gain goes up.
  w.output(level(w, w.mul(out, w.knob(gain, '0.105+0.475*exp(-4.2*x)')), 1));
});

/** Flat out: a hard, lopsided clip with an octave above, a gate, and a scooped tone control. */
const fuzz = effect('fuzz', 'shape', 4, (w) => {
  const x = w.input();
  const sustain = w.knob(w.slider('sustain', 0.6), '15*80^x', 'x');
  const octave = w.knob(w.slider('octave', 0.15), 'x');
  const gate = w.map(w.slider('gate', 0.25), '0.0002*800^x');
  const tone = w.knob(w.slider('tone', 0.45), 'x');
  const thin = w.high(x, 70);
  const flat = w.shape(w.add(w.mul(thin, sustain), 0.25), 'max(-0.75,min(1,1.1*x))+0.04*tanh(x)', { from: -20, to: 20, size: 16384, quality: '4x', outside: 'hold' });
  const wave = w.high(flat, 30);
  const up = w.high(w.shape(w.low(wave, 3000), '1.5*abs(x)', { quality: '4x' }), 120);
  const both = w.fade(wave, up, octave);
  // Below the crossover on one side, above it on the other: the middle drops out between them.
  const scooped = w.fade(w.mul(w.low(both, 420), 1.5), w.mul(w.high(both, 1100), 1.1), tone);
  const open = w.slow(w.above(w.follow(thin, 1, 120), gate), 6);
  w.output(level(w, w.mul(w.low(scooped, 7000), open), 0.2));
});

/** The wave is folded back on itself, over and over. */
const fold = effect('fold', 'shape', 28, (w) => {
  const x = w.input();
  const amount = w.slider('fold', 0.45);
  const skew = w.knob(w.slider('skew', 0.2), '1.4*x');
  const tone = w.knob(w.slider('tone', 0.6), '700*17^x', 'Hz');
  const k = w.slow(w.slider('mix', 0.85), 25);
  const bent = w.shape(w.add(w.mul(w.high(x, 60), w.knob(amount, '2.5*28^x', 'x')), skew), 'sin(x)', { from: -31.4159265, to: 31.4159265, size: 16384, quality: '4x', outside: 'wrap' });
  const wet = w.mul(w.low(w.low(w.high(bent, 25), tone), 11000), w.knob(amount, '0.3*exp(-1.3*x)+0.03'));
  w.output(level(w, w.mix(x, wet, k), 1));
});

// --- Dynamics and tone ----------------------------------------------------------

/** Evens out loud and quiet. Blend some of the untouched sound back in to keep the pick. */
const squeeze = effect('squeeze', 'motion', 44, (w) => {
  const x = w.input();
  const amount = w.slider('squeeze', 0.5);
  const attack = w.map(w.slider('attack', 0.35), '0.3*200^x', 'ms');
  const release = w.map(w.slider('release', 0.45), '30*30^x', 'ms');
  const k = w.slow(w.slider('blend', 0.85), 25);
  const drive = w.knob(amount, '2*40^x');
  const env = w.follow(w.high(x, 90), attack, release);
  const down = w.shape(w.mul(env, drive), 'max(1,x)^(-0.82)', { from: 0, to: 64, size: 16384, outside: 'hold' });
  const wet = w.mul(w.mul(x, down), w.knob(amount, '1.1*7^x'));
  // A soft ceiling, so a hard pick against a slow attack doesn't jump out.
  w.output(level(w, w.fade(x, w.shape(wet, '0.9*tanh(x/0.9)', { from: -4, to: 4, size: 4096, quality: '2x', outside: 'hold' }), k), 1));
});

const eq = effect('eq', 'response', 50, (w) => {
  const x = w.input();
  const band = (name: string) => w.knob(w.slider(name, 0.5), '10^((x-0.5)*36/20)', 'dB');
  const [lows, middle, highs] = [band('low'), band('mid'), band('high')];
  const bottom = w.low(w.low(x, 260), 260);
  const top = w.high(w.high(x, 2300), 2300);
  const between = w.sub(w.sub(x, bottom), top);
  w.output(level(w, w.sum(w.mul(bottom, lows), w.mul(between, middle), w.mul(top, highs)), 1));
});

/** Takes the pick away: each note fades in. */
const swell = effect('swell', 'motion', 56, (w) => {
  const x = w.input();
  const sense = w.map(w.slider('sense', 0.5), '0.12*0.01^x');
  const rise = w.map(w.slider('rise', 0.3), '40*50^x', 'ms');
  const pick = w.slow(w.slider('pick', 0), 25);
  // A new pick is louder than the sound was a moment ago. That shuts the door, and it opens again slowly.
  const env = w.follow(x, 1, 60);
  const picked = w.above(env, w.add(w.mul(w.slow(env, 45), 1.35), 0.004));
  const door = w.above(env, sense);
  const want = w.mul(door, w.shape(picked, '1-x', { from: 0, size: 2 }));
  const gate = w.slow(want, 0);
  w.plug(w.fade(w.fade(40, rise, w.above(want, gate)), 3, picked), { ...gate, input: 'amount' });
  // The sound waits 5 ms, so the door is already shut when the pick arrives.
  const late = w.delay(x, 240, 240);
  const swelled = w.mul(late, w.shape(gate, 'x^1.6', { from: 0, size: 512, outside: 'hold' }));
  w.output(level(w, w.fade(w.mul(swelled, 3), late, pick), 1));
});

/** Low, band or high pass and everything between, with an edge that sings and follows your playing. */
const filter = effect('filter', 'response', 38, (w) => {
  const x = w.input();
  const cutoff = w.slow(w.slider('cutoff', 0.55), 30);
  const ring = w.knob(w.slider('ring', 0.45), '1.45-1.38*sqrt(x)');
  const morph = w.slow(w.slider('shape', 0), 25);
  const reach = w.knob(w.slider('follow', 0.25), '6*x^2');
  const moved = w.add(cutoff, w.mul(w.follow(x, 6, 160), reach));
  const edge = w.map(moved, '2*sin(pi*70*100^x/48000)', '');
  const f = w.svf(w.shape(x, 'tanh(1.5*x)/1.5', { from: -4, to: 4, size: 2048, quality: '2x', outside: 'hold' }), edge, ring);
  const part = (text: string) => w.shape(morph, text, { from: 0, size: 513, outside: 'hold' });
  const out = w.sum(w.mul(f.low, part('max(0,1-2*x)')), w.mul(f.band, part('1-abs(2*x-1)')), w.mul(f.high, part('max(0,2*x-1)')));
  w.output(level(w, w.shape(out, 'tanh(x)', { from: -4, to: 4, size: 2048, outside: 'hold' }), 1.05));
});

/** Two resonances moving together, the way a mouth does, opened by how hard you play. */
const wah = effect('wah', 'response', 32, (w) => {
  const x = w.input();
  const sense = w.knob(w.slider('sense', 0.5), '30*x^2');
  const start = w.slow(w.slider('from', 0.15), 25);
  const throat = w.knob(w.slider('throat', 0.55), '0.9-0.8*x');
  const speed = w.map(w.slider('speed', 0.4), '20*25^x', 'ms');
  const k = w.slow(w.slider('mix', 0.9), 25);
  const mouth = w.shape(w.add(start, w.mul(w.follow(x, 9, speed), sense)), 'tanh(x)', { from: 0, to: 3, outside: 'hold' });
  const one = w.svf(x, w.map(mouth, '2*sin(pi*280*5^x/48000)'), throat);
  const two = w.svf(x, w.map(mouth, '2*sin(pi*850*3.4^x/48000)'), throat);
  const wet = w.shape(w.add(w.mul(one.band, 1.3), w.mul(two.band, 0.75)), 'tanh(x)', { from: -4, to: 4, size: 2048, outside: 'hold' });
  w.output(w.mix(x, w.mul(wet, 0.95), k));
});

// --- Movement ---------------------------------------------------------------------

/** Six all-pass stages swept together, fed back through a soft clip. */
const phaser = effect('phaser', 'response', 262, (w) => {
  const x = w.input();
  const turn = w.ramp(w.map(w.slider('speed', 0.35), '0.04*150^x', 'Hz'));
  const depth = w.knob(w.slider('depth', 0.65), '0.5*x');
  const centre = w.slow(w.slider('centre', 0.45), 30);
  const swirl = w.knob(w.slider('swirl', 0.5), '0.88*x');
  const k = w.slow(w.slider('mix', 0.5), 25);
  const a = w.map(w.add(centre, w.mul(w.sine(turn), depth)), '(tan(pi*120*30^x/48000)-1)/(tan(pi*120*30^x/48000)+1)');
  const into = w.add(x, 0);
  let y: Node = into;
  for (let i = 0; i < 6; i++) y = w.allpass(y, a);
  w.plug(w.mul(w.shape(w.high(y, 45), 'tanh(x)', { from: -3, to: 3, outside: 'hold' }), swirl), { ...into, input: 'b' });
  w.output(w.mul(w.mix(x, y, k), 1.0));
});

/** A very short delay swept against the dry sound. The regen slider goes both ways from its middle. */
const flanger = effect('flanger', 'response', 274, (w) => {
  const x = w.input();
  const turn = w.ramp(w.map(w.slider('speed', 0.25), '0.03*150^x', 'Hz'));
  const depth = w.knob(w.slider('depth', 0.7), '0.48*x');
  const centre = w.slow(w.slider('centre', 0.45), 40);
  const regen = w.knob(w.slider('regen', 0.75), '1.84*(x-0.5)');
  const k = w.slow(w.slider('mix', 0.5), 25);
  const time = w.map(w.add(centre, w.mul(w.sine(turn), depth)), '0.12*90^x', 'ms');
  const into = w.add(x, 0);
  const line = w.delay(into, time, 640, 'ms', 'cubic');
  w.plug(w.mul(w.shape(w.high(line, 90), 'tanh(x)', { from: -3, to: 3, outside: 'hold' }), regen), { ...into, input: 'b' });
  w.output(w.mul(w.mix(x, line, k), 0.95));
});

/** Three voices, a third of a turn apart, each with a slower drift of its own. */
const chorus = effect('chorus', 'motion', 286, (w) => {
  const x = w.input();
  const speed = w.map(w.slider('speed', 0.35), '0.08*60^x', 'Hz');
  const depth = w.knob(w.slider('depth', 0.45), '3.2*x', 'ms');
  const tone = w.knob(w.slider('tone', 0.65), '1500*8^x', 'Hz');
  const k = w.slow(w.slider('mix', 0.5), 25);
  const [turn, drift] = [w.ramp(speed), w.ramp(w.mul(speed, 0.37))];
  const line = w.high(x, 110); // the low notes stay still
  const voices = [0, 1 / 3, 2 / 3].map((t, i) => {
    const sway = w.add(w.mul(w.sine(turn, Number(t.toFixed(4))), 0.7), w.mul(w.sine(drift, Number((t * 0.8 + 0.1).toFixed(4))), 0.3));
    return w.delay(line, w.add(w.mul(sway, depth), 7 + i * 3.7), 960, 'ms', 'cubic');
  });
  w.output(w.mix(x, w.mul(w.low(w.sum(...voices), tone), 0.62), k));
});

/** From a gentle sine to a hard chop. Harmonic moves the lows and highs in opposite directions. */
const tremolo = effect('tremolo', 'motion', 250, (w) => {
  const x = w.input();
  const turn = w.ramp(w.map(w.slider('speed', 0.5), '0.5*40^x', 'Hz'));
  const depth = w.knob(w.slider('depth', 0.7), 'x');
  const hard = w.knob(w.slider('chop', 0.2), '0.6*20^x');
  const harmonic = w.slow(w.slider('harmonic', 0), 25);
  const wave = w.slow(w.mul(w.shape(w.mul(w.sine(turn), hard), 'tanh(x)', { from: -12, to: 12, size: 4096 }), w.shape(hard, '1/tanh(x)', { from: 0.6, to: 12, size: 4096, outside: 'hold' })), 1.2);
  const dip = (v: Node) => w.shape(w.mul(w.add(v, -1), w.mul(depth, 0.5)), '1+x', { from: -1, to: 0, size: 2 });
  const lows = w.low(x, 750);
  const split = w.add(w.mul(lows, dip(wave)), w.mul(w.sub(x, lows), dip(w.neg(wave))));
  w.output(level(w, w.fade(w.mul(x, dip(wave)), split, harmonic), 1.35));
});

// --- Worn out --------------------------------------------------------------------

/** A tired tape machine: slow drift, fast flutter, softened peaks, dull highs, hiss and dropouts. */
const tape = effect('tape', 'motion', 330, (w) => {
  const x = w.input();
  const wow = w.knob(w.slider('wow', 0.4), '2.6*x^1.5', 'ms');
  const flutter = w.knob(w.slider('flutter', 0.35), '0.16*x^1.5', 'ms');
  const age = w.slider('age', 0.45);
  const hiss = w.knob(w.slider('hiss', 0.2), '0.03*x^2');
  const drift = w.add(w.mul(w.sine(w.ramp(0.55)), 0.6), w.mul(w.wander(11, 1.3, 260), 0.8));
  const shake = w.add(w.mul(w.sine(w.ramp(6.3)), 0.7), w.mul(w.sine(w.ramp(10.9)), 0.4));
  const time = w.sum(w.mul(drift, wow), w.mul(shake, flutter), 6);
  const pushed = w.mul(w.delay(x, time, 720, 'ms', 'cubic'), w.knob(age, '1.4*4^x'));
  const soft = w.mul(w.high(w.shape(w.add(pushed, 0.08), 'tanh(x)', { from: -8, to: 8, size: 4096, quality: '4x', outside: 'hold' }), 18), w.knob(age, '0.75*3.1^(-x)+0.02'));
  const edge = w.knob(age, '15000*0.14^x', 'Hz');
  const dull = w.low(w.low(w.high(soft, w.knob(age, '20+130*x')), edge), edge);
  // Now and then the tape lifts off the head.
  const lift = w.shape(w.wander(29, 2.3, 70), '1-max(0,x-0.45)*1.6', { from: -1, to: 1 });
  const worn = w.mul(dull, w.fade(1, lift, w.slow(age, 25)));
  w.output(level(w, w.add(worn, w.mul(w.low(w.high(w.noise(5), 900), 7000), hiss)), 1));
});

/** Too few samples and too few steps, with a clock you can make unsteady. */
const crush = effect('crush', 'shape', 342, (w) => {
  const x = w.input();
  const rate = w.knob(w.slider('rate', 0.55), '250*90^x', 'Hz');
  const steps = w.knob(w.slider('grit', 0.45), '90*0.022^x+1');
  const loose = w.knob(w.slider('jitter', 0.1), '0.9*x');
  const tone = w.knob(w.slider('tone', 0.7), '700*20^x', 'Hz');
  const k = w.slow(w.slider('mix', 1), 25);
  const clock = w.above(w.ramp(w.mul(rate, w.add(w.mul(w.wander(3, 900, 0), loose), 1))), 0.5);
  const held = w.hold(w.mul(x, 2), clock);
  const rough = w.mul(w.shape(w.mul(held, steps), 'round(x)', { from: -128, to: 128, size: 32768, outside: 'hold' }), w.shape(steps, '1/x', { from: 1, to: 92, size: 8192, outside: 'hold' }));
  w.output(w.mix(x, w.mul(w.low(w.low(rough, tone), tone), 0.52), k));
});

/** Multiplied by a tone that can grow edges and be pushed by your playing. */
const ring = effect('ring', 'motion', 318, (w) => {
  const x = w.input();
  const pitch = w.knob(w.slider('pitch', 0.45), '15*220^x', 'Hz');
  const edge = w.knob(w.slider('edge', 0.15), '1+9*x^2');
  const push = w.knob(w.slider('push', 0.1), '14*x^2');
  const k = w.slow(w.slider('mix', 0.7), 25);
  const hz = w.mul(pitch, w.add(w.mul(w.follow(x, 4, 180), push), 1));
  const tone = w.shape(w.mul(w.sine(w.ramp(hz)), edge), 'tanh(x)', { from: -10, to: 10, size: 4096, quality: '2x', outside: 'hold' });
  w.output(w.mix(x, w.mul(w.low(w.mul(w.high(x, 60), tone), 9000), 1.6), k));
});

// --- Space ------------------------------------------------------------------------

/** Every repeat goes round through tape-like wear, so it can feed back past 100% and hold instead of exploding. */
const delay = effect('delay', 'echo', 206, (w) => {
  const x = w.input();
  const time = w.knob(w.slider('time', 0.62), '40*18^x', 'ms', 180);
  const again = w.knob(w.slider('repeats', 0.45), '1.08*x', '%');
  const colour = w.slider('colour', 0.45);
  const wobble = w.knob(w.slider('wobble', 0.25), '1.6*x^2', 'ms');
  const wet = w.knob(w.slider('mix', 0.4), '1.2*x', '%');
  const sway = w.add(w.mul(w.sine(w.ramp(0.71)), 0.7), w.mul(w.wander(17, 1.7, 300), 0.7));
  const into = w.add(x, 0);
  const line = w.delay(into, w.add(time, w.mul(sway, wobble)), 35000, 'ms', 'cubic');
  const edge = w.knob(colour, '12000*0.09^x', 'Hz');
  const worn = w.low(w.high(line, w.knob(colour, '25+330*x^2')), edge);
  const back = w.shape(w.mul(worn, again), '0.8*tanh(x/0.8)', { from: -4, to: 4, size: 4096, quality: '2x', outside: 'hold' });
  w.plug(back, { ...into, input: 'b' });
  // Steps back while you play, and comes forward in the gaps.
  const duck = w.shape(w.follow(x, 8, 260), '1/(1+3*x)', { from: 0, outside: 'hold' });
  w.output(w.add(x, w.mul(w.mul(worn, duck), wet)));
});

/** Your playing in slices, each one backwards. */
const reverse = effect('reverse', 'echo', 214, (w) => {
  const x = w.input();
  const size = w.slider('size', 0.5);
  const again = w.knob(w.slider('repeats', 0.3), '0.9*x', '%');
  const tone = w.knob(w.slider('tone', 0.6), '900*12^x', 'Hz');
  const k = w.slow(w.slider('mix', 0.7), 25);
  const span = w.map(size, '120*4^x', 'ms');
  const into = w.add(w.mul(w.high(x, 50), 0.5), 0);
  // Reading twice as fast as the sound arrives, in the other direction.
  const back = w.low(w.heads(into, w.map(size, '2000/(120*4^x)'), span, 23600, 'int16'), tone);
  w.plug(w.shape(w.mul(back, again), '0.7*tanh(x/0.7)', { from: -3, to: 3, size: 2048, outside: 'hold' }), { ...into, input: 'b' });
  w.output(w.mix(x, w.mul(back, 2.3), k));
});

/** Two heads chase each other round a short loop. Detune adds a second pair slightly apart. */
const pitch = effect('pitch', 'motion', 196, (w) => {
  const x = w.input();
  const steps = w.map(w.slider('pitch', 0), 'round(24*x-12)', 'st');
  const detune = w.map(w.slider('detune', 0.2), '0.35*x', 'st');
  const grain = w.map(w.slider('grain', 0.45), '18*6^x', 'ms');
  const tone = w.knob(w.slider('tone', 0.7), '900*13^x', 'Hz');
  const k = w.slow(w.slider('mix', 0.5), 25);
  const per = w.shape(grain, '1000/x', { from: 18, to: 108, size: 4096, outside: 'hold' });
  const voice = (st: Node) => w.heads(x, w.mul(w.shape(st, '1-2^(x/12)', { from: -13, to: 13, size: 4096 }), per), grain, 5300);
  const both = w.add(voice(w.add(steps, detune)), voice(w.sub(steps, detune)));
  w.output(w.mix(x, w.mul(w.low(both, tone), 0.75), k));
});

/** Eight lines feeding each other, their lengths slowly moving, so the tail blooms instead of ringing. */
const reverb = effect('reverb', 'echo', 184, (w) => {
  const x = w.input();
  const size = w.slow(w.slider('decay', 0.5), 40);
  const tone = w.knob(w.slider('tone', 0.55), '1100*10^x', 'Hz');
  const motion = w.knob(w.slider('motion', 0.4), '26*x');
  const far = w.knob(w.slider('distance', 0.2), '140*x^1.5', 'ms', 150);
  const wet = w.knob(w.slider('mix', 0.4), '1.5*x^1.3', '%');
  let y: Node = w.delay(w.high(x, 90), w.add(far, 0.05), 6800, 'ms', 'linear');
  for (const [n, g] of [[142, 0.75], [107, 0.75], [379, 0.625], [277, 0.625]] as const) y = w.diffuse(y, n, g);
  // Longer tails pile up, so they are turned down a little to sit at the same loudness.
  w.output(w.add(x, w.mul(w.mul(w.hall(w.mul(y, 0.35), size, tone, motion), w.map(size, '1.35-0.9*x')), wet)));
});

/** A reverb that climbs an octave every time round. */
const shimmer = effect('shimmer', 'echo', 174, (w) => {
  const x = w.input();
  const size = w.slow(w.slider('decay', 0.65), 40);
  const climb = w.knob(w.slider('shimmer', 0.5), '0.75*x', '%');
  const tone = w.knob(w.slider('tone', 0.5), '1300*8^x', 'Hz');
  const wet = w.knob(w.slider('mix', 0.45), '1.5*x^1.3', '%');
  const into = w.add(w.high(x, 120), 0);
  let y: Node = into;
  for (const [n, g] of [[151, 0.75], [337, 0.65], [463, 0.6]] as const) y = w.diffuse(y, n, g);
  const cloud = w.hall(w.mul(y, 0.35), size, tone, null, 1.13);
  const up = w.heads(w.low(cloud, 5000), -14.3, 70, 3500);
  w.plug(w.shape(w.mul(w.high(up, 200), climb), '0.6*tanh(x/0.6)', { from: -3, to: 3, size: 2048, outside: 'hold' }), { ...into, input: 'b' });
  const held = w.shape(w.mul(cloud, w.map(size, '1.4-0.95*x')), 'tanh(x)', { from: -5, to: 5, size: 4096, outside: 'hold' });
  w.output(w.add(x, w.mul(held, wet)));
});

// --- Movers: 0 to 1, to turn other blocks' sliders ------------------------------------

/** Sine, through triangle-like, to square. */
const lfo = effect('lfo', 'mover', 140, (w) => {
  const wave = w.sine(w.ramp(w.map(w.slider('speed', 0.4), '0.03*500^x', 'Hz')));
  const hard = w.map(w.slider('edge', 0), '0.3+11*x^2');
  const amount = w.map(w.slider('amount', 0.6), '0.5*x', '%');
  const around = w.slider('around', 0.5);
  const bent = w.mul(w.shape(w.mul(wave, hard), 'tanh(x)', { from: -12, to: 12, size: 4096 }), w.shape(hard, '1/tanh(x)', { from: 0.3, to: 11.3, size: 8192, outside: 'hold' }));
  w.output(w.shape(w.add(w.mul(w.slow(bent, 2), amount), around), 'x', { from: 0, size: 2, outside: 'hold' }));
});

const follow = effect('follow', 'mover', 128, (w) => {
  const x = w.input();
  const sense = w.map(w.slider('sense', 0.5), '60*x^2');
  const rise = w.map(w.slider('rise', 0.25), '1*200^x', 'ms');
  const fall = w.map(w.slider('fall', 0.45), '20*80^x', 'ms');
  const flip = w.slider('upside', 0);
  const v = w.shape(w.mul(w.follow(x, rise, fall), sense), 'tanh(x)', { from: 0, to: 4, outside: 'hold' });
  w.output(w.fade(v, w.shape(v, '1-x', { from: 0, size: 2 }), flip));
});

const random = effect('random', 'mover', 152, (w) => {
  const glide = w.map(w.slider('glide', 0.4), '1500*x^2', 'ms');
  const amount = w.map(w.slider('amount', 0.7), '0.5*x', '%');
  const v = w.wander(7, w.map(w.slider('speed', 0.45), '0.1*250^x', 'Hz'), glide);
  w.output(w.shape(w.add(w.mul(v, amount), w.slider('around', 0.5)), 'x', { from: 0, size: 2, outside: 'hold' }));
});

/** In families, as the bottom row shows them. */
export const FAMILIES: Saved[][] = [
  [drive, fuzz, fold], [squeeze, eq, swell, filter, wah], [phaser, flanger, chorus, tremolo], [tape, crush, ring], [delay, reverse, pitch, reverb, shimmer],
];
export const EFFECTS: Saved[] = FAMILIES.flat();
export const MOVERS: Saved[] = [lfo, follow, random];
export const nameOf = (s: Saved) => s.groups[s.group]!.name;
