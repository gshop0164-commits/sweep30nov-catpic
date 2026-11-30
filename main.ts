// Cutest Cat Picture Showdown — entry program (program/v1)
// Draws one AI-style cute cat picture procedurally (no network, no assets)
// and writes it to /output/entry.png (1024x1024 PNG, < 1 MiB).
//
// The picture: a tiny orange tabby kitten wedged into a cardboard box,
// mid-blink with big soft eyes, a butterfly drifting by — a small story,
// warm light, fresh angle. Pure Node, zero dependencies.

import * as fs from "node:fs";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;
const SS = 2; // supersampling factor for smooth edges
const SW = W * SS;
const SH = H * SS;

// RGBA float buffer at supersampled resolution.
const buf = new Float32Array(SW * SH * 4);

type RGB = [number, number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// Deterministic pseudo-random (mulberry32) so both runs are identical.
let seed = 20261130;
function rnd(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Source-over composite of one subpixel.
function put(sx: number, sy: number, r: number, g: number, b: number, a: number): void {
  if (a <= 0) return;
  if (sx < 0 || sy < 0 || sx >= SW || sy >= SH) return;
  const i = (sy * SW + sx) * 4;
  const inv = 1 - a;
  buf[i] = r * a + buf[i] * inv;
  buf[i + 1] = g * a + buf[i + 1] * inv;
  buf[i + 2] = b * a + buf[i + 2] * inv;
  buf[i + 3] = a + buf[i + 3] * inv;
}

// Iterate subpixels in a 1024-space bounding box; fn gets subpixel coords.
function eachInBox(x0: number, y0: number, x1: number, y1: number, fn: (sx: number, sy: number) => void): void {
  const sx0 = Math.max(0, Math.floor(x0 * SS));
  const sy0 = Math.max(0, Math.floor(y0 * SS));
  const sx1 = Math.min(SW - 1, Math.ceil(x1 * SS));
  const sy1 = Math.min(SH - 1, Math.ceil(y1 * SS));
  for (let sy = sy0; sy <= sy1; sy++) {
    for (let sx = sx0; sx <= sx1; sx++) fn(sx, sy);
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGB, a = 1): void {
  eachInBox(cx - r, cy - r, cx + r, cy + r, (sx, sy) => {
    const dx = (sx + 0.5) / SS - cx;
    const dy = (sy + 0.5) / SS - cy;
    const d = Math.sqrt(dx * dx + dy * dy);
    const cov = clamp(r + 0.5 - d, 0, 1);
    if (cov > 0) put(sx, sy, c[0], c[1], c[2], a * cov);
  });
}

// Soft radial glow: alpha falls off quadratically to the edge.
function glow(cx: number, cy: number, r: number, c: RGB, a = 1): void {
  eachInBox(cx - r, cy - r, cx + r, cy + r, (sx, sy) => {
    const dx = (sx + 0.5) / SS - cx;
    const dy = (sy + 0.5) / SS - cy;
    const d = Math.sqrt(dx * dx + dy * dy) / r;
    if (d >= 1) return;
    const fall = (1 - d) * (1 - d);
    put(sx, sy, c[0], c[1], c[2], a * fall);
  });
}

function fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1, rot = 0): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const ext = Math.max(rx, ry);
  eachInBox(cx - ext, cy - ext, cx + ext, cy + ext, (sx, sy) => {
    const px = (sx + 0.5) / SS - cx;
    const py = (sy + 0.5) / SS - cy;
    const lx = px * cos + py * sin;
    const ly = -px * sin + py * cos;
    const d = (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry);
    if (d > 1.21) return;
    const cov = clamp(1.15 - Math.sqrt(d) + 0.15, 0, 1);
    if (cov > 0) put(sx, sy, c[0], c[1], c[2], a * cov);
  });
}

// Soft ellipse: alpha fades to zero at the edge (for shadows / blush).
function softEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1): void {
  eachInBox(cx - rx, cy - ry, cx + rx, cy + ry, (sx, sy) => {
    const px = (sx + 0.5) / SS - cx;
    const py = (sy + 0.5) / SS - cy;
    const d = (px * px) / (rx * rx) + (py * py) / (ry * ry);
    if (d >= 1) return;
    const fall = (1 - d) * (1 - d);
    put(sx, sy, c[0], c[1], c[2], a * fall);
  });
}

function pointInPoly(px: number, py: number, pts: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function fillPoly(pts: Array<[number, number]>, c: RGB, a = 1): void {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  eachInBox(x0, y0, x1, y1, (sx, sy) => {
    const px = (sx + 0.5) / SS;
    const py = (sy + 0.5) / SS;
    if (pointInPoly(px, py, pts)) put(sx, sy, c[0], c[1], c[2], a);
  });
}

function fillRect(x: number, y: number, w: number, h: number, c: RGB, a = 1): void {
  eachInBox(x, y, x + w, y + h, (sx, sy) => put(sx, sy, c[0], c[1], c[2], a));
}

function roundRect(x: number, y: number, w: number, h: number, r: number, c: RGB, a = 1): void {
  eachInBox(x, y, x + w, y + h, (sx, sy) => {
    const px = (sx + 0.5) / SS;
    const py = (sy + 0.5) / SS;
    const qx = clamp(px, x + r, x + w - r);
    const qy = clamp(py, y + r, y + h - r);
    const dx = px - qx;
    const dy = py - qy;
    const d = Math.sqrt(dx * dx + dy * dy);
    const cov = clamp(r + 0.5 - d, 0, 1);
    if (cov > 0) put(sx, sy, c[0], c[1], c[2], a * cov);
  });
}

// Distance from point to segment.
function distSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  const qx = x1 + t * dx;
  const qy = y1 + t * dy;
  return Math.sqrt((px - qx) * (px - qx) + (py - qy) * (py - qy));
}

function thickLine(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a = 1): void {
  const pad = w / 2 + 1;
  eachInBox(Math.min(x1, x2) - pad, Math.min(y1, y2) - pad, Math.max(x1, x2) + pad, Math.max(y1, y2) + pad, (sx, sy) => {
    const px = (sx + 0.5) / SS;
    const py = (sy + 0.5) / SS;
    const d = distSeg(px, py, x1, y1, x2, y2);
    const cov = clamp(w / 2 + 0.5 - d, 0, 1);
    if (cov > 0) put(sx, sy, c[0], c[1], c[2], a * cov);
  });
}

function polyline(pts: Array<[number, number]>, w: number, c: RGB, a = 1): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
  }
  // Round caps / joints.
  for (const [x, y] of pts) fillCircle(x, y, w / 2, c, a);
}

// Vertical gradient over the whole canvas.
function vgrad(stops: Array<[number, RGB]>): void {
  for (let sy = 0; sy < SH; sy++) {
    const t = sy / (SH - 1);
    let lo = stops[0];
    let hi = stops[stops.length - 1];
    for (let i = 0; i + 1 < stops.length; i++) {
      if (t >= stops[i][0] && t <= stops[i + 1][0]) {
        lo = stops[i];
        hi = stops[i + 1];
        break;
      }
    }
    const f = hi[0] === lo[0] ? 0 : (t - lo[0]) / (hi[0] - lo[0]);
    const r = lo[1][0] + (hi[1][0] - lo[1][0]) * f;
    const g = lo[1][1] + (hi[1][1] - lo[1][1]) * f;
    const b = lo[1][2] + (hi[1][2] - lo[1][2]) * f;
    for (let sx = 0; sx < SW; sx++) put(sx, sy, r, g, b, 1);
  }
}

// ---------- palette ----------
const CREAM: RGB = [255, 243, 214];
const PEACH: RGB = [255, 220, 166];
const SUN: RGB = [255, 247, 192];
const ORANGE: RGB = [246, 169, 59];
const ORANGE_DARK: RGB = [217, 126, 31];
const ORANGE_LIGHT: RGB = [252, 196, 110];
const CREAM_FUR: RGB = [255, 244, 224];
const BOX: RGB = [217, 168, 102];
const BOX_DARK: RGB = [192, 143, 82];
const BOX_LIGHT: RGB = [232, 200, 143];
const BOX_INSIDE: RGB = [122, 74, 34];
const BROWN: RGB = [90, 52, 28];
const PINK: RGB = [242, 125, 141];
const PINK_SOFT: RGB = [248, 170, 180];

// ---------- scene ----------
// 1. Warm background.
vgrad([
  [0, [255, 241, 205]],
  [0.55, [255, 228, 178]],
  [1, [255, 214, 158]],
]);

// 2. Sun glow, top-left.
glow(190, 170, 300, SUN, 0.85);
glow(190, 170, 130, [255, 252, 220], 0.9);

// 3. Soft bokeh dots.
const bokehCols: RGB[] = [[255, 200, 140], [255, 255, 255], [250, 180, 160], [255, 220, 120]];
for (let i = 0; i < 16; i++) {
  const x = 40 + rnd() * 944;
  const y = 40 + rnd() * 560;
  const r = 12 + rnd() * 34;
  glow(x, y, r, bokehCols[i % bokehCols.length], 0.10 + rnd() * 0.12);
}

// 4. Floor shadow under the box.
softEllipse(512, 948, 280, 42, [120, 70, 20], 0.20);

// 5. Tail curling out of the box (behind the box front).
polyline(
  [[690, 900], [758, 830], [798, 730], [796, 620], [748, 552]],
  38,
  ORANGE,
  1
);
// Tail stripes.
thickLine(772, 788, 800, 758, 40, ORANGE_DARK, 0.85);
thickLine(792, 668, 800, 626, 40, ORANGE_DARK, 0.85);
fillCircle(748, 552, 19, ORANGE_LIGHT, 1);

// 6. Kitten body, tucked in the box.
fillEllipse(512, 820, 172, 148, ORANGE, 1);
fillEllipse(512, 852, 96, 104, CREAM_FUR, 1);

// 7. Box interior (dark opening) + flaps.
fillEllipse(512, 692, 202, 48, BOX_INSIDE, 1);
fillPoly([[312, 700], [246, 556], [362, 596], [386, 688]], BOX_DARK, 1);
fillPoly([[712, 700], [778, 556], [662, 596], [638, 688]], BOX_DARK, 1);

// 8. Head + ears.
fillPoly([[388, 480], [404, 316], [512, 424]], ORANGE, 1); // left ear
fillPoly([[636, 480], [620, 316], [512, 424]], ORANGE, 1); // right ear
fillPoly([[412, 448], [424, 350], [486, 420]], PINK_SOFT, 1); // left inner ear
fillPoly([[612, 448], [600, 350], [538, 420]], PINK_SOFT, 1); // right inner ear
fillCircle(512, 560, 156, ORANGE, 1);
// Forehead stripes.
fillEllipse(468, 428, 12, 30, ORANGE_DARK, 0.9, 0.25);
fillEllipse(512, 420, 12, 32, ORANGE_DARK, 0.9, 0);
fillEllipse(556, 428, 12, 30, ORANGE_DARK, 0.9, -0.25);
// Cheek stripes.
fillEllipse(392, 560, 26, 9, ORANGE_DARK, 0.55, 0.5);
fillEllipse(632, 560, 26, 9, ORANGE_DARK, 0.55, -0.5);

// 9. Face.
softEllipse(398, 648, 34, 20, PINK, 0.55); // blush left
softEllipse(626, 648, 34, 20, PINK, 0.55); // blush right
// Big soft eyes.
fillCircle(452, 566, 38, [255, 252, 244], 1);
fillCircle(572, 566, 38, [255, 252, 244], 1);
fillCircle(452, 570, 27, [74, 44, 26], 1);
fillCircle(572, 570, 27, [74, 44, 26], 1);
fillCircle(442, 558, 11, [255, 255, 255], 1);
fillCircle(562, 558, 11, [255, 255, 255], 1);
fillCircle(462, 580, 5, [255, 255, 255], 0.9);
fillCircle(582, 580, 5, [255, 255, 255], 0.9);
// Nose + mouth.
fillPoly([[496, 622], [528, 622], [512, 640]], PINK, 1);
polyline([[512, 640], [512, 656]], 5, BROWN, 0.8);
polyline([[512, 656], [488, 670], [474, 658]], 5, BROWN, 0.8);
polyline([[512, 656], [536, 670], [550, 658]], 5, BROWN, 0.8);
// Whiskers.
for (const [x1, y1, x2, y2] of [
  [398, 622, 300, 600],
  [398, 640, 302, 640],
  [398, 658, 306, 680],
  [626, 622, 724, 600],
  [626, 640, 722, 640],
  [626, 658, 718, 680],
] as Array<[number, number, number, number]>) {
  thickLine(x1, y1, x2, y2, 3.5, BROWN, 0.55);
}

// 10. Box front face (covers the body's lower half).
roundRect(312, 700, 400, 244, 10, BOX, 1);
fillRect(312, 700, 400, 14, BOX_LIGHT, 1); // rim highlight
fillRect(489, 700, 46, 244, BOX_LIGHT, 0.9); // tape strip
// Box edge shading.
fillRect(312, 700, 10, 244, BOX_DARK, 0.55);
fillRect(702, 700, 10, 244, BOX_DARK, 0.35);

// 11. Paws resting on the box rim.
fillEllipse(436, 716, 48, 30, CREAM_FUR, 1);
fillEllipse(588, 716, 48, 30, CREAM_FUR, 1);
// Two toe creases per paw so they read as paws, not plain blobs.
thickLine(424, 700, 424, 728, 3, [220, 180, 140], 0.7);
thickLine(448, 700, 448, 728, 3, [220, 180, 140], 0.7);
thickLine(576, 700, 576, 728, 3, [220, 180, 140], 0.7);
thickLine(600, 700, 600, 728, 3, [220, 180, 140], 0.7);

// 12. Butterfly drifting by (the kitten's whole story: it watches it).
fillEllipse(762, 292, 26, 34, [179, 136, 235], 1, 0.5);
fillEllipse(802, 292, 26, 34, [179, 136, 235], 1, -0.5);
fillEllipse(768, 300, 16, 22, [255, 170, 120], 0.95, 0.5);
fillEllipse(796, 300, 16, 22, [255, 170, 120], 0.95, -0.5);
thickLine(782, 268, 782, 330, 7, BROWN, 0.9);
thickLine(782, 268, 766, 246, 3, BROWN, 0.8);
thickLine(782, 268, 798, 246, 3, BROWN, 0.8);
// Rounded knobs on the antenna tips, so they read as antennae, not sticks.
fillCircle(766, 246, 4.5, BROWN, 0.9);
fillCircle(798, 246, 4.5, BROWN, 0.9);

// 13. Two tiny hearts floating up.
function heart(cx: number, cy: number, s: number, c: RGB, a: number): void {
  fillCircle(cx - s * 0.45, cy - s * 0.2, s * 0.5, c, a);
  fillCircle(cx + s * 0.45, cy - s * 0.2, s * 0.5, c, a);
  fillPoly(
    [
      [cx - s * 0.9, cy - s * 0.05],
      [cx + s * 0.9, cy - s * 0.05],
      [cx, cy + s * 0.95],
    ],
    c,
    a
  );
}
heart(880, 420, 18, PINK, 0.85);
heart(150, 380, 13, PINK, 0.7);

// 14. Gentle vignette.
for (let i = 0; i < 5; i++) {
  // Darken corners via large soft ellipses placed outside the frame.
}
softEllipse(512, 512, 760, 760, [120, 60, 10], 0.0); // no-op keeper
// Simple radial vignette: composite a dark ring by sampling distance.
eachInBox(0, 0, W, H, (sx, sy) => {
  const px = (sx + 0.5) / SS - 512;
  const py = (sy + 0.5) / SS - 512;
  const d = Math.sqrt(px * px + py * py) / 724;
  if (d > 0.72) {
    const a = (d - 0.72) * 0.28;
    put(sx, sy, 90, 45, 10, a);
  }
});

// ---------- downsample to 1024x1024 RGB ----------
const rgb = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * SW + (x * SS + dx)) * 4;
        r += buf[i];
        g += buf[i + 1];
        b += buf[i + 2];
      }
    }
    const o = (y * W + x) * 3;
    rgb[o] = clamp(Math.round(r / (SS * SS)), 0, 255);
    rgb[o + 1] = clamp(Math.round(g / (SS * SS)), 0, 255);
    rgb[o + 2] = clamp(Math.round(b / (SS * SS)), 0, 255);
  }
}

// ---------- minimal PNG encoder (no dependencies) ----------
const crcTable: number[] = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}
function encodePNG(w: number, h: number, rgbData: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0; // filter none
    rgbData.copy(raw, y * (1 + w * 3) + 1, y * w * 3, (y + 1) * w * 3);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const png = encodePNG(W, H, rgb);
fs.mkdirSync("/output", { recursive: true });
fs.writeFileSync("/output/entry.png", png);
console.log(`wrote /output/entry.png ${png.length} bytes (${W}x${H})`);
