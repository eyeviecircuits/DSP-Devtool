// Runs the C engine (engine.wasm) on the audio thread and loops the WAV into it.
class PatchPlayer extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const instance = new WebAssembly.Instance(new WebAssembly.Module(processorOptions.wasm), {});
    this.c = instance.exports;
    this.c._initialize?.();
    this.memory = this.c.memory.buffer; // never grows
    this.input = new Float32Array(this.memory, this.c.engine_input(), 128);
    this.output = new Float32Array(this.memory, this.c.engine_output(), 128);
    this.wav = new Float32Array(0);
    this.at = 0;
    this.peak = 0;
    this.frames = 0;
    this.lastFault = 0;
    this.wasLimiting = false;
    this.count = 0; // nodes in the running program
    this.serial = 0;
    this.sinceScope = 0;
    this.port.onmessage = ({ data }) => {
      if (data.program) {
        this.sendScope();
        new Uint8Array(this.memory, this.c.engine_program(), data.program.byteLength).set(new Uint8Array(data.program));
        new Float32Array(this.memory, this.c.engine_tables(), data.tables.length).set(data.tables);
        this.count = data.program.byteLength / 48;
        this.serial = data.serial;
        this.sinceScope = 0;
        const missing = this.c.engine_load(this.count);
        this.port.postMessage({ noMemory: Array.from({ length: missing }, (_, i) => this.c.engine_no_memory_id(i)) });
      }
      if (data.wav) { this.wav = data.wav; this.at = 0; }
      if (data.reset) { this.c.engine_reset(); this.lastFault = 0; this.port.postMessage({ fault: 0 }); }
    };
  }

  /** Waveform rows for the screen: lowest and highest output of every block, 1000 times a second. */
  sendScope() {
    const rows = this.c.engine_scope_rows();
    if (!rows || !this.count) return;
    const scope = new Float32Array(this.memory, this.c.engine_scope(), rows * this.count * 2).slice();
    this.port.postMessage({ scope, serial: this.serial }, [scope.buffer]);
  }

  process(_inputs, [out]) {
    const n = out[0].length;
    const { wav, input } = this;
    if (wav.length) {
      for (let i = 0; i < n; i++) { input[i] = wav[this.at]; if (++this.at === wav.length) this.at = 0; }
    } else input.fill(0);
    this.c.engine_process(n);
    this.peak = Math.max(this.peak, this.c.engine_limit(n));
    for (const channel of out) channel.set(n === 128 ? this.output : this.output.subarray(0, n));

    this.sinceScope += n;
    if (this.sinceScope >= 768) { this.sinceScope = 0; this.sendScope(); } // a whole number of rows

    const fault = this.c.engine_fault();
    if (fault !== this.lastFault) { this.lastFault = fault; this.port.postMessage({ fault }); }
    this.frames += n;
    if (this.frames >= 4800) { // ten times a second
      const limiting = this.peak > processorCeiling;
      if (limiting || this.wasLimiting) this.port.postMessage({ peak: limiting ? this.peak : 0 });
      this.wasLimiting = limiting;
      this.frames = 0;
      this.peak = 0;
    }
    return true;
  }
}
const processorCeiling = Math.fround(0.891250938); // -1 dBFS, as in engine_limit

registerProcessor('patch-player', PatchPlayer);
