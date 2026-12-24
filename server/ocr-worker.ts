/** Finds the lines of text of a photo and reads them, away from the thread that serves the till. */
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { parentPort } from 'node:worker_threads';
import type { Selection } from './ocr.ts';
import jpeg from 'jpeg-js';
import * as ort from 'onnxruntime-web';
import { findBoxes, spell, type Quad, type Span } from './ocr-shapes.ts';

/** One line of text as it stands on the photo, with the place of each of its words. */
export interface Strip { quad: Quad; confidence: number; words: Span[] }
export interface Scan { crop?: Uint8Array; width: number; height: number; strips: Strip[]; /** What is written across the page. */ across: string[] }

// One processor is left to the counter.
ort.env.wasm.numThreads = Math.max(1, Math.min(4, availableParallelism() - 1));
ort.env.logLevel = 'error';
const file = (name: string) => readFileSync(new URL(`./models/${name}`, import.meta.url));
const open = (name: string) => ort.InferenceSession.create(file(name), { executionProviders: ['wasm'], logSeverityLevel: 3 });
const detector = open('detection.onnx'), reader = open('recognition.onnx');
// The first class means "nothing here", the last one a space.
const ALPHABET = ['', ...file('characters.txt').toString('utf8').split(/\r?\n/), ' '];

interface Picture { width: number; height: number; data: Uint8Array }
/** The longest side when looking for lines. More finds nothing new and takes longer. */
const LOOK = 1920, HIGH = 48, MIN = 160;

/** Copies a slanted rectangle of the photo into a straight one, as the networks expect it: blue first, from -1 to 1. */
function straighten(p: Picture, q: Quad, w: number, h: number, out: Float32Array, at: number, stride: number, plane: number) {
  // Where one point becomes several, their mean is taken; otherwise thin strokes would vanish.
  const n = Math.max(1, Math.min(4, Math.round(q.h / h)));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const u = ((x + (i + 0.5) / n) / w - 0.5) * q.w, v = ((y + (j + 0.5) / n) / h - 0.5) * q.h;
      const px = Math.min(p.width - 1.001, Math.max(0, q.x + u * q.cos - v * q.sin - 0.5)), py = Math.min(p.height - 1.001, Math.max(0, q.y + u * q.sin + v * q.cos - 0.5));
      const x0 = px | 0, y0 = py | 0, fx = px - x0, fy = py - y0, k = (y0 * p.width + x0) * 4, k2 = k + p.width * 4;
      const mix = (c: number) => (p.data[k + c]! * (1 - fx) + p.data[k + 4 + c]! * fx) * (1 - fy) + (p.data[k2 + c]! * (1 - fx) + p.data[k2 + 4 + c]! * fx) * fy;
      r += mix(0); g += mix(1); b += mix(2);
    }
    const o = at + y * stride + x, unit = 127.5 * n * n;
    out[o] = b / unit - 1; out[o + plane] = g / unit - 1; out[o + 2 * plane] = r / unit - 1;
  }
}

async function detect(p: Picture): Promise<Quad[]> {
  const net = await detector, scale = Math.min(1, LOOK / Math.max(p.width, p.height));
  const w = Math.max(32, Math.round((p.width * scale) / 32) * 32), h = Math.max(32, Math.round((p.height * scale) / 32) * 32);
  const data = new Float32Array(3 * w * h);
  straighten(p, { x: p.width / 2, y: p.height / 2, w: p.width, h: p.height, cos: 1, sin: 0 }, w, h, data, 0, w, w * h);
  const { [net.outputNames[0]!]: map } = await net.run({ [net.inputNames[0]!]: new ort.Tensor('float32', data, [1, 3, h, w]) });
  return findBoxes(map!.data as Float32Array, w, h, p.width / w, p.height / h);
}

async function readStrips(p: Picture, quads: Quad[]): Promise<Strip[]> {
  const net = await reader, out: Strip[] = [];
  const wide = (q: Quad) => Math.min(2400, Math.max(16, Math.ceil((HIGH * q.w) / q.h)));
  const list = [...quads].sort((a, b) => wide(a) - wide(b));
  // Lines of about the same length are read together.
  for (let i = 0; i < list.length;) {
    let n = 1;
    while (n < 8 && i + n < list.length && wide(list[i + n]!) < wide(list[i]!) * 1.3 + 40) n++;
    const group = list.slice(i, i += n), w = Math.max(MIN, wide(group.at(-1)!)), plane = w * HIGH, data = new Float32Array(n * 3 * plane);
    group.forEach((q, k) => straighten(p, q, wide(q), HIGH, data, k * 3 * plane, w, plane));
    const { [net.outputNames[0]!]: found } = await net.run({ [net.inputNames[0]!]: new ort.Tensor('float32', data, [n, 3, HIGH, w]) });
    const [, steps, classes] = found!.dims as [number, number, number], scores = found!.data as Float32Array;
    group.forEach((quad, k) => out.push({ quad, ...spell(scores.subarray(k * steps * classes, (k + 1) * steps * classes), steps, classes, ALPHABET, w / wide(quad)) }));
  }
  return out;
}

const text = (list: Strip[]) => list.map(s => s.words.map(w => w.text).join(' '));

/** Text written across the page, often by hand on a note: that part is turned, enlarged and read by itself, in both directions. */
async function readAcross(p: Picture, quads: Quad[]): Promise<string[]> {
  if (quads.length < 2) return [];
  const pad = 2 * Math.max(...quads.map(q => q.w)), xs = quads.map(q => q.x), low = Math.min(...quads.map(q => q.y - q.h / 2)) - pad, high = Math.max(...quads.map(q => q.y + q.h / 2)) + pad;
  const left = Math.max(0, Math.min(...xs) - pad), right = Math.min(p.width, Math.max(...xs) + pad), top = Math.max(0, low), bottom = Math.min(p.height, high);
  const scale = Math.min(3, 1280 / (bottom - top)), w = Math.round((bottom - top) * scale), h = Math.round((right - left) * scale);
  let best: Strip[] = [];
  for (const sign of [1, -1]) {
    const part: Picture = { width: w, height: h, data: new Uint8Array(w * h * 4) }, q = { x: (left + right) / 2, y: (top + bottom) / 2, w: bottom - top, h: right - left, cos: 0, sin: sign };
    const plane = w * h, flat = new Float32Array(3 * plane);
    straighten(p, q, w, h, flat, 0, w, plane);
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) part.data[i * 4 + c] = (flat[i + (2 - c) * plane]! + 1) * 127.5;
    const found = (await readStrips(part, (await detect(part)).filter(b => b.w > b.h * 1.5))).filter(s => s.confidence >= 75);
    const weight = (l: Strip[]) => l.reduce((n, s) => n + text([s])[0]!.length * s.confidence, 0);
    if (weight(found) > weight(best)) best = found;
  }
  return text(best.sort((a, b) => a.quad.y - b.quad.y));
}

// Decode in the same worker as whole pages. Keep the original file and its coordinates intact.
// A white border keeps letters at the edge of a narrow selection inside the detector.
function excerpt(p: Picture, area: Selection): Picture {
  const start = Math.floor(area.top * p.height), end = Math.ceil(area.bottom * p.height);
  const pad = 24, width = p.width + 2 * pad, height = end - start + 2 * pad;
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = start; y < end; y++) {
    const offset = y * p.width * 4;
    data.set(p.data.subarray(offset, offset + p.width * 4), ((y - start + pad) * width + pad) * 4);
  }
  return { data, width, height };
}

async function scan(image: Uint8Array, area?: Selection): Promise<Scan> {
  const source = jpeg.decode(image, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 512 });
  const p = area ? excerpt(source, area) : source;
  if (area?.vision) return { width: p.width, height: p.height, strips: [], across: [], crop: jpeg.encode(p, 95).data };
  const quads = await detect(p), strips = (await readStrips(p, quads.filter(q => q.h < q.w * 1.5 || q.h < p.height * 0.02))).filter(s => s.confidence >= 50 && s.words.length);
  return { width: p.width, height: p.height, strips, across: await readAcross(p, quads.filter(q => q.h >= q.w * 1.5 && q.h >= p.height * 0.02)) };
}

parentPort!.on('message', ({ photo, area }: { photo: Uint8Array; area?: Selection }) => {
  scan(photo, area).then(result => parentPort!.postMessage({ result }), e => parentPort!.postMessage({ error: String((e as Error)?.stack ?? e) }));
});
