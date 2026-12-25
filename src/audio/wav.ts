// Reads a WAV into mono samples at 48 kHz.
import { SAMPLE_RATE } from '../model/blocks';

export interface Wav { name: string; samples: Float32Array<ArrayBuffer>; rate: number; channels: number }

/** Rate and channel count from the header, or null if this isn't a WAV. */
export function wavHeader(data: ArrayBuffer): { rate: number; channels: number } | null {
  const v = new DataView(data);
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (data.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  for (let at = 12; at + 8 <= data.byteLength;) {
    const size = v.getUint32(at + 4, true);
    if (tag(at) === 'fmt ' && at + 16 <= data.byteLength) return { channels: v.getUint16(at + 10, true), rate: v.getUint32(at + 12, true) };
    at += 8 + size + (size & 1);
  }
  return null;
}

/** Mono is the average of the channels. */
export function mixToMono(channels: Float32Array[]): Float32Array<ArrayBuffer> {
  const out = new Float32Array(channels[0]?.length ?? 0);
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (const c of channels) sum += c[i]!;
    out[i] = sum / channels.length;
  }
  return out;
}

export async function readWav(file: File): Promise<Wav> {
  const data = await file.arrayBuffer();
  const header = wavHeader(data);
  if (!header) throw new Error('This file is not a WAV.');
  let audio: AudioBuffer;
  // The browser converts other sample rates to 48 kHz here.
  try { audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(data); } catch { throw new Error("This kind of WAV can't be read."); }
  if (!audio.length) throw new Error('The WAV is empty.');
  const samples = mixToMono(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)));
  return { name: file.name, samples, ...header };
}

export function describeWav(w: Wav): string {
  const parts = [w.name, `${(w.samples.length / SAMPLE_RATE).toFixed(2)} s`];
  if (w.channels > 1) parts.push(`${w.channels} channels averaged to mono`);
  if (w.rate !== SAMPLE_RATE) parts.push(`${w.rate} Hz converted to 48000`);
  return parts.join(', ');
}
