import * as THREE from 'three';

// Small geometry / texture helpers shared by the arena and effects.

/**
 * Chunky flagstone: an annular sector (r0…r1, angles a0…a1 around +Y) extruded `height`
 * with a one-step bevel, top face at y = 0. Flat-shaded materials give it the faceted look.
 */
export function sectorGeometry(r0, r1, a0, a1, height, bevel = 0.03) {
  const shape = new THREE.Shape();
  const steps = Math.max(2, Math.ceil(((a1 - a0) * r1) / 0.45));
  const at = (r, a) => [Math.cos(a) * r, Math.sin(a) * r];
  shape.moveTo(...at(r0, a0));
  for (let i = 0; i <= steps; i++) shape.lineTo(...at(r1, a0 + ((a1 - a0) * i) / steps));
  for (let i = steps; i >= 0; i--) shape.lineTo(...at(r0, a0 + ((a1 - a0) * i) / steps));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  });
  g.rotateX(-Math.PI / 2); // extrusion (+Z) → up (+Y)
  g.translate(0, -height - bevel, 0);
  g.computeVertexNormals();
  return g;
}

/** Soft radial gradient texture for glows, fire, mist and the moon. */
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
