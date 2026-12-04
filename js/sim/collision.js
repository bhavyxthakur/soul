// 2D (XZ-plane) collision: circular arena boundary + circular pillars.
// Cheap, deterministic and identical on every machine.

import { len } from '../core/math.js';

export class ArenaCollision {
  constructor(layout) {
    this.boundaryRadius = layout.boundaryRadius;
    this.circles = [...layout.pillars, ...layout.debris].map((p) => ({ x: p.x, z: p.z, r: p.radius }));
  }

  /** Push a body (x, z, vx, vz) out of obstacles and strip velocity into them. */
  resolve(body, radius) {
    for (const c of this.circles) {
      const dx = body.x - c.x;
      const dz = body.z - c.z;
      const dist = len(dx, dz);
      const min = c.r + radius;
      if (dist < min && dist > 1e-6) {
        const nx = dx / dist;
        const nz = dz / dist;
        body.x = c.x + nx * min;
        body.z = c.z + nz * min;
        removeInward(body, nx, nz);
      }
    }

    const dist = len(body.x, body.z);
    const max = this.boundaryRadius - radius;
    if (dist > max) {
      const nx = -body.x / dist; // normal points back toward the center
      const nz = -body.z / dist;
      body.x = -nx * max;
      body.z = -nz * max;
      removeInward(body, nx, nz);
      // Obstacles touching the wall (fallen-pillar debris): the clamp can push the body back
      // into one. Put it on the wall at the nearest spot that is clear of that obstacle.
      for (const c of this.circles) {
        const min = c.r + radius;
        if (len(body.x - c.x, body.z - c.z) >= min - 1e-9) continue;
        const p = wallPointClearOf(c, min, max, body);
        if (!p) continue;
        body.x = p.x;
        body.z = p.z;
        body.vx = body.vz = 0;
      }
    }
  }
}

/** Point on the circle |p| = R at distance `min` from c, on the body's side (circle–circle intersection). */
function wallPointClearOf(c, min, R, body) {
  const d = len(c.x, c.z);
  if (d < 1e-9 || d + min < R || Math.abs(R - min) > d) return null;
  const a = (R * R - min * min + d * d) / (2 * d); // distance from origin along origin→c
  const h = Math.sqrt(Math.max(0, R * R - a * a));
  const ux = c.x / d;
  const uz = c.z / d;
  const mx = ux * a;
  const mz = uz * a;
  const p1 = { x: mx - uz * h, z: mz + ux * h };
  const p2 = { x: mx + uz * h, z: mz - ux * h };
  const d1 = (p1.x - body.x) ** 2 + (p1.z - body.z) ** 2;
  const d2 = (p2.x - body.x) ** 2 + (p2.z - body.z) ** 2;
  return d1 <= d2 ? p1 : p2;
}

/** Remove the velocity component going against surface normal (nx, nz) so bodies slide. */
function removeInward(body, nx, nz) {
  const vn = body.vx * nx + body.vz * nz;
  if (vn < 0) {
    body.vx -= vn * nx;
    body.vz -= vn * nz;
  }
}
