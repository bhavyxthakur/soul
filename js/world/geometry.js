import * as THREE from 'three';

// Geometry helpers that scale UVs to world size, so a texture keeps a
// constant real-world tile size (in metres) on any shape.

export function boxWorldUV(w, h, d, tile = 2) {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  // Face order: +x, -x, +y, -y, +z, -z (4 vertices each).
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, (uv.getX(i) * dims[f][0]) / tile, (uv.getY(i) * dims[f][1]) / tile);
    }
  }
  return g;
}

export function cylinderWorldUV(rTop, rBottom, h, segments = 16, tile = 2) {
  const g = new THREE.CylinderGeometry(rTop, rBottom, h, segments, 1);
  const uv = g.attributes.uv;
  const circumference = 2 * Math.PI * Math.max(rTop, rBottom);
  const sideVerts = (segments + 1) * 2; // side vertices come first
  for (let i = 0; i < sideVerts; i++) {
    uv.setXY(i, (uv.getX(i) * circumference) / tile, (uv.getY(i) * h) / tile);
  }
  return g;
}

export function scaleUV(geometry, su, sv = su) {
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return geometry;
}

/** Soft radial gradient texture for glows, fire and mist. */
export function radialTexture(stops) {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [t, color] of stops) grad.addColorStop(t, color);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
