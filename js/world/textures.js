import * as THREE from 'three';
import { mulberry32 } from '../core/math.js';

// Procedural, tileable PBR textures (colour + normal + roughness) generated on a canvas at
// load time: weathered stone, dirt, clouds and blood. No image downloads, full control over
// the palette, and every surface shares the same grim, desaturated look.

/** Tileable fractal value noise sampler over a `size`² grid. */
function fbmField(size, seed, { octaves = 5, base = 4, persistence = 0.5 } = {}) {
  const rand = mulberry32(seed);
  const out = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const cells = base << o;
    const lattice = new Float32Array(cells * cells);
    for (let i = 0; i < lattice.length; i++) lattice[i] = rand();
    const step = size / cells;
    for (let y = 0; y < size; y++) {
      const gy = y / step;
      const y0 = Math.floor(gy) % cells;
      const y1 = (y0 + 1) % cells;
      let ty = gy - Math.floor(gy);
      ty = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const gx = x / step;
        const x0 = Math.floor(gx) % cells;
        const x1 = (x0 + 1) % cells;
        let tx = gx - Math.floor(gx);
        tx = tx * tx * (3 - 2 * tx);
        const a = lattice[y0 * cells + x0] + (lattice[y0 * cells + x1] - lattice[y0 * cells + x0]) * tx;
        const b = lattice[y1 * cells + x0] + (lattice[y1 * cells + x1] - lattice[y1 * cells + x0]) * tx;
        out[y * size + x] += (a + (b - a) * ty) * amp;
      }
    }
    total += amp;
    amp *= persistence;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Carve thin wandering cracks into a height field (wraps around the edges). */
function carveCracks(h, size, rand, count, depth) {
  for (let c = 0; c < count; c++) {
    let x = rand() * size;
    let y = rand() * size;
    let a = rand() * Math.PI * 2;
    const len = size * (0.15 + rand() * 0.35);
    for (let s = 0; s < len; s++) {
      a += (rand() - 0.5) * 0.5;
      x += Math.cos(a);
      y += Math.sin(a);
      for (let k = -1; k <= 1; k++) {
        const px = ((Math.round(x) + k) % size + size) % size;
        const py = ((Math.round(y)) % size + size) % size;
        h[py * size + px] -= depth * (k === 0 ? 1 : 0.4);
      }
    }
  }
}

function toTexture(canvas, srgb, repeat) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.repeat.set(repeat[0], repeat[1]);
  return t;
}

function canvasOf(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

const cache = new Map();

/**
 * Weathered stone / earth texture set.
 * @param o { seed, color: [r,g,b] 0-255, vary, cracks, moss: 0..1, mossColor, rough, normal, size }
 * @returns { map, normalMap, roughnessMap } — clone() a texture to give it its own repeat.
 */
export function surfaceSet(key, o) {
  if (cache.has(key)) return cache.get(key);
  const size = o.size ?? 512;
  const rand = mulberry32(o.seed + 99);
  const h = fbmField(size, o.seed, { octaves: 6, base: o.base ?? 4 });
  const detail = fbmField(size, o.seed + 7, { octaves: 3, base: 32 });
  const mossField = o.moss ? fbmField(size, o.seed + 13, { octaves: 4, base: 3 }) : null;
  for (let i = 0; i < h.length; i++) h[i] = h[i] * 0.75 + detail[i] * 0.25;
  if (o.cracks) carveCracks(h, size, rand, o.cracks, 0.35);

  const col = canvasOf(size);
  const nor = canvasOf(size);
  const rough = canvasOf(size);
  const ci = col.getContext('2d').createImageData(size, size);
  const ni = nor.getContext('2d').createImageData(size, size);
  const ri = rough.getContext('2d').createImageData(size, size);
  const [cr, cg, cb] = o.color;
  const [mr, mg, mb] = o.mossColor ?? [52, 60, 38];
  const vary = o.vary ?? 0.35;
  const strength = o.normal ?? 3;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const v = h[i];
      let k = 1 + (v - 0.5) * 2 * vary;
      if (rand() < 0.02) k *= 0.85 + rand() * 0.3; // grit
      let r = cr * k;
      let g = cg * k;
      let b = cb * k;
      if (mossField) {
        const m = Math.min(1, Math.max(0, (mossField[i] - (1 - o.moss)) * 4)) * (1 - v) * 1.4;
        r += (mr - r) * Math.min(1, m);
        g += (mg - g) * Math.min(1, m);
        b += (mb - b) * Math.min(1, m);
      }
      const p = i * 4;
      ci.data[p] = r;
      ci.data[p + 1] = g;
      ci.data[p + 2] = b;
      ci.data[p + 3] = 255;
      // Normal from the height gradient (wrapping).
      const l = h[y * size + ((x - 1 + size) % size)];
      const rr = h[y * size + ((x + 1) % size)];
      const u = h[((y - 1 + size) % size) * size + x];
      const d = h[((y + 1) % size) * size + x];
      let nx = (l - rr) * strength;
      let ny = (d - u) * strength;
      const nl = Math.hypot(nx, ny, 1);
      ni.data[p] = (nx / nl * 0.5 + 0.5) * 255;
      ni.data[p + 1] = (ny / nl * 0.5 + 0.5) * 255;
      ni.data[p + 2] = (1 / nl * 0.5 + 0.5) * 255;
      ni.data[p + 3] = 255;
      const ro = (o.rough ?? 0.85) + (0.5 - v) * 0.25;
      ri.data[p] = ri.data[p + 1] = ri.data[p + 2] = Math.min(255, Math.max(0, ro * 255));
      ri.data[p + 3] = 255;
    }
  }
  col.getContext('2d').putImageData(ci, 0, 0);
  nor.getContext('2d').putImageData(ni, 0, 0);
  rough.getContext('2d').putImageData(ri, 0, 0);
  const set = { map: toTexture(col, true), normalMap: toTexture(nor, false), roughnessMap: toTexture(rough, false) };
  cache.set(key, set);
  return set;
}

/** MeshStandardMaterial from a surface set; `repeat` tiles it (texture clones share the image). */
export function surfaceMaterial(set, repeat = [1, 1], extra = {}) {
  const t = (tex) => {
    const c = tex.clone();
    c.repeat.set(repeat[0], repeat[1]);
    c.needsUpdate = true;
    return c;
  };
  return new THREE.MeshStandardMaterial({
    map: t(set.map),
    normalMap: t(set.normalMap),
    roughnessMap: t(set.roughnessMap),
    roughness: 1,
    metalness: 0,
    ...extra,
  });
}

/** Soft, ragged cloud puff (alpha), for the overcast sky. */
export function cloudTexture(seed = 5) {
  const size = 256;
  const n = fbmField(size, seed, { octaves: 5, base: 3 });
  const c = canvasOf(size);
  const img = c.getContext('2d').createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - size / 2) / (size / 2);
      const dy = (y - size / 2) / (size / 2);
      const fall = Math.max(0, 1 - Math.hypot(dx, dy * 1.6));
      const a = Math.max(0, n[y * size + x] - 0.42) * 2.6 * fall;
      const p = (y * size + x) * 4;
      const shade = 150 + n[y * size + x] * 105; // lighter crests, as if moonlit from above
      img.data[p] = img.data[p + 1] = shade;
      img.data[p + 2] = shade + 8;
      img.data[p + 3] = Math.min(255, a * 255);
    }
  }
  c.getContext('2d').putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Irregular blood splatter (alpha) for ground decals. */
export function bloodTexture(seed = 3) {
  const size = 128;
  const rand = mulberry32(seed);
  const c = canvasOf(size);
  const ctx = c.getContext('2d');
  const blob = (x, y, r, a) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(70,4,6,${a})`);
    g.addColorStop(0.7, `rgba(55,2,4,${a * 0.9})`);
    g.addColorStop(1, 'rgba(40,0,2,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  blob(64, 64, 30, 0.95);
  for (let i = 0; i < 22; i++) {
    const a = rand() * Math.PI * 2;
    const d = 18 + rand() * 40;
    blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, 2 + rand() * 9, 0.9);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
