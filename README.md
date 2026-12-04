<div align="center">

<img src="icons/icon128.png" alt="Kinetic Highlight 3D Icon" width="92" />

# ✦ KINETIC HIGHLIGHT 3D ✦

**Turn any live webpage quote, article, tweet, or review into a Vox / documentary-grade 3D camera zoom & kinetic highlighter clip — directly in Chrome.**

![Designed For](https://img.shields.io/badge/DESIGNED%20FOR-JOELBASTONELOPEZ.COM-c9a96e?style=for-the-badge&labelColor=0b0908)
![Manifest V3](https://img.shields.io/badge/MANIFEST-V3-0ea5e9?style=for-the-badge&labelColor=0b0908)
![Web Audio API](https://img.shields.io/badge/AUDIO-WEB%20AUDIO%20API-10b981?style=for-the-badge&labelColor=0b0908)
![Shadow DOM](https://img.shields.io/badge/ISOLATION-SHADOW%20DOM-a855f7?style=for-the-badge&labelColor=0b0908)
![License MIT](https://img.shields.io/badge/LICENSE-MIT-f97316?style=for-the-badge&labelColor=0b0908)

<br />

<img src="assets/preview-hero.png" alt="Kinetic Highlight 3D — 16:9 Cinema Stage Preview" width="820" />

</div>

---

## Why Kinetic Highlight 3D?

Inspired by **Swarm Rebuild**, **Kinetic Highlight 3D** eliminates After Effects busywork for marketers, video editors, agencies, and creators. Highlight any sentence (or click a paragraph in Picker Mode), press **`Alt + Shift + H`**, and perform a theatrical 3D tilt-zoom **directly on the real live webpage** — preserving its exact layout, fonts, and design — with progressive depth-of-field blur, multi-line kinetic marker sweep, subtle SVG film grain, and procedural Web Audio sound effects.

---

## Architecture & Pipeline

```mermaid
flowchart LR
    A["Trigger: Alt+Shift+H or Toolbar Icon"] --> B{"Text Selected?"}
    B -- "Yes" --> D["extractHighlightLines: Exact Line-Box Geometry"]
    B -- "No" --> C["TargetSelector: Hover/Click Picker Mode"]
    C --> D
    D --> E["Live Camera Rig: 3D Transform on document.body + PageIsolator"]
    E --> F["Shadow DOM Matte: Progressive DOF, Presets, Vignette & Grain"]
    E --> G["ProceduralAudio: Web Audio Swoosh + Felt Marker"]
    F --> H["Floating Dark HUD: Presets, 9:16/16:9/Free, ⌖ Start, Rec Export"]
```

---

## Choreography Timeline

| Window | Visual Layer | Procedural Audio |
| :--- | :--- | :--- |
| **`0.00s – 0.20s`** | Flat establishing shot (auto-aligned or custom-framed via `⌖ Start`) | — |
| **`0.20s – 1.00s`** | Smooth 3D `perspective` + `rotateX/Y/Z` + `scale` zoom onto the target phrase + progressive radial DOF blur | Airy bandpass lens swoosh + soft cinema sub-glide |
| **`0.85s – 1.65s`** | Left-to-right sequential multi-line highlighter sweep (`multiply` / `screen` blend) | Organic paper-fiber friction + felt-tip resonance with line-break dips |
| **`> 1.00s`** | Continuous handheld camera drift + subtle SVG `<feTurbulence>` film grain | — |

---

## Vertical Framing & `⌖ Start` Section Picker

<div align="center">
  <img src="assets/preview-vertical.png" alt="Kinetic Highlight 3D — 9:16 Vertical Framing Preview" width="380" />
</div>

- **Smart `9:16` Auto-Framing:** Vertical mode automatically aligns the opening shot to your selected text's column instead of empty monitor center.
- **Interactive `⌖ Start` Mode:** Click **`⌖ Start`** in the HUD to pause at `0.00s`, drag anywhere inside the frame to pick the exact opening section of the page, or use one-click presets (**`Left`**, **`Center`**, **`Right`**, **`Phrase`**) before clicking **`▶ Done`**.

---

## Visual Presets

| Preset | Shortcut | Aesthetic | Color Grade / Blend | Highlighter |
| :--- | :---: | :--- | :--- | :--- |
| **Original** | `1` | Preserves live webpage typography & colors | Native source page | `#fde047` |
| **Custom** | `2` | Live webpage with any user-picked color (swatches, native picker, or `#HEX`) | Native source page | Any hex color |
| **Obsidian Gold** | `3` | High-contrast dark luxury grade inspired by `joelbastonelopez.com` | Cinema dark-gold LUT | `#c9a96e` |
| **TikTok Neon** | `4` | Punchy high-contrast LUT tuned for vertical short-form retention | Crisp neon LUT | `#22d3ee` → `#a3e635` |

---

## Installation (Load Unpacked)

1. Clone or download this repository.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the repository root folder (where `manifest.json` lives).
5. Pin **Kinetic Highlight 3D** to your toolbar for one-click access, or use **`Alt + Shift + H`** anywhere.

> **Minimal Permissions:** Only `activeTab` and `scripting` are requested. Zero external network calls, zero analytics, zero third-party libraries.

---

## Instant Local Testing (`demo.html`)

Open [`demo.html`](./demo.html) directly in Chrome to test right away on 4 pre-built layouts (Editorial News Article, X/Twitter Card, 5-Star Google Review, and Creator Insight Card):

1. Select any sentence — or leave nothing selected to test Hover/Click Picker Mode.
2. Click **▶ Launch (`Alt+Shift+H`)** in the top demo bar or press **`Alt + Shift + H`**.

---

## Recording & Exporting Clips

1. **Direct Clip Export (`● Rec` in HUD):** Uses tab capture (`getDisplayMedia` cropped cleanly to `9:16` / `16:9` / `Free`) mixed with the Web Audio procedural soundtrack into a `.webm` or `.mp4` download. *(Chrome requires `http://localhost` or `https://` for `getDisplayMedia`; on `file://` pages, use option 2.)*
2. **OBS / Screen Studio Workflow:** Pick `9:16`, `16:9`, or `Free`, press **`H`** to hide the HUD completely, hit **`R`** or **`Space`** to replay cleanly, and record at native display refresh rate.

---

## Keyboard Shortcuts

| Key | Action |
| :---: | :--- |
| **`Alt + Shift + H`** | Launch Kinetic Highlight 3D (or enter Picker Mode) |
| **`R`** / **`Space`** | Replay animation from `0.00s` |
| **`1` – `4`** | Switch preset (`Original`, `Custom`, `Obsidian`, `Neon`) |
| **`H`** | Toggle HUD visibility for clean screen capture |
| **`M`** | Mute / unmute procedural Web Audio SFX |
| **`Esc`** | Exit `⌖ Start` framing / close color popover / exit to webpage |

---

## Project Structure

```text
tiltmark/
├── manifest.json      # Chrome Extension Manifest V3 config
├── background.js      # Service worker (action click & Alt+Shift+H command)
├── kinetic.js         # Self-contained Shadow DOM engine, DOF, & Web Audio SFX
├── demo.html          # Local 4-card showcase & instant playground
├── icons/             # 16, 32, 48, and 128 px Obsidian & Gold icons
├── assets/            # README preview screenshots
├── README.md
├── LICENSE            # MIT License
└── .gitignore
```

---

## License

MIT © 2026 [JoelBastoneLopez](./LICENSE)
