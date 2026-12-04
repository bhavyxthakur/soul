<div align="center">

# ⚔️ SOULSLIKE ARENA

### *Two blades enter. One walks away.*

A 3D third-person **1v1 soulslike duel** that runs in your browser.
Pick a blade, send your friend a link, and fight in a ruined gothic arena.

**No download · No account · Free**

</div>

---

## What is it?

Soulslike Arena is a 1v1 duel with heavy, deliberate combat. Every swing commits you,
every roll costs stamina, and every mistake gets punished. It is built around reading
your opponent rather than mashing buttons.

- 🗡️ **Two weapons, two playstyles**
  - **Ashen Greatsword:** slow, brutal, with hyper armor that lets you swing through hits.
  - **Moonless Katana:** fast, precise and relentless.
- 🌀 **Soulslike combat:** light combos, chargeable heavy attacks, rolls with invincibility frames, a backstep, sprint, jump, lock-on and stamina.
- 🌐 **Online with a friend:** host a room, share a link, play. The connection runs directly between your two browsers.
- ⚡ **Rollback netcode:** the same technique fighting games use, so the game stays responsive even with some lag.
- 🏆 **Ranked-style matches:** single round, best of 3 or best of 5, with a round timer, announcer calls and instant rematches.
- 🎯 **Training ground:** practise against a dummy that can idle, strafe, roll or attack.
- ⌨️ **Fully rebindable controls.**

---

## 🎮 How to play with a friend

1. Open the game and type your name.
2. Click **Host Duel**, choose the number of rounds and your weapon, then click **Create Room**.
3. Click **Copy Link** and send it to your friend.
4. Your friend opens the link. The room code is already filled in, so they pick a weapon and click **Join**.
5. Both of you click **Ready**. The host clicks **Start Duel**.
6. Click inside the game to grab the mouse, and fight!

When the match ends, click **Rematch** to go again, or **Back to Lobby** to switch weapons.

> **Tip:** If you can't connect, one of you may be on a strict network, such as some school, office or mobile networks. Try a different Wi-Fi network.

---

## 🕹️ Controls

| Key | Action |
|---|---|
| **W A S D** | Move |
| **Mouse** | Look around |
| **Left Click** | Light attack (click again to combo) |
| **Shift + Left Click** | Heavy attack (hold to charge) |
| **Space** (tap) | Roll (backstep if no direction is held) |
| **Space** (hold) | Sprint |
| **F** | Jump |
| **Q** / **Middle Click** | Lock on to your opponent |
| **C** | Toggle walk |
| **Esc** | Menu / release the mouse |

**Don't like these keys?** Open **Controls** from the title screen or the in-game menu
and change any of them. Each action has two slots, and every key and mouse button works.

---

## ⚔️ Rules

- **Win a round** by knocking out your opponent. If the **90-second** timer runs out, the fighter with more health wins.
- **Win the match** by taking the most rounds (for example, 2 out of 3).
- **Stamina** is everything. Attacking, rolling, jumping and sprinting all drain it. Run out and you're open.
- **Rolls** make you briefly invincible. Time them right and you go straight through an attack.
- **Greatsword heavies** have *hyper armor*: they can't be interrupted by light hits.

---

## 🛠️ Run it yourself

The game is a plain static website with no build step and no installs.

```bash
python -m http.server 8000
```
Then open **http://localhost:8000**.

**Deploying:** import this repository into [Vercel](https://vercel.com) with the Framework Preset set to **Other**, then click **Deploy**. After each update, both players should refresh the page.

**Adding sounds:** the game ships silent but has hooks ready for sounds. Drop your audio files into `assets/audio/` and list them in `assets/audio/sounds.json`. The sound names are listed in `assets/audio/README.txt`.

---

## 🧱 Built with

- **[three.js](https://threejs.org):** 3D rendering
- **[PeerJS](https://peerjs.com):** peer-to-peer WebRTC connection
- **Deterministic 60 Hz simulation** with GGPO-style rollback netcode
- Plain JavaScript, HTML and CSS, with no framework and no build step

Art comes from free CC0 assets: the knight by **KayKit**, and the textures and sky by **Poly Haven**. See [CREDITS.md](CREDITS.md).

<details>
<summary><b>Project structure</b></summary>

```
index.html            entry point
css/style.css         all styling
js/main.js            startup, menus ↔ match flow
js/config.js          every tuning value (speeds, damage, timings…)
js/core/              input, key bindings, math helpers
js/sim/               game logic: fighters, weapons, combat, rounds
js/net/               online play: lobby, rollback netcode
js/view/              visuals: characters, camera, HUD, effects, sound hooks
js/world/             the arena
js/ui/menu.js         menu screens
tools/balance.mjs     weapon balance report (node tools/balance.mjs)
assets/               models, textures, sky, your sounds
```
</details>
