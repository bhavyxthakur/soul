import * as THREE from 'three';

// Ribbon that follows the blade (base → tip) while the attack is in its active
// frames, then fades out. Additive blending: black = transparent.

const MAX_POINTS = 40;
const LIFETIME = 0.14; // seconds a sample stays visible

export class WeaponTrail {
  constructor(scene, color = 0xffd9a0) {
    this.color = new THREE.Color(color);
    this.samples = []; // { base: Vector3, tip: Vector3, age }
    this.pool = [];    // recycled samples (no per-frame allocation)
    this.positions = new Float32Array(MAX_POINTS * 2 * 3);
    this.colors = new Float32Array(MAX_POINTS * 2 * 3);

    const indices = [];
    for (let i = 0; i < MAX_POINTS - 1; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setIndex(indices);

    this.mesh = new THREE.Mesh(
      this.geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  setColor(color) {
    this.color.setHex(color);
  }

  update(dt, emitting, baseWorld, tipWorld) {
    for (const s of this.samples) s.age += dt;
    while (this.samples.length && this.samples[0].age > LIFETIME) this.pool.push(this.samples.shift());
    if (emitting) {
      const s = this.pool.pop() ?? { base: new THREE.Vector3(), tip: new THREE.Vector3(), age: 0 };
      s.base.copy(baseWorld);
      s.tip.copy(tipWorld);
      s.age = 0;
      this.samples.push(s);
      if (this.samples.length > MAX_POINTS) this.pool.push(this.samples.shift());
    }

    const n = this.samples.length;
    for (let i = 0; i < MAX_POINTS; i++) {
      const s = this.samples[Math.min(i, n - 1)];
      const o = i * 6;
      if (!s) {
        this.positions.fill(0, o, o + 6);
        this.colors.fill(0, o, o + 6);
        continue;
      }
      s.base.toArray(this.positions, o);
      s.tip.toArray(this.positions, o + 3);
      const fade = i < n ? 1 - s.age / LIFETIME : 0;
      // Base of the blade fainter than the tip.
      this.colors[o] = this.color.r * fade * 0.25;
      this.colors[o + 1] = this.color.g * fade * 0.25;
      this.colors[o + 2] = this.color.b * fade * 0.25;
      this.colors[o + 3] = this.color.r * fade;
      this.colors[o + 4] = this.color.g * fade;
      this.colors[o + 5] = this.color.b * fade;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.mesh.visible = n > 1;
  }
}
