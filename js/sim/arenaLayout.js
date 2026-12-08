// Pure data describing the arena. Used by BOTH the simulation (collision)
// and the renderer (visuals), so host and client always agree on geometry.
// No three.js imports here — the simulation must stay renderer-free.

const PILLAR_COUNT = 16;
const PILLAR_RING = 19.5;

export function createArenaLayout() {
  const pillars = [];
  for (let i = 0; i < PILLAR_COUNT; i++) {
    const angle = (i / PILLAR_COUNT) * Math.PI * 2;
    const brazier = i % 4 === 0;
    const broken = i === 11;
    pillars.push({
      index: i,
      angle,
      x: Math.sin(angle) * PILLAR_RING,
      z: Math.cos(angle) * PILLAR_RING,
      radius: brazier ? 0.75 : 0.62, // collision radius (matches plinth footprint)
      height: brazier ? 1.15 : broken ? 3.4 : 7.2,
      brazier,
      broken,
    });
  }

  // Top half of the broken pillar, lying on the floor tangent to the ring.
  const bp = pillars.find((p) => p.broken);
  const fa = bp.angle + 0.11;
  const fr = 21.0;
  const fallen = {
    x: Math.sin(fa) * fr,
    z: Math.cos(fa) * fr,
    angle: fa, // lies along the tangent (cos a, -sin a)
    length: 3.4,
    radius: 0.5,
  };
  // Approximate the lying cylinder with three collision circles.
  const debris = [-1, 0, 1].map((k) => ({
    x: fallen.x + Math.cos(fa) * k * 1.1,
    z: fallen.z - Math.sin(fa) * k * 1.1,
    radius: 0.55,
  }));

  return {
    fallen,
    debris,
    floorRadius: 25.0,
    boundaryRadius: 22.5, // players can't move past this circle
    wallRadius: 23.4,
    wallThickness: 1.3,
    pillars,
    // Gothic arches spanning pairs of tall pillars (11 is the collapsed one).
    arches: [[1, 2], [5, 6], [9, 10], [13, 14]],
    spawns: [
      { x: 0, z: 9, yaw: Math.PI }, // faces -Z (toward center)
      { x: 0, z: -9, yaw: 0 },
    ],
  };
}
