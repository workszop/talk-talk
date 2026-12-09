// Wilga in the browser: Polish and English text-to-speech, entirely on the user's device.
//
//   import { loadWilga, toWav } from "./wilga.js";
//   const tts = await loadWilga("pl");                          // downloads the model (24 MB) and front end once
//   const audio = await tts.speak("Dzień dobry!", { voice: "marta" });   // Float32Array, 24 kHz
//   new Audio(URL.createObjectURL(toWav(audio, tts.sampleRate))).play();
//
// The text front end (numbers, abbreviations, letter-to-sound rules) is WebAssembly compiled from the same rules as
// the Python package and gives the same phonemes; the model runs in ONNX Runtime Web. Works in a page or a worker.
// Files are fetched from the Hugging Face repository (or `base`) and kept in the browser's cache storage.

export const REPO = "lion-ai/wilga";
export const DEFAULT_BASE = `https://huggingface.co/${REPO}/resolve/main/`;
export const ORT_VERSION = "1.20.1";
const ORT_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const CACHE = "wilga-0.3.0";
const PEAK = 0.99;

let ortModule = null;
async function onnxRuntime(threads) {
  if (!ortModule) {
    ortModule = globalThis.ort ?? (await import(/* webpackIgnore: true */ ORT_CDN + "ort.wasm.min.mjs"));
    ortModule.env.wasm.wasmPaths = ORT_CDN;
  }
  ortModule.env.wasm.numThreads = threads;
  return ortModule;
}

// Bytes of a file, from the cache storage when it was downloaded before. onProgress(fraction) while downloading.
async function download(url, onProgress) {
  let store = null;
  try {
    store = await caches.open(CACHE);
    const hit = await store.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch { store = null; }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  let bytes;
  if (!response.body || !total || !onProgress) {
    bytes = new Uint8Array(await response.arrayBuffer());
  } else {
    const reader = response.body.getReader();
    const parts = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.length;
      onProgress(Math.min(1, received / total));
    }
    bytes = new Uint8Array(received);
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  }
  if (store) store.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}

class TextFrontend {
  constructor(instance) {
    this.exports = instance.exports;
    this.encoder = new TextEncoder();
    this.decoder = new TextDecoder();
  }
  call(name, text) {
    const { memory, alloc, free_string } = this.exports;
    const bytes = this.encoder.encode(text);
    const ptr = alloc(bytes.length);
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    const out = this.exports[name](ptr, bytes.length);
    const view = new Uint8Array(memory.buffer, out);
    const json = this.decoder.decode(view.subarray(0, view.indexOf(0)));
    free_string(out);
    return JSON.parse(json);
  }
  // {symbols, ids, stress}, or null when the text has nothing to pronounce.
  phonemize(text) {
    const result = this.call("phonemize", text);
    if (result.error) {
      if (result.error.includes("nothing to pronounce")) return null;
      throw new Error(result.error);
    }
    return result;
  }
  normalize(text) {
    return this.exports.normalize ? this.call("normalize", text).text : text;
  }
}

// Sentence splitting, the same as wilga.sentences / wilga.finished / wilga.shorter in Python.
const WORD = "\\p{L}\\p{N}_";
const SENTENCE_END = /(?:(?<=[.!?…])|(?<=[.!?…]["')\]]))\s+(?=["'(\[]?[A-ZĄĆĘŁŃÓŚŹŻ0-9])/u;
const NOT_AN_END = {
  pl: new RegExp(`(?:(?<![${WORD}])(?:np|itd|itp|tzn|tj|dr|prof|mgr|inż|ul|al|św|ks|gen|płk|nr|godz|tel|ok|wg|zob|por|jw|ww|pt|` +
                 `tys|mln|mld|zł|gr|ur|zm|ang|łac)|(?<![${WORD}])[A-ZĄĆĘŁŃÓŚŹŻ])\\.$`, "iu"),
  en: new RegExp(`(?:(?<![${WORD}])(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no|inc|ltd|co|corp|gen|col|capt|lt|sgt|rev|mt|ft|approx|` +
                 `dept|est|fig|vol|jan|feb|mar|apr|aug|sep|sept|oct|nov|dec)|(?<![${WORD}])[A-Z])\\.$`, "iu"),
};
const SPACE = /[\s﻿]+/gu;
const ALNUM = /[\p{L}\p{N}]/u;

export function sentences(text, language) {
  const parts = [];
  let current = "";
  for (const piece of text.replace(SPACE, " ").trim().split(SENTENCE_END)) {
    current = current ? `${current} ${piece}` : piece;
    if (!NOT_AN_END[language].test(current)) { parts.push(current); current = ""; }
  }
  if (current) parts.push(current);
  return parts.filter((part) => ALNUM.test(part));
}

export function finished(text) {
  const body = text.replace(/[\s﻿]+$/u, "");
  if (!body) return text;
  const words = body.split(/[\s﻿]+/u);
  const last = words[words.length - 1];
  let marked;
  if (ALNUM.test(last)) {
    const stripped = last.replace(/["'”’)\]»]+$/u, "");
    marked = stripped.length > 0 && ".!?…,;:".includes(stripped[stripped.length - 1]);
  } else {
    marked = /[.!?…]/u.test(last) || [",", ";", ":"].includes(last);
  }
  return marked ? text : body + ".";
}

export function shorter(text) {
  const pieces = text.split(/(?<=[,;:—])\s+/u);
  if (pieces.length > 1) return pieces;
  const words = text.split(" ");
  if (words.length < 2) return [];
  const half = Math.ceil(words.length / 2);
  return [words.slice(0, half).join(" "), words.slice(half).join(" ")];
}

export class Wilga {
  constructor(language, config, frontend, session, ort) {
    this.language = language;
    this.config = config;
    this.frontend = frontend;
    this.session = session;
    this.ort = ort;
    this.voices = config.voices;
    this.defaultVoice = config.default_voice;
    this.sampleRate = config.sample_rate;
  }

  // Phonemes of one utterance: {symbols, ids, stress} or null.
  phonemize(text) {
    return this.frontend.phonemize(text);
  }

  async utterance(phones, voice, speed, pitchShift, pitchRange) {
    const { Tensor } = this.ort;
    const n = phones.ids.length;
    const ints = (values) => new Tensor("int64", BigInt64Array.from(values, (v) => BigInt(v)), [1, n]);
    const one = (value) => new Tensor("float32", Float32Array.from([value]), [1]);
    const feeds = {
      tokens: ints(phones.ids), stress: ints(phones.stress),
      voice: new Tensor("int64", BigInt64Array.from([BigInt(voice)]), [1]),
      speed: one(speed), pitch_shift: one(pitchShift), pitch_range: one(pitchRange),
    };
    if (this.session.inputNames.includes("express")) feeds.express = new Tensor("float32", new Float32Array(2), [1, 2]);
    const output = await this.session.run(feeds);
    let frames = 0;
    for (const d of output.durations.data) frames += Number(d);
    if (frames > this.config.max_frames) return null;
    return output.audio.data;
  }

  // Text of any length -> Float32Array at sampleRate (24 kHz), never louder than 0.99.
  // options: voice, speed (1 = as predicted, larger is faster), pitchShift (0.058 ≈ a semitone), pitchRange,
  // sentenceGap (seconds of silence between sentences), onSentence(audio, index, count) as each sentence is ready.
  async speak(text, { voice, speed = 1, pitchShift = 0, pitchRange = 1, sentenceGap = 0, onSentence } = {}) {
    voice = voice ?? this.defaultVoice;
    const index = this.voices.indexOf(voice);
    if (index < 0) throw new Error(`voice must be one of ${this.voices.join(", ")}, not ${voice}`);
    if (this.language === "pl") text = this.frontend.normalize(text);
    const limit = this.config.max_tokens - 12;
    const waves = [], gaps = [];
    const read = async (piece, gap) => {
      const phones = this.frontend.phonemize(piece);
      if (!phones) return;
      if (phones.ids.length <= limit) {
        const audio = await this.utterance(phones, index, speed, pitchShift, pitchRange);
        if (audio) { waves.push(audio); gaps.push(gap); return; }
      }
      const pieces = shorter(piece);
      if (!pieces.length) throw new Error(`one word is too long to speak: ${piece.slice(0, 40)}`);
      for (let i = 0; i < pieces.length; i++) await read(pieces[i], i === 0 ? gap : sentenceGap / 2);
    };
    const list = sentences(finished(text), this.language);
    for (let i = 0; i < list.length; i++) {
      const before = waves.length;
      await read(list[i], sentenceGap);
      if (onSentence) for (let k = before; k < waves.length; k++) onSentence(limitPeak(waves[k].slice()), i, list.length);
    }
    if (!waves.length) throw new Error("nothing in the text could be read");
    const rate = this.sampleRate;
    let length = waves[0].length;
    for (let i = 1; i < waves.length; i++) length += Math.round(gaps[i] * rate) + waves[i].length;
    const audio = new Float32Array(length);
    let offset = 0;
    for (let i = 0; i < waves.length; i++) {
      if (i) offset += Math.round(gaps[i] * rate);
      audio.set(waves[i], offset);
      offset += waves[i].length;
    }
    return limitPeak(audio);
  }
}

function limitPeak(samples) {
  let loudest = 0;
  for (let i = 0; i < samples.length; i++) loudest = Math.max(loudest, Math.abs(samples[i]));
  if (loudest > PEAK) for (let i = 0; i < samples.length; i++) samples[i] *= PEAK / loudest;
  return samples;
}

// Load one language: loadWilga("pl" | "en", {base, threads, onProgress(stage, fraction)}).
export async function loadWilga(language = "pl", { base = DEFAULT_BASE, threads = 1, onProgress } = {}) {
  if (!["pl", "en"].includes(language)) throw new Error(`language must be "pl" or "en", not ${language}`);
  if (!base.endsWith("/")) base += "/";
  const progress = (stage) => (onProgress ? (fraction) => onProgress(stage, fraction) : undefined);
  const [config, wasm, model, ort] = await Promise.all([
    fetch(`${base}${language}/config.json`).then((r) => { if (!r.ok) throw new Error(`config: HTTP ${r.status}`); return r.json(); }),
    download(`${base}web/wilga_${language}.wasm`, progress("frontend")),
    download(`${base}${language}/model.onnx`, progress("model")),
    onnxRuntime(threads),
  ]);
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
  return new Wilga(language, config, new TextFrontend(instance), session, ort);
}

// Float samples -> 16-bit mono WAV Blob.
export function toWav(samples, sampleRate = 24000) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
  view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}
