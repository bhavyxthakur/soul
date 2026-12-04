// The InputFrame is everything the simulation needs from a player for one tick.
// It is produced by the local keyboard, the test dummy, or (later) the network.
//
//   moveX, moveY   -1…1 camera-relative stick (x = right, y = forward)
//   camYaw         camera orbit angle (defines what "forward" means)
//   walkToggle     edge: toggle walk
//   dodgeHeld      Space currently held (tap → dodge on release, hold → sprint)
//   dodgePressed   edge: Space went down this tick
//   lockToggle     edge: toggle lock-on
//   lightPressed   edge: light attack
//   heavyPressed   edge: heavy attack
//   heavyHeld      heavy button still held (charging)
//   jumpPressed    edge: jump
//   guardHeld      guard button held (raise / keep guard)
//   guardPressed   edge: guard pressed (opens the perfect-deflect window)

export function neutralInput(camYaw = 0) {
  return {
    moveX: 0,
    moveY: 0,
    camYaw,
    walkToggle: false,
    dodgeHeld: false,
    dodgePressed: false,
    lockToggle: false,
    lightPressed: false,
    heavyPressed: false,
    heavyHeld: false,
    jumpPressed: false,
    guardHeld: false,
    guardPressed: false,
  };
}
