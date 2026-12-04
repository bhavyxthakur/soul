# Soulslike Arena

Browser-based 1v1 soulslike duel. Three.js (loaded from CDN), no build step.

## Run locally
```
python -m http.server 8000
```
Open http://localhost:8000.

## Playing
- **Title screen**: set your name, then pick *Host Duel*, *Join Duel* or *Training*.
- **Host Duel**: choose rounds (Single / Best of 3 / Best of 5) and a weapon → *Create Room*. Share the 6-character room code (Copy button).
- **Join Duel**: enter the code, pick a weapon → *Join*.
- **Lobby**: both players ready up; the host presses *Start Duel*. Changing weapon un-readies you.
- **Training**: fight a dummy offline.
- **Controls**: rebind every action (title screen or pause menu). Two slots per action, any key or mouse button, Shift combos allowed. Saved in the browser.
- In a match, click to capture the mouse; Esc releases it and shows the menu (online duels never pause).

Test online alone by opening the game in two browser windows (host in one, join in the other).

## Networking
Peer-to-peer WebRTC via PeerJS. Room codes use the free public PeerJS broker for the handshake only; game traffic goes directly between players.
Very strict NATs/firewalls may need a TURN server: add it to `CONFIG.net.iceServers` in `js/config.js`.

**Rollback netcode** (fighting-game style, `js/net/rollback.js`): both browsers run the same deterministic simulation and exchange only inputs.
Your own actions respond after a 2-frame (33 ms) input delay; the opponent's input is predicted until it arrives, and a wrong guess is
silently re-simulated. The host sends its state twice a second and the guest adopts it if they ever differ, so the host is authoritative.
If the opponent stops sending (tab hidden, connection trouble) the game waits for them and shows *Waiting for opponent…*.
Tuning: `CONFIG.net` (`inputDelay`, `maxRollback`, …). F3 shows RTT, rollbacks, stalls and corrections.

Test bad connections locally by adding URL parameters to one window: `?lag=100&jitter=30&loss=0.05`
(added round-trip ms, random extra ms, packet-loss fraction).

## Sounds
No sounds ship with the game. Put your files in `assets/audio/` and list them in `assets/audio/sounds.json`
(e.g. `["roll.mp3", "hit_katana.ogg"]`); names are in `assets/audio/README.txt`. Listed sounds preload and play on game events.

## Deploy
Static site: push the folder to GitHub and import it in Vercel (framework preset: **Other**, no build command, output directory `.`).

## Controls
Defaults below; all gameplay keys can be changed in **Controls**.

| Key | Action |
|---|---|
| WASD | Move (camera-relative; opponent-relative when locked on) |
| Mouse | Camera |
| Left click | Light attack (press again to combo) |
| Shift + Left click | Heavy attack (hold to charge) |
| Space (tap) | Roll in input direction / backstep with no direction |
| Space (hold while moving) | Sprint |
| Q / Middle mouse | Lock-on toggle |
| C | Toggle walk |
| 1 / 2 | Training only: equip greatsword / katana |
| M | Training only: cycle the dummy's weapon |
| N | Training only: cycle dummy behaviour: idle → strafe → roll → attack |
| F3 | Debug overlay: blue = i-frames, gold = hyper armor, red sector = live hitbox |
| Esc | Release mouse / menu |

## Balance
Weapon stats live in `js/sim/weapons.js`. After changing them run:
```
node tools/balance.mjs
```
It reports frame advantage, true combos, whiff/roll punish windows, trades and DPS.

## Structure
```
index.html            entry + import map
css/style.css
js/main.js            bootstrap, renderer, menu ↔ match flow
js/config.js          ALL tuning values
js/core/              input, key bindings, asset loading, math, events
js/sim/               renderer-free deterministic game logic + snapshots
js/game/session.js    one match: world, fighters, camera, HUD
js/net/               PeerJS link, lobby protocol, rollback netcode, input codec
js/ui/menu.js         menu screens
js/world/             arena visuals
js/view/              character rendering/animation, camera, HUD, VFX, audio hooks
tools/balance.mjs     weapon balance report
assets/               models, textures, hdri (CC0 — see CREDITS.md), audio (your own sounds)
```
