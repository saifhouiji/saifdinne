import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findTile, homography, quadArea, readLight, straighten, type Pixels, type Point, type Quad } from '../web/src/tile-photo.ts'

type Paint = (u: number, v: number) => number[]
const W = 400, H = 300

/** Draws a tile in perspective on a table, lit unevenly, with a little noise. */
function photo(quad: Quad, tile: Paint, table: number[]): Pixels {
  const data = new Uint8ClampedArray(W * H * 4), map = homography(quad), hit = new Map<number, number[]>()
  for (let j = 0; j < 900; j++) for (let i = 0; i < 900; i++) { const u = (i + .5) / 900, v = (j + .5) / 900, [x, y] = map(u, v); hit.set(Math.floor(y) * W + Math.floor(x), tile(u, v)) }
  let seed = 1
  for (let i = 0; i < W * H; i++) {
    const c = hit.get(i) ?? table, k = 1 - .3 * (i % W) / W
    for (let q = 0; q < 3; q++) { seed = seed * 16807 % 2147483647; data[i * 4 + q] = c[q]! * k + seed % 7 - 3 }
    data[i * 4 + 3] = 255
  }
  return { data, width: W, height: H }
}
const near = (a: Quad, b: Quad, by: number) => a.forEach((p, i) => assert.ok(Math.hypot(p[0] - b[i]![0], p[1] - b[i]![1]) < by, `corner ${i}: ${p} instead of ${b[i]}`))
const QUAD: Quad = [[110, 60], [290, 72], [275, 240], [98, 225]]

test('finds the corners of a dark, a patterned and a pale tile', () => {
  const blue: Paint = () => [30, 80, 150], star: Paint = (u, v) => Math.hypot(u - .5, v - .5) < .4 ? [40, 110, 70] : [225, 205, 170], ivory: Paint = () => [222, 212, 190]
  for (const [paint, table] of [[blue, [240, 238, 232]], [star, [240, 240, 238]], [ivory, [240, 240, 238]], [ivory, [110, 75, 50]]] as [Paint, number[]][]) {
    const r = findTile(photo(QUAD, paint, table)); assert.ok(r.sure); near(r.quad, QUAD, 3)
  }
})

test('says so when it cannot find a tile', () => {
  const r = findTile(photo(QUAD, () => [240, 240, 240], [240, 240, 240]))
  assert.equal(r.sure, false); assert.ok(quadArea(r.quad) > 0)
})

test('straightens the tile the right way up and evens the light on white paper', () => {
  const half: Paint = u => u < .5 ? [160, 60, 50] : [50, 60, 160], im = photo(QUAD, half, [238, 236, 230])
  const light = readLight(im, QUAD); assert.ok(light)
  const out = straighten(im, QUAD, 64, 64, light), at = (x: number, y: number) => [...out.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3)]
  const [r1, , b1] = at(12, 32), [r2, , b2] = at(52, 32)
  assert.ok(r1! > b1! + 60, 'red stays on the left'); assert.ok(b2! > r2! + 60, 'blue stays on the right')
  assert.ok(Math.abs(r1! - b2!) < 16, `both halves are equally bright: ${r1} and ${b2}`)
  assert.equal(readLight(photo(QUAD, half, [110, 75, 50]), QUAD), null)
})

test('the projective map hits the four corners', () => {
  const f = homography(QUAD); near([f(0, 0), f(1, 0), f(1, 1), f(0, 1)] as Quad, QUAD, 1e-6)
  const p: Point = f(.5, .5); assert.ok(p[0] > 150 && p[0] < 240)
})
