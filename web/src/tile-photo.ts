// From a phone photo of one tile to a flat, evenly lit square-on picture of it.

/** Longest logo, once written as a data address. The server refuses more. */
const LOGO_MAX = 400_000

export type Point = [number, number]
export type Quad = [Point, Point, Point, Point]   // top left, top right, bottom right, bottom left
export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** The projective map that sends the unit square to a quad. */
export function homography(q: Quad): (u: number, v: number) => Point {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3
  const det = dx1 * dy2 - dx2 * dy1, g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3
  return (u, v) => { const w = g * u + h * v + 1; return [(a * u + b * v + x0) / w, (d * u + e * v + y0) / w] }
}

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
export const quadArea = (q: Point[]) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]!; return s + p[0] * n[1] - n[0] * p[1] }, 0)) / 2

function hull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: Point[]) => { const h: Point[] = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2]!, h[h.length - 1]!, q) <= 0) h.pop(); h.push(q) } h.pop(); return h }
  return [...half(p), ...half(p.reverse())]
}

/** The four corners of the hull that enclose the largest area. */
function largestQuad(h: Point[]): Point[] {
  const n = h.length; if (n < 4) return []
  let best = 0, out: Point[] = []
  for (let a = 0; a < n; a++) for (let c = a + 2; c < n; c++) {
    let b = -1, d = -1, sb = 0, sd = 0
    for (let k = a + 1; k < c; k++) { const s = Math.abs(cross(h[a]!, h[c]!, h[k]!)); if (s > sb) { sb = s; b = k } }
    for (let k = c + 1; k < n + a; k++) { const s = Math.abs(cross(h[a]!, h[c]!, h[k % n]!)); if (s > sd) { sd = s; d = k % n } }
    if (b >= 0 && d >= 0 && sb + sd > best) { best = sb + sd; out = [h[a]!, h[b]!, h[c]!, h[d]!] }
  }
  return out
}

export function ordered(q: Point[]): Quad {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4
  const r = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx))
  const k = r.reduce((m, p, i) => p[0] + p[1] < r[m]![0] + r[m]![1] ? i : m, 0)
  return [0, 1, 2, 3].map(i => r[(k + i) % 4]!) as Quad
}

/** Finds the tile against a plain background. Works on a small copy, about 400 pixels wide. */
export function findTile(im: Pixels): { quad: Quad; sure: boolean } {
  const { data, width: w, height: h } = im, n = w * h
  const inset: Quad = [[w * .12, h * .12], [w * .88, h * .12], [w * .88, h * .88], [w * .12, h * .88]]
  // Background colour: a plane fitted to the rim, so that a shadow across the table does not matter.
  const rim: number[] = [], b = Math.max(3, Math.round(Math.min(w, h) * .03))
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (x < b || y < b || x >= w - b || y >= h - b) rim.push(y * w + x)
  const planes = fitPlanes(im, rim), dist = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const x = i % w / w, y = Math.floor(i / w) / h
    let s = 0
    for (let c = 0; c < 3; c++) s += (data[i * 4 + c]! - planes[c]![0]! - planes[c]![1]! * x - planes[c]![2]! * y) ** 2
    dist[i] = Math.sqrt(s)
  }
  const soft = blur(dist, w, h), noise = rim.map(i => soft[i]!).sort((a, b) => a - b)[Math.floor(rim.length * .8)]!
  // A pale tile on white paper needs a low threshold, a shadow needs a high one: try several, keep the squarest outline.
  let best: { q: Point[]; fits: number } | null = null
  for (const cut of [noise * 1.6 + 2, noise * 2.2 + 4, 14, 20, 28, 40, 60]) {
    if (cut < noise * 1.5) continue
    const H = outline(soft, w, h, cut), q = largestQuad(H), area = q.length === 4 ? quadArea(q) : 0
    if (area < n * .06 || area > n * .97) continue
    const [a, b, c, d] = q as Quad, len = (p: Point, r: Point) => Math.hypot(p[0] - r[0], p[1] - r[1])
    const skew = Math.max(len(a, b) / len(c, d), len(c, d) / len(a, b), len(b, c) / len(d, a), len(d, a) / len(b, c))
    if (skew > 1.7) continue
    const fits = area / quadArea(H) - (skew - 1) * .03
    if (!best || fits > best.fits - .004) best = { q, fits }
  }
  return best && best.fits > .9 ? { quad: ordered(best.q), sure: best.fits > .955 } : { quad: inset, sure: false }
}

function blur(v: Float32Array, w: number, h: number): Float32Array {
  const pass = (from: Float32Array, step: number, along: number, lines: number, jump: number) => {
    const to = new Float32Array(from.length)
    for (let l = 0; l < lines; l++) for (let i = 0; i < along; i++) {
      let s = 0, k = 0
      for (let j = Math.max(0, i - 1); j <= Math.min(along - 1, i + 1); j++) { s += from[l * jump + j * step]!; k++ }
      to[l * jump + i * step] = s / k
    }
    return to
  }
  return pass(pass(v, 1, w, h, w), w, h, w, 1)
}

/** Convex outline of the largest connected region above a threshold. */
function outline(v: Float32Array, w: number, h: number, cut: number): Point[] {
  const n = w * h, seen = new Uint8Array(n), stack: number[] = []; let region: number[] = []
  for (let s = 0; s < n; s++) {
    if (seen[s] || v[s]! < cut) continue
    const r: number[] = []; stack.push(s); seen[s] = 1
    while (stack.length) {
      const i = stack.pop()!; r.push(i); const x = i % w
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !seen[j] && v[j]! >= cut) { seen[j] = 1; stack.push(j) }
    }
    if (r.length > region.length) region = r
  }
  const rows = new Map<number, [number, number]>()
  for (const i of region) { const x = i % w, y = Math.floor(i / w), e = rows.get(y); if (!e) rows.set(y, [x, x]); else { if (x < e[0]) e[0] = x; if (x > e[1]) e[1] = x } }
  return hull([...rows].flatMap(([y, [a, z]]) => [[a, y], [z + 1, y], [a, y + 1], [z + 1, y + 1]] as Point[]))
}

/** Least-squares plane a + bx + cy for each colour, ignoring outliers such as shadows and objects. */
function fitPlanes(im: Pixels, at: number[]): number[][] {
  const { data, width: w, height: h } = im
  return [0, 1, 2].map(c => {
    let keep = at, p = [0, 0, 0]
    for (let round = 0; round < 3; round++) {
      let n = 0, sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, sv = 0, xv = 0, yv = 0
      for (const i of keep) { const x = i % w / w, y = Math.floor(i / w) / h, v = data[i * 4 + c]!; n++; sx += x; sy += y; xx += x * x; xy += x * y; yy += y * y; sv += v; xv += x * v; yv += y * v }
      const det = n * (xx * yy - xy * xy) - sx * (sx * yy - xy * sy) + sy * (sx * xy - xx * sy)
      if (n < 8 || Math.abs(det) < 1e-6) break
      p = [(sv * (xx * yy - xy * xy) - sx * (xv * yy - xy * yv) + sy * (xv * xy - xx * yv)) / det,
        (n * (xv * yy - yv * xy) - sv * (sx * yy - xy * sy) + sy * (sx * yv - xv * sy)) / det,
        (n * (xx * yv - xy * xv) - sx * (sx * yv - xv * sy) + sv * (sx * xy - xx * sy)) / det]
      const e = (i: number) => Math.abs(data[i * 4 + c]! - p[0]! - p[1]! * (i % w / w) - p[2]! * (Math.floor(i / w) / h))
      const lim = Math.max(4, keep.map(e).sort((a, b) => a - b)[Math.floor(keep.length * .7)]! * 1.5)
      keep = at.filter(i => e(i) < lim)
    }
    return p
  })
}

export interface Light { planes: number[][]; width: number; height: number }

/** Reads the light and its colour from a white sheet around the tile. Null when the background is not white. */
export function readLight(im: Pixels, quad: Quad): Light | null {
  const { data, width: w, height: h } = im, cx = quad.reduce((s, p) => s + p[0], 0) / 4, cy = quad.reduce((s, p) => s + p[1], 0) / 4
  const wide = ordered(quad.map(([x, y]) => [cx + (x - cx) * 1.06, cy + (y - cy) * 1.06] as Point)), at: number[] = []
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (wide.some((p, i) => cross(p, wide[(i + 1) % 4]!, [x, y]) < 0)) at.push(y * w + x)
  if (at.length < 200) return null
  let good = 0
  for (const i of at) { const r = data[i * 4]!, g = data[i * 4 + 1]!, b = data[i * 4 + 2]!, hi = Math.max(r, g, b); if (hi > 120 && (hi - Math.min(r, g, b)) / hi < .26) good++ }
  if (good / at.length < .75) return null
  const planes = fitPlanes(im, at)
  const mid = planes.map(p => p[0]! + p[1]! / 2 + p[2]! / 2)
  return mid.every(v => v > 100) ? { planes, width: w, height: h } : null
}

/** Cuts the tile out, squares it, and evens the light when it is known. */
export function straighten(im: Pixels, quad: Quad, w: number, h: number, light: Light | null): Pixels {
  const map = homography(quad), out = new Uint8ClampedArray(w * h * 4), { data, width: W, height: H } = im, m = .004
  const lin = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2)
  const samples = Math.max(1, Math.min(4, Math.round(Math.sqrt(quadArea(quad) / (w * h)))))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const s = [0, 0, 0]
    for (let j = 0; j < samples; j++) for (let i = 0; i < samples; i++) {
      const [px, py] = map(m + (1 - 2 * m) * (x + (i + .5) / samples) / w, m + (1 - 2 * m) * (y + (j + .5) / samples) / h)
      const fx = Math.max(0, Math.min(W - 1.001, px - .5)), fy = Math.max(0, Math.min(H - 1.001, py - .5)), x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, k = (y0 * W + x0) * 4
      for (let c = 0; c < 3; c++) s[c]! += (lin[data[k + c]!]! * (1 - tx) + lin[data[k + 4 + c]!]! * tx) * (1 - ty) + (lin[data[k + W * 4 + c]!]! * (1 - tx) + lin[data[k + W * 4 + 4 + c]!]! * tx) * ty
    }
    const o = (y * w + x) * 4, [cx, cy] = light ? map((x + .5) / w, (y + .5) / h) : [0, 0]
    for (let c = 0; c < 3; c++) {
      let v = s[c]! / samples ** 2
      if (light) { const p = light.planes[c]!, l = p[0]! + p[1]! * cx / W + p[2]! * cy / H; v *= .84 / (Math.max(60, l) / 255) ** 2.2 }   // paper reflects about 84 %
      out[o + c] = 255 * Math.min(1, v) ** (1 / 2.2)
    }
    out[o + 3] = 255
  }
  return { data: out, width: w, height: h }
}

/** Reads a file with its rotation applied, no larger than `max` on its long side. */
export async function readPhoto(file: Blob, max: number): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file)
  try {
    const im = new Image(); im.src = url
    await im.decode().catch(() => { throw new Error('Cette image ne s’ouvre pas. Prenez-la en JPEG.') })
    const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas')
    c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k)
    c.getContext('2d', { willReadFrequently: true })!.drawImage(im, 0, 0, c.width, c.height)
    return c
  } finally { URL.revokeObjectURL(url) }
}

/** A logo small enough to travel with the catalogue. */
export async function readLogo(file: Blob): Promise<string> {
  for (const max of [480, 240]) { const s = (await readPhoto(file, max)).toDataURL('image/webp', .9); if (s.length <= LOGO_MAX) return s }
  throw new Error('Ce logo est trop lourd.')
}

export function shrink(c: HTMLCanvasElement, max: number): Pixels {
  const k = Math.min(1, max / Math.max(c.width, c.height)), s = document.createElement('canvas')
  s.width = Math.round(c.width * k); s.height = Math.round(c.height * k)
  const x = s.getContext('2d', { willReadFrequently: true })!; x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, s.width, s.height)
  return x.getImageData(0, 0, s.width, s.height)
}
