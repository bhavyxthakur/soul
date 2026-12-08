import * as THREE from 'three';
import { radialTexture } from '../world/geometry.js';
import { bloodTexture } from '../world/textures.js';

// Impact effects driven by simulation events: sparks, blood spray and mist, blood pooling
// on the flagstones, a brief flash of light. Purely visual — never touches gameplay state.

class ParticlePool {
  constructor(scene, count, { color, size, blending, gravity, drag, opacity = 1 }) {
    this.count = count;
    this.gravity = gravity;
    this.drag = drag;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.next = 0;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo = geo;
    this.points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        color,
        size,
        map: radialTexture([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.8)'], [1, 'rgba(255,255,255,0)']]),
        transparent: true,
        opacity,
        depthWrite: false,
        blending,
      }),
    );
    this.points.frustumCulled = false;
    this.pos.fill(-999);
    scene.add(this.points);
  }

  burst(origin, dir, n, speed, spread, life) {
    for (let k = 0; k < n; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.count;
      this.pos[i * 3] = origin.x;
      this.pos[i * 3 + 1] = origin.y;
      this.pos[i * 3 + 2] = origin.z;
      const s = speed * (0.4 + Math.random() * 0.8);
      this.vel[i * 3] = (dir.x + (Math.random() - 0.5) * spread) * s;
      this.vel[i * 3 + 1] = (dir.y + Math.random() * spread * 0.8) * s;
      this.vel[i * 3 + 2] = (dir.z + (Math.random() - 0.5) * spread) * s;
      this.life[i] = life * (0.6 + Math.random() * 0.6);
    }
  }

  update(dt) {
    const damp = Math.exp(-this.drag * dt);
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.pos[i * 3 + 1] = -999;
        continue;
      }
      this.vel[i * 3] *= damp;
      this.vel[i * 3 + 2] *= damp;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * damp - this.gravity * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] = Math.max(0.02, this.pos[i * 3 + 1] + this.vel[i * 3 + 1] * dt);
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}

/** Blood pooling on the floor: a ring of reusable decals that spread in, then slowly fade. */
class BloodDecals {
  constructor(scene, max = 48) {
    const textures = [bloodTexture(3), bloodTexture(8), bloodTexture(21), bloodTexture(34)];
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.items = [];
    this.pending = [];
    this.next = 0;
    for (let i = 0; i < max; i++) {
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({
          map: textures[i % textures.length], color: 0xd08080, transparent: true, opacity: 0, depthWrite: false,
          roughness: 0.18, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
        }),
      );
      mesh.visible = false;
      mesh.receiveShadow = true;
      mesh.renderOrder = 1;
      scene.add(mesh);
      this.items.push({ mesh, age: 0, size: 1 });
    }
  }

  /** Queue a stain to appear after `delay` s (when the spray lands). */
  spawn(x, z, size, delay) {
    this.pending.push({ x, z, size, delay });
  }

  update(dt) {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i];
      p.delay -= dt;
      if (p.delay > 0) continue;
      this.pending.splice(i, 1);
      const it = this.items[this.next];
      this.next = (this.next + 1) % this.items.length;
      it.age = 0;
      it.size = p.size;
      it.mesh.position.set(p.x, 0.004 + this.next * 0.0002, p.z);
      it.mesh.rotation.y = Math.random() * Math.PI * 2;
      it.mesh.visible = true;
    }
    for (const it of this.items) {
      if (!it.mesh.visible) continue;
      it.age += dt;
      const spread = Math.min(1, it.age / 0.35);
      it.mesh.scale.setScalar(it.size * (0.55 + 0.45 * Math.sqrt(spread)));
      const fade = it.age < 40 ? 1 : Math.max(0, 1 - (it.age - 40) / 15);
      it.mesh.material.opacity = 0.9 * Math.min(1, it.age / 0.15) * fade;
      if (fade <= 0) it.mesh.visible = false;
    }
  }

  dispose() {
    for (const it of this.items) it.mesh.removeFromParent();
  }
}

const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();

export class Vfx {
  constructor(scene) {
    this.sparks = new ParticlePool(scene, 500, {
      color: 0xffb060, size: 0.06, blending: THREE.AdditiveBlending, gravity: 9, drag: 2.5,
    });
    this.blood = new ParticlePool(scene, 700, {
      color: 0x5e0507, size: 0.1, blending: THREE.NormalBlending, gravity: 11, drag: 1.5,
    });
    this.mist = new ParticlePool(scene, 200, {
      color: 0x420306, size: 0.45, blending: THREE.NormalBlending, gravity: 0.6, drag: 5, opacity: 0.45,
    });
    this.decals = new BloodDecals(scene);
    this.flash = new THREE.PointLight(0xffc890, 0, 6, 2);
    scene.add(this.flash);
    this.flashTime = 0;
  }

  /** Impact at chest height on the defender, spraying away from the attacker. */
  hit(event, attackerPos) {
    _origin.set(event.defX, 1.15, event.defZ);
    _dir.set(event.defX - attackerPos.x, 0.35, event.defZ - attackerPos.z).normalize();
    _origin.addScaledVector(_dir, -0.25); // on the attacker-facing side of the body
    const scale = event.heavy ? 1.6 : 1;
    this.sparks.burst(_origin, _dir, Math.round(22 * scale), 5 * scale, 1.6, 0.35);
    this.blood.burst(_origin, _dir, Math.round(42 * scale), 3.4 * scale, 1.2, 0.9);
    this.mist.burst(_origin, _dir, Math.round(10 * scale), 1.6 * scale, 1.4, 0.4);
    // Where the spray lands.
    const n = event.heavy ? 3 : 2;
    for (let k = 0; k < n; k++) {
      const d = 0.35 + Math.random() * (event.heavy ? 1.6 : 1.1);
      const side = (Math.random() - 0.5) * 0.9;
      this.decals.spawn(
        event.defX + _dir.x * d - _dir.z * side,
        event.defZ + _dir.z * d + _dir.x * side,
        (event.heavy ? 0.7 : 0.45) + Math.random() * 0.4,
        0.25 + d * 0.15,
      );
    }
    this.flash.position.copy(_origin);
    this.flashTime = 0.1;
    this.flashPeak = event.heavy ? 40 : 22;
  }

  /**
   * Blade meets guard: sparks only, no blood.
   * kind 'block' (small), 'deflect' (bright clang), 'guardBreak' (big burst).
   */
  guard(event, attackerPos, kind) {
    _dir.set(attackerPos.x - event.defX, 0.5, attackerPos.z - event.defZ).normalize(); // sparks fly back at the attacker
    _origin.set(event.defX, 1.25, event.defZ).addScaledVector(_dir, 0.45);
    const s = kind === 'deflect' ? 2.2 : kind === 'guardBreak' ? 1.8 : 1;
    this.sparks.burst(_origin, _dir, Math.round(26 * s), 4.5 * Math.sqrt(s), kind === 'deflect' ? 2.4 : 1.8, 0.3 + 0.1 * s);
    this.flash.position.copy(_origin);
    this.flashTime = 0.1;
    this.flashPeak = kind === 'deflect' ? 70 : kind === 'guardBreak' ? 45 : 16;
  }

  /** Finisher wind-up: golden embers swirl up around the attacker. */
  aura(pos) {
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      _origin.set(pos.x + Math.sin(a) * 0.55, 0.2, pos.z + Math.cos(a) * 0.55);
      _dir.set(Math.sin(a) * 0.25, 1, Math.cos(a) * 0.25).normalize();
      this.sparks.burst(_origin, _dir, 7, 3.2, 0.5, 0.7);
    }
    this.flash.position.set(pos.x, 1.2, pos.z);
    this.flashTime = 0.1;
    this.flashPeak = 30;
  }

  dispose() {
    for (const o of [this.sparks.points, this.blood.points, this.mist.points, this.flash]) o.removeFromParent();
    this.decals.dispose();
  }

  update(dt) {
    this.sparks.update(dt);
    this.blood.update(dt);
    this.mist.update(dt);
    this.decals.update(dt);
    this.flashTime = Math.max(0, this.flashTime - dt);
    this.flash.intensity = (this.flashTime / 0.1) * (this.flashPeak ?? 0);
  }
}
