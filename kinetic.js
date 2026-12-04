/**
 * Kinetic Highlight 3D — Self-Contained Shadow DOM Cinema Engine
 * 100% local, zero dependencies, procedural Web Audio API SFX,
 * non-destructive DOM snapshotting, selective DOF, and direct clip export.
 */
(() => {
  'use strict';

  const HOST_TAG = 'kinetic-highlight-3d';
  const GLOBAL_KEY = '__KINETIC_HIGHLIGHT_3D__';

  if (window[GLOBAL_KEY]) {
    window[GLOBAL_KEY].trigger();
    return;
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOutQuint = (t) =>
    t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2;
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  function hexToRgba(hex, alpha = 1) {
    if (typeof hex !== 'string') return `rgba(255, 92, 138, ${alpha})`;
    const clean = hex.replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `rgba(255, 92, 138, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function parseRgba(colorStr) {
    if (!colorStr || colorStr === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] !== undefined ? Number(m[4]) : 1
    };
  }

  function relativeLuminance({ r, g, b }) {
    const [rs, gs, bs] = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
  }

  function getEffectiveBackground(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = getComputedStyle(cur).backgroundColor;
      const parsed = parseRgba(bg);
      if (parsed && parsed.a > 0.15) {
        return { css: bg, isDark: relativeLuminance(parsed) < 0.42 };
      }
      cur = cur.parentElement;
    }
    return { css: '#ffffff', isDark: false };
  }

  // ---------------------------------------------------------------------------
  // 1. PageIsolator — Freeze host scrolling, smooth scroll, and playing media
  // ---------------------------------------------------------------------------
  class PageIsolator {
    constructor() {
      this.active = false;
      this.styleEl = null;
      this.pausedMedia = [];
      this.prevActiveElement = null;
      this.savedBodyStyles = null;
    }

    engage() {
      if (this.active) return;
      this.active = true;
      this.prevActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      // Measure scrollbar width BEFORE hiding overflow so hiding it causes 0px horizontal shift
      const scrollbarW = Math.max(0, window.innerWidth - document.documentElement.clientWidth);

      // Capture effective page background before modifying html background
      const bodyCs = getComputedStyle(document.body);
      const bodyBgParsed = parseRgba(bodyCs.backgroundColor);
      const pageBg = getEffectiveBackground(document.body).css;
      const effectiveBg =
        bodyBgParsed && bodyBgParsed.a >= 0.08
          ? null
          : pageBg;

      const bs = document.body.style;
      this.savedBodyStyles = {
        transform: bs.transform,
        transformOrigin: bs.transformOrigin,
        transition: bs.transition,
        backgroundColor: bs.backgroundColor,
        paddingRight: bs.paddingRight
      };

      if (effectiveBg) {
        bs.backgroundColor = effectiveBg;
      }
      if (scrollbarW > 0) {
        const basePr = parseFloat(bodyCs.paddingRight) || 0;
        bs.paddingRight = `${basePr + scrollbarW}px`;
      }

      this.styleEl = document.createElement('style');
      this.styleEl.id = '__kh3d-page-lock';
      this.styleEl.textContent = `
        html {
          background: ${pageBg} !important;
          overflow: hidden !important;
          scroll-behavior: auto !important;
        }
        body {
          overflow: hidden !important;
          scroll-behavior: auto !important;
        }
      `;
      (document.head || document.documentElement).appendChild(this.styleEl);

      this.pausedMedia = [];
      document.querySelectorAll('video, audio').forEach((media) => {
        try {
          if (!media.paused && !media.ended) {
            media.pause();
            this.pausedMedia.push(media);
          }
        } catch (_) {
          // Ignore cross-origin or restricted media nodes
        }
      });
    }

    release() {
      if (!this.active) return;
      this.active = false;

      if (this.savedBodyStyles) {
        const bs = document.body.style;
        bs.transform = this.savedBodyStyles.transform;
        bs.transformOrigin = this.savedBodyStyles.transformOrigin;
        bs.transition = this.savedBodyStyles.transition;
        bs.backgroundColor = this.savedBodyStyles.backgroundColor;
        bs.paddingRight = this.savedBodyStyles.paddingRight;
        this.savedBodyStyles = null;
      }

      if (this.styleEl && this.styleEl.parentNode) {
        this.styleEl.parentNode.removeChild(this.styleEl);
      }
      this.styleEl = null;

      for (const media of this.pausedMedia) {
        try {
          if (media.isConnected) {
            const p = media.play();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          }
        } catch (_) {}
      }
      this.pausedMedia = [];

      if (this.prevActiveElement && this.prevActiveElement.isConnected) {
        try {
          this.prevActiveElement.focus({ preventScroll: true });
        } catch (_) {}
      }
      this.prevActiveElement = null;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. ProceduralAudio — 100% Web Audio API Swoosh + Felt Marker on Paper
  // ---------------------------------------------------------------------------
  class ProceduralAudio {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.streamDest = null;
      this.muted = false;
      this.activeNodes = new Set();
    }

    _ensureContext() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;

      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.85;
        this.masterGain.connect(this.ctx.destination);

        if (typeof this.ctx.createMediaStreamDestination === 'function') {
          this.streamDest = this.ctx.createMediaStreamDestination();
          this.masterGain.connect(this.streamDest);
        }
      }

      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    ensureReadyForCapture() {
      this._ensureContext();
      if (!this.streamDest) return null;
      const tracks = this.streamDest.stream.getAudioTracks();
      return tracks.length > 0 ? tracks[0] : null;
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      if (this.ctx && this.masterGain) {
        const now = this.ctx.currentTime;
        this.masterGain.gain.cancelScheduledValues(now);
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.85, now, 0.025);
      }
    }

    _createPinkNoiseBuffer(ctx, durationSec) {
      const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
        b6 = white * 0.115926;
      }
      return buffer;
    }

    _trackNode(node, stopAt) {
      this.activeNodes.add(node);
      if (typeof node.onended !== 'undefined') {
        node.onended = () => this.activeNodes.delete(node);
      }
      if (stopAt !== undefined && typeof node.stop === 'function') {
        try {
          node.stop(stopAt);
        } catch (_) {}
      }
    }

    playSwoosh(durationSec = 0.8) {
      const ctx = this._ensureContext();
      if (!ctx || this.muted) return;

      const dur = clamp(durationSec, 0.25, 2.0);
      const now = ctx.currentTime;

      // 1. Airy lens swoosh (filtered pink noise)
      const noise = ctx.createBufferSource();
      noise.buffer = this._createPinkNoiseBuffer(ctx, dur + 0.15);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.35;
      bp.frequency.setValueAtTime(140, now);
      bp.frequency.exponentialRampToValueAtTime(520, now + dur * 0.48);
      bp.frequency.exponentialRampToValueAtTime(210, now + dur);

      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.0001, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.32, now + dur * 0.38);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      noise.connect(bp);
      bp.connect(noiseGain);
      noiseGain.connect(this.masterGain);

      noise.start(now);
      this._trackNode(noise, now + dur + 0.05);

      // 2. Subtle cinema sub-glide
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(94, now);
      sub.frequency.exponentialRampToValueAtTime(54, now + dur * 0.85);

      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.11, now + dur * 0.28);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.92);

      sub.connect(subGain);
      subGain.connect(this.masterGain);

      sub.start(now);
      this._trackNode(sub, now + dur + 0.02);
    }

    playMarkerStroke(durationSec = 0.8, lineBreakFractions = []) {
      const ctx = this._ensureContext();
      if (!ctx || this.muted) return;

      const dur = clamp(durationSec, 0.25, 2.2);
      const now = ctx.currentTime;

      // 1. Paper-fiber friction layer
      const friction = ctx.createBufferSource();
      friction.buffer = this._createPinkNoiseBuffer(ctx, dur + 0.15);

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 1.65;
      bp.frequency.setValueAtTime(2050, now);
      bp.frequency.linearRampToValueAtTime(2750, now + dur * 0.55);
      bp.frequency.linearRampToValueAtTime(2150, now + dur);

      const shelf = ctx.createBiquadFilter();
      shelf.type = 'highshelf';
      shelf.frequency.value = 5400;
      shelf.gain.value = -8;

      const envGain = ctx.createGain();
      envGain.gain.setValueAtTime(0.0001, now);
      envGain.gain.linearRampToValueAtTime(0.28, now + Math.min(0.055, dur * 0.12));

      // Modulate brief wrist-lift dips across multi-line breaks
      const validBreaks = (lineBreakFractions || [])
        .filter((f) => f > 0.08 && f < 0.92)
        .sort((a, b) => a - b);

      for (const frac of validBreaks) {
        const t = now + frac * dur;
        const dip = Math.min(0.032, dur * 0.05);
        envGain.gain.setValueAtTime(0.26, Math.max(now + 0.04, t - dip));
        envGain.gain.linearRampToValueAtTime(0.045, t);
        envGain.gain.linearRampToValueAtTime(0.27, Math.min(now + dur - 0.04, t + dip));
      }

      envGain.gain.setValueAtTime(0.25, now + dur * 0.88);
      envGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      // Subtle organic paper grain LFO
      const lfo = ctx.createOscillator();
      lfo.type = 'triangle';
      lfo.frequency.value = 24;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(bp.frequency);

      friction.connect(bp);
      bp.connect(shelf);
      shelf.connect(envGain);
      envGain.connect(this.masterGain);

      friction.start(now);
      lfo.start(now);
      this._trackNode(friction, now + dur + 0.05);
      this._trackNode(lfo, now + dur + 0.05);

      // 2. Narrow felt-tip body resonance
      const feltNoise = ctx.createBufferSource();
      feltNoise.buffer = this._createPinkNoiseBuffer(ctx, dur + 0.1);

      const feltBp = ctx.createBiquadFilter();
      feltBp.type = 'bandpass';
      feltBp.Q.value = 4.2;
      feltBp.frequency.setValueAtTime(980, now);
      feltBp.frequency.linearRampToValueAtTime(1240, now + dur * 0.7);

      const feltGain = ctx.createGain();
      feltGain.gain.setValueAtTime(0.0001, now);
      feltGain.gain.linearRampToValueAtTime(0.11, now + 0.05);
      feltGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      feltNoise.connect(feltBp);
      feltBp.connect(feltGain);
      feltGain.connect(this.masterGain);

      feltNoise.start(now);
      this._trackNode(feltNoise, now + dur + 0.05);
    }

    stopAll() {
      for (const node of Array.from(this.activeNodes)) {
        try {
          if (typeof node.stop === 'function') node.stop();
        } catch (_) {}
        try {
          node.disconnect();
        } catch (_) {}
      }
      this.activeNodes.clear();
    }

    dispose() {
      this.stopAll();
      if (this.ctx) {
        try {
          this.ctx.close();
        } catch (_) {}
        this.ctx = null;
      }
      this.masterGain = null;
      this.streamDest = null;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Live Line-Box Extraction & Preset Highlighter Themes
  // ---------------------------------------------------------------------------
  const PRESET_THEMES = {
    original: {
      bg: 'linear-gradient(90deg, #fde047 0%, #facc15 100%)',
      darkBg: 'rgba(253, 224, 71, 0.30)',
      solid: '#facc15'
    },
    obsidian: {
      bg: 'linear-gradient(90deg, #c9a96e 0%, #e2c58d 100%)',
      darkBg: 'rgba(201, 169, 110, 0.36)',
      solid: '#c9a96e'
    },
    neon: {
      bg: 'linear-gradient(90deg, #22d3ee 0%, #a3e635 100%)',
      darkBg: 'rgba(34, 211, 238, 0.30)',
      solid: '#22d3ee'
    }
  };

  function extractHighlightLines(range) {
    const ancestor = range.commonAncestorContainer;
    const walkRoot = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentElement : ancestor;
    const rawNodes = [];

    if (walkRoot) {
      const walker = document.createTreeWalker(walkRoot, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
          if (!n.nodeValue || n.nodeValue.length === 0) return NodeFilter.FILTER_REJECT;
          try {
            return range.intersectsNode(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          } catch (_) {
            return NodeFilter.FILTER_REJECT;
          }
        }
      });
      let cur;
      while ((cur = walker.nextNode())) {
        rawNodes.push(cur);
      }
    }

    // Filter out accidental UI controls when prose text nodes exist
    const nonControlNodes = rawNodes.filter(
      (n) => !n.parentElement?.closest('button, input, select, textarea, [role="button"]')
    );
    const textNodes = nonControlNodes.length > 0 ? nonControlNodes : rawNodes;

    const rawRects = [];
    for (const node of textNodes) {
      let startOff = node === range.startContainer ? range.startOffset : 0;
      let endOff = node === range.endContainer ? range.endOffset : node.nodeValue.length;
      startOff = clamp(startOff, 0, node.nodeValue.length);
      endOff = clamp(endOff, startOff, node.nodeValue.length);
      if (startOff === endOff) continue;

      const sliceText = node.nodeValue.slice(startOff, endOff);
      const leadWs = sliceText.match(/^\s*/)[0].length;
      const trailWs = sliceText.match(/\s*$/)[0].length;
      const trimmedStart = startOff + leadWs;
      const trimmedEnd = endOff - trailWs;
      if (trimmedStart >= trimmedEnd) continue;

      const subRange = document.createRange();
      subRange.setStart(node, trimmedStart);
      subRange.setEnd(node, trimmedEnd);

      for (const r of subRange.getClientRects()) {
        if (r.width >= 1 && r.height >= 1) {
          rawRects.push({
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height
          });
        }
      }
    }

    if (rawRects.length === 0) {
      for (const r of range.getClientRects()) {
        if (r.width >= 1 && r.height >= 1) {
          rawRects.push({
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height
          });
        }
      }
    }

    // Sort top-to-bottom then left-to-right
    rawRects.sort((a, b) => {
      const sameLineTol = Math.min(a.height, b.height) * 0.55;
      if (Math.abs(a.top - b.top) <= sameLineTol) {
        return a.left - b.left;
      }
      return a.top - b.top;
    });

    // Merge adjacent rects on the same visual line into continuous line boxes
    const lineBoxes = [];
    for (const r of rawRects) {
      const prev = lineBoxes[lineBoxes.length - 1];
      if (
        prev &&
        Math.abs(r.top - prev.top) < Math.min(r.height, prev.height) * 0.55 &&
        r.left - prev.right < r.height * 1.35
      ) {
        prev.left = Math.min(prev.left, r.left);
        prev.top = Math.min(prev.top, r.top);
        prev.right = Math.max(prev.right, r.right);
        prev.bottom = Math.max(prev.bottom, r.bottom);
        prev.width = prev.right - prev.left;
        prev.height = prev.bottom - prev.top;
      } else {
        lineBoxes.push({ ...r });
      }
    }

    const bgAnchor = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentElement : ancestor;
    const bgInfo = getEffectiveBackground(bgAnchor || document.body);

    return { lineBoxes, isDarkSource: bgInfo.isDark };
  }

  // ---------------------------------------------------------------------------
  // 4. Shadow DOM Styles (Flat Cinema Matte, LUT Grade, Vignette, Grain, HUD)
  // ---------------------------------------------------------------------------
  const STAGE_CSS = `
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      display: block;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      user-select: none;
    }

    * {
      box-sizing: border-box;
    }

    /* ---------------- Picker Mode ---------------- */
    .kh-picker-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 2147483647;
    }

    .kh-picker-pill {
      position: fixed;
      top: 18px;
      left: 50%;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 9px 16px;
      border-radius: 999px;
      background: rgba(11, 9, 8, 0.92);
      border: 1px solid rgba(201, 169, 110, 0.48);
      color: #f3ece2;
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0.01em;
      box-shadow: 0 12px 34px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(14px);
      pointer-events: auto;
    }

    .kh-picker-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #c9a96e;
      box-shadow: 0 0 10px #c9a96e;
      animation: khPulse 1.6s ease-in-out infinite;
    }

    @keyframes khPulse {
      0%, 100% { opacity: 0.55; transform: scale(0.9); }
      50% { opacity: 1; transform: scale(1.2); }
    }

    .kh-picker-kbd {
      padding: 2px 7px;
      border-radius: 5px;
      background: rgba(255, 255, 255, 0.09);
      border: 1px solid rgba(255, 255, 255, 0.14);
      font-size: 11px;
      color: #c9a96e;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    .kh-picker-box {
      position: fixed;
      border-radius: 8px;
      border: 2px solid #c9a96e;
      background: rgba(201, 169, 110, 0.14);
      box-shadow: 0 0 0 1px rgba(11, 9, 8, 0.4), 0 8px 28px rgba(201, 169, 110, 0.25);
      transition: left 90ms ease-out, top 90ms ease-out, width 90ms ease-out, height 90ms ease-out, opacity 120ms ease;
      opacity: 0;
    }

    /* ---------------- Flat 2D Cinema Matte over Live Webpage ---------------- */
    .kh-backdrop {
      position: fixed;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      pointer-events: none;
    }

    .kh-frame-wrap {
      position: relative;
      z-index: 10;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      transition: width 260ms cubic-bezier(0.22, 1, 0.36, 1),
                  height 260ms cubic-bezier(0.22, 1, 0.36, 1),
                  border-radius 260ms ease;
    }

    .kh-backdrop[data-aspect="9:16"] .kh-frame-wrap {
      height: min(92vh, calc(92vw * 16 / 9));
      width: calc(min(92vh, calc(92vw * 16 / 9)) * 9 / 16);
      border-radius: 22px;
    }

    .kh-backdrop[data-aspect="16:9"] .kh-frame-wrap {
      width: min(92vw, calc(90vh * 16 / 9));
      height: calc(min(92vw, calc(90vh * 16 / 9)) * 9 / 16);
      border-radius: 18px;
    }

    .kh-backdrop[data-aspect="free"] .kh-frame-wrap {
      width: 100vw;
      height: 100vh;
      border-radius: 0;
    }

    .kh-viewport {
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
      border-radius: inherit;
      background: transparent;
      pointer-events: none;
    }

    /* Matte paints AFTER viewport & DOF layers so blur never smears black corners inward */
    .kh-matte {
      position: absolute;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      z-index: 20;
      box-shadow: none;
    }

    .kh-backdrop[data-aspect="9:16"] .kh-matte,
    .kh-backdrop[data-aspect="16:9"] .kh-matte {
      box-shadow: 0 0 0 100vmax #060505, 0 0 0 1px rgba(255, 255, 255, 0.14);
    }

    /* Interactive Start-Section Framing Mode */
    .kh-backdrop[data-framing="1"] .kh-viewport {
      pointer-events: auto;
      cursor: grab;
    }

    .kh-backdrop[data-framing="1"][data-dragging="1"] .kh-viewport {
      cursor: grabbing;
    }

    .kh-backdrop[data-framing="1"] .kh-matte {
      box-shadow: 0 0 0 100vmax #060505, 0 0 0 2px rgba(201, 169, 110, 0.85);
    }

    .kh-frame-bar {
      position: fixed;
      top: 18px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 35;
      display: none;
      align-items: center;
      gap: 6px;
      padding: 6px 10px;
      border-radius: 14px;
      background: rgba(11, 9, 8, 0.92);
      border: 1px solid rgba(201, 169, 110, 0.45);
      box-shadow: 0 14px 40px rgba(0, 0, 0, 0.65);
      backdrop-filter: blur(16px);
      color: #f3ece2;
      font-size: 12px;
      pointer-events: auto;
    }

    .kh-backdrop[data-framing="1"] .kh-frame-bar {
      display: inline-flex;
    }

    .kh-frame-label {
      color: #c9a96e;
      font-weight: 600;
      padding: 0 4px;
      white-space: nowrap;
    }

    /* Progressive Cinema Depth of Field (direct child of .kh-backdrop to avoid Backdrop Root) */
    .kh-dof-near,
    .kh-dof-far {
      position: fixed;
      inset: 0;
      pointer-events: none;
      mask-repeat: no-repeat;
      -webkit-mask-repeat: no-repeat;
    }

    .kh-dof-near {
      z-index: 1;
      backdrop-filter: blur(calc(var(--kh-dof, 0px) * 0.45));
      -webkit-backdrop-filter: blur(calc(var(--kh-dof, 0px) * 0.45));
      mask-image: radial-gradient(
        ellipse var(--kh-dof-rx1, 180px) var(--kh-dof-ry1, 56px)
        at var(--kh-dof-cx, 50%) var(--kh-dof-cy, 50%),
        transparent 0%,
        transparent 62%,
        black 100%
      );
      -webkit-mask-image: radial-gradient(
        ellipse var(--kh-dof-rx1, 180px) var(--kh-dof-ry1, 56px)
        at var(--kh-dof-cx, 50%) var(--kh-dof-cy, 50%),
        transparent 0%,
        transparent 62%,
        black 100%
      );
    }

    .kh-dof-far {
      z-index: 2;
      backdrop-filter: blur(calc(var(--kh-dof, 0px) * 1.15));
      -webkit-backdrop-filter: blur(calc(var(--kh-dof, 0px) * 1.15));
      mask-image: radial-gradient(
        ellipse var(--kh-dof-rx2, 260px) var(--kh-dof-ry2, 115px)
        at var(--kh-dof-cx, 50%) var(--kh-dof-cy, 50%),
        transparent 0%,
        transparent 50%,
        black 100%
      );
      -webkit-mask-image: radial-gradient(
        ellipse var(--kh-dof-rx2, 260px) var(--kh-dof-ry2, 115px)
        at var(--kh-dof-cx, 50%) var(--kh-dof-cy, 50%),
        transparent 0%,
        transparent 50%,
        black 100%
      );
    }

    /* Non-destructive Color Grade Presets over live page */
    .kh-grade {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 3;
      transition: backdrop-filter 200ms ease, -webkit-backdrop-filter 200ms ease;
    }

    .kh-backdrop[data-preset="original"] .kh-grade,
    .kh-backdrop[data-preset="custom"] .kh-grade {
      display: none;
    }

    .kh-backdrop[data-preset="obsidian"] .kh-grade {
      backdrop-filter: contrast(1.12) saturate(0.74) sepia(0.16) brightness(0.94);
      -webkit-backdrop-filter: contrast(1.12) saturate(0.74) sepia(0.16) brightness(0.94);
    }

    .kh-backdrop[data-preset="neon"] .kh-grade {
      backdrop-filter: contrast(1.1) saturate(1.18);
      -webkit-backdrop-filter: contrast(1.1) saturate(1.18);
    }

    /* Cinematic Corner Vignette & SVG Film Grain */
    .kh-vignette {
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 10;
      opacity: var(--kh-vig, 0);
      background: radial-gradient(
        circle farthest-corner at 50% 50%,
        rgba(0, 0, 0, 0) 0%,
        rgba(0, 0, 0, 0) 68%,
        rgba(0, 0, 0, 0.05) 86%,
        rgba(0, 0, 0, 0.12) 100%
      );
    }

    .kh-grain {
      position: absolute;
      inset: -12%;
      width: 124%;
      height: 124%;
      pointer-events: none;
      z-index: 11;
      opacity: 0.012;
      mix-blend-mode: overlay;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='1'/%3E%3C/svg%3E");
      background-size: 180px 180px;
      transform: translate3d(var(--kh-gx, 0px), var(--kh-gy, 0px), 0);
    }

    /* ---------------- Minimalist Floating Dark HUD ---------------- */
    .kh-hud-wrap {
      position: fixed;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      z-index: 30;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      max-width: calc(100vw - 24px);
      pointer-events: auto;
      transition: opacity 180ms ease, transform 180ms ease;
    }

    .kh-hud-wrap[data-hidden="1"] {
      opacity: 0;
      pointer-events: none;
      transform: translateX(-50%) translateY(14px);
    }

    .kh-hud {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 4px;
      padding: 5px 8px;
      border-radius: 16px;
      background: rgba(11, 9, 8, 0.88);
      border: 1px solid rgba(255, 255, 255, 0.13);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
      backdrop-filter: blur(18px);
      color: #e6dfd5;
      font-size: 11.5px;
    }

    .kh-group {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 2px;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.04);
    }

    .kh-sep {
      width: 1px;
      height: 18px;
      background: rgba(255, 255, 255, 0.12);
      margin: 0 2px;
    }

    .kh-btn {
      appearance: none;
      border: 1px solid transparent;
      background: transparent;
      color: #b7afa5;
      font-family: inherit;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 1;
      padding: 6px 8px;
      border-radius: 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
    }

    .kh-btn:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
    }

    .kh-btn[data-active="1"] {
      background: rgba(201, 169, 110, 0.2);
      border-color: rgba(201, 169, 110, 0.52);
      color: #f6e7cb;
    }

    .kh-color-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
    }

    .kh-color-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.45);
      display: inline-block;
      flex-shrink: 0;
    }

    .kh-color-popover {
      position: absolute;
      bottom: calc(100% + 12px);
      left: 50%;
      transform: translateX(-50%);
      z-index: 40;
      display: none;
      flex-direction: column;
      gap: 9px;
      padding: 10px;
      border-radius: 14px;
      background: rgba(11, 9, 8, 0.95);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.72);
      backdrop-filter: blur(18px);
    }

    .kh-color-popover[data-open="1"] {
      display: flex;
    }

    .kh-swatch-row {
      display: grid;
      grid-template-columns: repeat(8, 20px);
      gap: 6px;
    }

    .kh-swatch {
      appearance: none;
      width: 20px;
      height: 20px;
      padding: 0;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.28);
      cursor: pointer;
      transition: transform 110ms ease, box-shadow 110ms ease;
    }

    .kh-swatch:hover {
      transform: scale(1.14);
    }

    .kh-swatch[data-selected="1"] {
      box-shadow: 0 0 0 2px #0b0908, 0 0 0 3.5px #ffffff;
    }

    .kh-custom-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-top: 2px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
    }

    .kh-native-color {
      width: 30px;
      height: 26px;
      padding: 0;
      border: 1px solid rgba(255, 255, 255, 0.22);
      border-radius: 6px;
      background: transparent;
      cursor: pointer;
      flex-shrink: 0;
    }

    .kh-hex-input {
      width: 82px;
      height: 26px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.06);
      color: #f3ece2;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
      outline: none;
      user-select: text;
      -webkit-user-select: text;
    }

    .kh-hex-input:focus {
      border-color: rgba(201, 169, 110, 0.65);
    }

    .kh-custom-label {
      font-size: 11px;
      color: #9e958a;
      margin-left: auto;
      white-space: nowrap;
    }

    .kh-btn-primary {
      background: rgba(255, 255, 255, 0.1);
      color: #ffffff;
      font-weight: 600;
    }

    .kh-btn-primary:hover {
      background: rgba(201, 169, 110, 0.26);
      color: #fff6e5;
    }

    .kh-btn-rec {
      color: #fca5a5;
    }
    .kh-btn-rec:hover {
      background: rgba(239, 68, 68, 0.18);
      color: #fecaca;
    }
    .kh-btn-rec[data-recording="1"] {
      background: rgba(220, 38, 38, 0.35);
      border-color: rgba(248, 113, 113, 0.7);
      color: #ffffff;
    }

    .kh-rec-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #ef4444;
      display: inline-block;
    }

    .kh-btn-close {
      color: #a39a90;
      padding: 7px 9px;
    }
    .kh-btn-close:hover {
      background: rgba(239, 68, 68, 0.2);
      color: #fecaca;
    }

    /* Auto-fading HUD / Recording toast */
    .kh-toast {
      position: fixed;
      top: 20px;
      left: 50%;
      transform: translateX(-50%) translateY(-8px);
      z-index: 40;
      padding: 8px 15px;
      border-radius: 999px;
      background: rgba(11, 9, 8, 0.9);
      border: 1px solid rgba(201, 169, 110, 0.4);
      color: #f3ece2;
      font-size: 12px;
      font-weight: 500;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      opacity: 0;
      pointer-events: none;
      transition: opacity 180ms ease, transform 180ms ease;
    }

    .kh-toast[data-visible="1"] {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
  `;

  // ---------------------------------------------------------------------------
  // 5. TargetSelector — Hover/Click or Drag-Select Picker Mode
  // ---------------------------------------------------------------------------
  const READABLE_SELECTOR =
    'p, blockquote, h1, h2, h3, h4, li, [data-testid="tweetText"], [role="article"] p';

  function findSentenceRangeAtPoint(x, y, fallbackEl) {
    let caretNode = null;
    let caretOffset = 0;

    if (typeof document.caretRangeFromPoint === 'function') {
      const cr = document.caretRangeFromPoint(x, y);
      if (cr) {
        caretNode = cr.startContainer;
        caretOffset = cr.startOffset;
      }
    } else if (typeof document.caretPositionFromPoint === 'function') {
      const cp = document.caretPositionFromPoint(x, y);
      if (cp) {
        caretNode = cp.offsetNode;
        caretOffset = cp.offset;
      }
    }

    const block =
      (caretNode &&
        (caretNode.nodeType === 1 ? caretNode : caretNode.parentElement)?.closest(
          'p, blockquote, h1, h2, h3, h4, li, [data-testid="tweetText"], div'
        )) ||
      fallbackEl;

    if (!block) return null;

    const fullText = block.textContent || '';
    const trimmed = fullText.trim();
    if (trimmed.length < 2) return null;

    // If the block is concise (like a headline or short quote), highlight the whole block
    if (trimmed.length <= 165 || !caretNode || caretNode.nodeType !== Node.TEXT_NODE) {
      const r = document.createRange();
      r.selectNodeContents(block);
      return r;
    }

    // Map all text nodes inside block to locate sentence boundaries around caret
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const segments = [];
    let total = 0;
    let globalCaret = 0;
    let foundCaret = false;
    let tn;

    while ((tn = walker.nextNode())) {
      const len = tn.nodeValue.length;
      if (tn === caretNode) {
        globalCaret = total + caretOffset;
        foundCaret = true;
      }
      segments.push({ node: tn, start: total, end: total + len });
      total += len;
    }

    if (!foundCaret || segments.length === 0) {
      const r = document.createRange();
      r.selectNodeContents(block);
      return r;
    }

    // Find sentence start/end in fullText
    let sStart = 0;
    for (let i = globalCaret - 1; i >= 0; i--) {
      const ch = fullText[i];
      if ((ch === '.' || ch === '!' || ch === '?' || ch === '\n') && i < globalCaret - 1) {
        sStart = i + 1;
        break;
      }
    }
    while (sStart < fullText.length && /\s/.test(fullText[sStart])) sStart++;

    let sEnd = fullText.length;
    for (let i = globalCaret; i < fullText.length; i++) {
      const ch = fullText[i];
      if (ch === '.' || ch === '!' || ch === '?') {
        sEnd = i + 1;
        break;
      }
      if (ch === '\n') {
        sEnd = i;
        break;
      }
    }
    while (sEnd > sStart && /\s/.test(fullText[sEnd - 1])) sEnd--;

    if (sEnd - sStart < 4) {
      const r = document.createRange();
      r.selectNodeContents(block);
      return r;
    }

    const startSeg = segments.find((s) => sStart >= s.start && sStart <= s.end) || segments[0];
    const endSeg = segments.find((s) => sEnd >= s.start && sEnd <= s.end) || segments[segments.length - 1];

    const r = document.createRange();
    r.setStart(startSeg.node, clamp(sStart - startSeg.start, 0, startSeg.node.nodeValue.length));
    r.setEnd(endSeg.node, clamp(sEnd - endSeg.start, 0, endSeg.node.nodeValue.length));
    return r;
  }

  function findReadableTarget(el) {
    if (!el || el.tagName === HOST_TAG) return null;
    if (el.closest && el.closest(HOST_TAG)) return null;

    const preferred = el.closest ? el.closest(READABLE_SELECTOR) : null;
    if (preferred && (preferred.textContent || '').trim().length >= 8) {
      return preferred;
    }

    let cur = el;
    const maxArea = window.innerWidth * window.innerHeight * 0.65;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const rect = cur.getBoundingClientRect();
      const text = (cur.textContent || '').trim();
      const area = rect.width * rect.height;
      if (text.length >= 10 && area > 200 && area < maxArea && cur.children.length <= 6) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 6. Main Controller (Picker + CinemaStage + Direct Recorder)
  // ---------------------------------------------------------------------------
  class KineticEngine {
    constructor() {
      this.isolator = new PageIsolator();
      this.audio = new ProceduralAudio();
      this.host = null;
      this.shadow = null;
      this.mode = 'idle'; // 'idle' | 'picker' | 'stage'

      // Stage state
      this.preset = 'original';
      this.customColor = '#ff5c8a';
      try {
        const savedColor = localStorage.getItem('__kh3d_custom_color__');
        if (savedColor && /^#[0-9a-fA-F]{6}$/.test(savedColor)) {
          this.customColor = savedColor;
        }
      } catch (_) {}
      this.aspect = '9:16';
      this.speed = 1;
      this.hudHidden = false;
      this.isRecording = false;

      // Choreography state
      this.rafId = 0;
      this.startTimeMs = 0;
      this.swooshPlayed = false;
      this.markerPlayed = false;
      this.lastGrainTs = 0;
      this.lineBoxes = [];
      this.lineMetrics = [];
      this.lineBreakFractions = [];
      this.isDarkSource = false;
      this.startPan = { x: 0, y: 0 };
      this.hasCustomStartPan = false;
      this.framingStart = false;
      this._liveLayer = null;
      this._liveHlEls = [];
      this.focalOffset = { x: 0, y: 0, peakScale: 1.45, hlW: 240, hlH: 40, vpW: 400, vpH: 700 };

      // Bound listeners
      this._onKeyDown = this._handleKeyDown.bind(this);
      this._onResize = this._handleResize.bind(this);
      this._pickerCleanup = null;
      this._toastTimer = null;
      this._activeRecorder = null;
      this._activeDisplayStream = null;
    }

    isActive() {
      return this.mode !== 'idle';
    }

    trigger() {
      // Prevent duplicate overlays across worlds
      const existing = document.querySelector(HOST_TAG);
      if (this.mode !== 'idle' || (existing && existing !== this.host)) {
        if (this.mode !== 'idle') this.close();
        return;
      }

      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0).cloneRange();
        if (range.toString().trim().length >= 2) {
          try {
            sel.removeAllRanges();
          } catch (_) {}
          this.launchWithRange(range);
          return;
        }
      }

      this.enterPicker();
    }

    _mountHost() {
      if (this.host && this.host.isConnected) {
        this.host.remove();
      }
      this.host = document.createElement(HOST_TAG);
      this.shadow = this.host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = STAGE_CSS;
      this.shadow.appendChild(style);
      document.documentElement.appendChild(this.host);
    }

    // ---------------- Picker Mode ----------------
    enterPicker() {
      this.close();
      this.mode = 'picker';
      this._mountHost();

      const layer = document.createElement('div');
      layer.className = 'kh-picker-layer';

      const pill = document.createElement('div');
      pill.className = 'kh-picker-pill';
      pill.innerHTML = `
        <span class="kh-picker-dot"></span>
        <span>Select text or click any paragraph</span>
        <span class="kh-picker-kbd">Esc</span>
      `;

      const box = document.createElement('div');
      box.className = 'kh-picker-box';

      layer.appendChild(box);
      layer.appendChild(pill);
      this.shadow.appendChild(layer);

      let hoveredEl = null;
      let downPos = null;

      const updateBox = (target) => {
        if (!target) {
          box.style.opacity = '0';
          return;
        }
        const r = target.getBoundingClientRect();
        box.style.left = `${r.left - 6}px`;
        box.style.top = `${r.top - 4}px`;
        box.style.width = `${r.width + 12}px`;
        box.style.height = `${r.height + 8}px`;
        box.style.opacity = '1';
      };

      const onMouseMove = (e) => {
        if (downPos) return;
        const under = document.elementFromPoint(e.clientX, e.clientY);
        const target = findReadableTarget(under);
        if (target !== hoveredEl) {
          hoveredEl = target;
          updateBox(hoveredEl);
        }
      };

      const onMouseDown = (e) => {
        if (e.button !== 0) return;
        downPos = { x: e.clientX, y: e.clientY };
      };

      const onMouseUp = (e) => {
        if (!downPos) return;
        const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
        downPos = null;

        if (dist >= 6) {
          // User dragged a custom text selection
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
            const r = sel.getRangeAt(0).cloneRange();
            if (r.toString().trim().length >= 2) {
              try {
                sel.removeAllRanges();
              } catch (_) {}
              this.launchWithRange(r);
            }
          }
        }
      };

      const onClick = (e) => {
        const under = document.elementFromPoint(e.clientX, e.clientY);
        if (!under || under.tagName === HOST_TAG) return;
        e.preventDefault();
        e.stopPropagation();

        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0).cloneRange();
          if (r.toString().trim().length >= 2) {
            try {
              sel.removeAllRanges();
            } catch (_) {}
            this.launchWithRange(r);
            return;
          }
        }

        const target = findReadableTarget(under);
        const sentenceRange = findSentenceRangeAtPoint(e.clientX, e.clientY, target);
        if (sentenceRange && sentenceRange.toString().trim().length >= 2) {
          this.launchWithRange(sentenceRange);
        }
      };

      const onPickerKeyDown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      };

      window.addEventListener('mousemove', onMouseMove, true);
      window.addEventListener('mousedown', onMouseDown, true);
      window.addEventListener('mouseup', onMouseUp, true);
      window.addEventListener('click', onClick, true);
      window.addEventListener('keydown', onPickerKeyDown, true);

      this._pickerCleanup = () => {
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mousedown', onMouseDown, true);
        window.removeEventListener('mouseup', onMouseUp, true);
        window.removeEventListener('click', onClick, true);
        window.removeEventListener('keydown', onPickerKeyDown, true);
      };
    }

    // ---------------- Cinema Stage (Live Webpage In-Place) ----------------
    launchWithRange(range) {
      if (this._pickerCleanup) {
        this._pickerCleanup();
        this._pickerCleanup = null;
      }

      this.mode = 'stage';
      // Lock scrollbar + padding compensation BEFORE measuring line boxes
      this.isolator.engage();

      const extracted = extractHighlightLines(range);
      let lineBoxes = extracted.lineBoxes;
      if (lineBoxes.length === 0) {
        const fb = range.getBoundingClientRect();
        if (fb.width > 0 && fb.height > 0) {
          lineBoxes = [{ left: fb.left, top: fb.top, right: fb.right, bottom: fb.bottom, width: fb.width, height: fb.height }];
        }
      }

      this.lineBoxes = lineBoxes;
      this.isDarkSource = extracted.isDarkSource;

      // Establish body as 3D camera plane & fixed containing block
      document.body.style.transition = 'none';
      document.body.style.transform = 'translate3d(0, 0, 0)';
      const bodyRect = document.body.getBoundingClientRect();
      const originX = window.innerWidth / 2 - bodyRect.left;
      const originY = window.innerHeight / 2 - bodyRect.top;
      document.body.style.transformOrigin = `${originX.toFixed(2)}px ${originY.toFixed(2)}px`;

      this._mountLiveHighlighter(lineBoxes, this.isDarkSource);
      this._mountHost();

      const backdrop = document.createElement('div');
      backdrop.className = 'kh-backdrop';
      backdrop.setAttribute('data-preset', this.preset);
      backdrop.setAttribute('data-aspect', this.aspect);

      const frameWrap = document.createElement('div');
      frameWrap.className = 'kh-frame-wrap';

      const viewport = document.createElement('div');
      viewport.className = 'kh-viewport';

      const dofNear = document.createElement('div');
      dofNear.className = 'kh-dof-near';

      const dofFar = document.createElement('div');
      dofFar.className = 'kh-dof-far';

      const grade = document.createElement('div');
      grade.className = 'kh-grade';

      const vignette = document.createElement('div');
      vignette.className = 'kh-vignette';

      const grain = document.createElement('div');
      grain.className = 'kh-grain';

      const matte = document.createElement('div');
      matte.className = 'kh-matte';

      backdrop.appendChild(dofNear);
      backdrop.appendChild(dofFar);
      backdrop.appendChild(grade);
      viewport.appendChild(vignette);
      viewport.appendChild(grain);
      frameWrap.appendChild(viewport);
      frameWrap.appendChild(matte);
      backdrop.appendChild(frameWrap);

      const toast = document.createElement('div');
      toast.className = 'kh-toast';
      backdrop.appendChild(toast);

      const frameBar = this._buildFrameBar();
      backdrop.appendChild(frameBar);

      const hudWrap = this._buildHud();
      backdrop.appendChild(hudWrap);

      this.shadow.appendChild(backdrop);

      this._els = { backdrop, frameWrap, viewport, matte, dofNear, dofFar, grade, vignette, grain, toast, frameBar, hudWrap };

      this._bindViewportDrag(viewport, backdrop);

      window.addEventListener('keydown', this._onKeyDown, true);
      window.addEventListener('resize', this._onResize);

      requestAnimationFrame(() => {
        this._measureStageLayout();
        this.replay();
      });
    }

    _buildFrameBar() {
      const bar = document.createElement('div');
      bar.className = 'kh-frame-bar';

      const label = document.createElement('span');
      label.className = 'kh-frame-label';
      label.textContent = '⌖ Drag start frame';
      bar.appendChild(label);

      const makeQuickBtn = (text, title, onClick, isPrimary = false) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `kh-btn ${isPrimary ? 'kh-btn-primary' : ''}`.trim();
        b.textContent = text;
        b.title = title;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          onClick();
        });
        return b;
      };

      const applyPan = (x, y) => {
        this.startPan = { x, y };
        this.hasCustomStartPan = true;
        this._applyFrame(0, 0);
      };

      bar.appendChild(
        makeQuickBtn('Left', 'Start from the left side', () => {
          const vpW = this.focalOffset.vpW || window.innerWidth;
          const maxX = Math.max(0, (window.innerWidth - vpW) / 2);
          applyPan(maxX, 0);
        })
      );

      bar.appendChild(
        makeQuickBtn('Center', 'Start from the center', () => {
          applyPan(0, 0);
        })
      );

      bar.appendChild(
        makeQuickBtn('Right', 'Start from the right side', () => {
          const vpW = this.focalOffset.vpW || window.innerWidth;
          const maxX = Math.max(0, (window.innerWidth - vpW) / 2);
          applyPan(-maxX, 0);
        })
      );

      bar.appendChild(
        makeQuickBtn('Phrase', 'Start centered on the phrase column', () => {
          const vpW = this.focalOffset.vpW || window.innerWidth;
          const maxX = Math.max(0, (window.innerWidth - vpW) / 2);
          applyPan(
            clamp(-this.focalOffset.x, -maxX, maxX),
            clamp(-this.focalOffset.y * 0.35, -180, 180)
          );
        })
      );

      bar.appendChild(
        makeQuickBtn('▶ Done', 'Save framing and play', () => {
          this.setFramingMode(false);
        }, true)
      );

      return bar;
    }

    _bindViewportDrag(viewport, backdrop) {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origPanX = 0;
      let origPanY = 0;

      const onMove = (e) => {
        if (!dragging || !this.framingStart) return;
        const maxPanX = window.innerWidth * 0.85;
        const maxPanY = window.innerHeight * 0.85;
        this.startPan = {
          x: clamp(origPanX + (e.clientX - startX), -maxPanX, maxPanX),
          y: clamp(origPanY + (e.clientY - startY), -maxPanY, maxPanY)
        };
        this.hasCustomStartPan = true;
        this._applyFrame(0, 0);
      };

      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        backdrop.setAttribute('data-dragging', '0');
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
      };

      viewport.addEventListener('pointerdown', (e) => {
        if (!this.framingStart || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origPanX = this.startPan.x;
        origPanY = this.startPan.y;
        backdrop.setAttribute('data-dragging', '1');
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
      });

      this._dragCleanup = onUp;
    }

    _mountLiveHighlighter(lineBoxes, isDarkSource) {
      if (this._liveLayer && this._liveLayer.isConnected) {
        this._liveLayer.remove();
      }

      const layer = document.createElement('div');
      layer.id = '__kh3d-hl-layer';
      layer.style.position = 'fixed';
      layer.style.left = '0';
      layer.style.top = '0';
      layer.style.width = '0';
      layer.style.height = '0';
      layer.style.zIndex = '2147483640';
      layer.style.pointerEvents = 'none';
      layer.style.overflow = 'visible';
      // Apply multiply on the layer itself so dark webpage text stays crisp & pitch-black underneath
      layer.style.mixBlendMode = isDarkSource ? 'normal' : 'multiply';
      document.body.appendChild(layer);

      const anchor = layer.getBoundingClientRect();

      const hlEls = [];
      for (const b of lineBoxes) {
        const lineEl = document.createElement('div');
        lineEl.style.position = 'absolute';
        lineEl.style.left = `${(b.left - anchor.left - 3).toFixed(1)}px`;
        lineEl.style.top = `${(b.top - anchor.top - 1).toFixed(1)}px`;
        lineEl.style.width = `${(b.width + 6).toFixed(1)}px`;
        lineEl.style.height = `${(b.height + 2).toFixed(1)}px`;
        lineEl.style.borderRadius = '4px';
        lineEl.style.pointerEvents = 'none';
        lineEl.style.setProperty('--kh-fill', '0%');
        lineEl.style.clipPath = 'inset(0 calc(100% - var(--kh-fill, 0%)) 0 0 round 4px)';
        lineEl.style.webkitClipPath = 'inset(0 calc(100% - var(--kh-fill, 0%)) 0 0 round 4px)';
        layer.appendChild(lineEl);
        hlEls.push(lineEl);
      }

      this._liveLayer = layer;
      this._liveHlEls = hlEls;
      this._updateLiveHighlighterTheme();
    }

    _updateLiveHighlighterTheme() {
      let theme;
      if (this.preset === 'custom') {
        theme = {
          bg: this.customColor,
          darkBg: hexToRgba(this.customColor, 0.34),
          solid: this.customColor
        };
      } else {
        theme = PRESET_THEMES[this.preset] || PRESET_THEMES.original;
      }

      if (this._customDot) {
        this._customDot.style.backgroundColor = this.customColor;
      }
      if (this._customColorInput && this._customColorInput.value.toLowerCase() !== this.customColor.toLowerCase()) {
        this._customColorInput.value = this.customColor;
      }
      if (this._customHexInput && document.activeElement !== this._customHexInput && this.shadow?.activeElement !== this._customHexInput) {
        this._customHexInput.value = this.customColor.toUpperCase();
      }
      if (this._customSwatches) {
        for (const [swatchHex, el] of Object.entries(this._customSwatches)) {
          el.setAttribute('data-selected', swatchHex.toLowerCase() === this.customColor.toLowerCase() ? '1' : '0');
        }
      }

      for (const el of this._liveHlEls) {
        if (this.isDarkSource) {
          el.style.background = theme.darkBg;
          el.style.boxShadow = `inset 0 -2px 0 ${theme.solid}`;
        } else {
          el.style.background = theme.bg;
          el.style.boxShadow = 'none';
        }
      }
    }

    _buildHud() {
      const wrap = document.createElement('div');
      wrap.className = 'kh-hud-wrap';
      wrap.setAttribute('data-hidden', this.hudHidden ? '1' : '0');

      const hud = document.createElement('div');
      hud.className = 'kh-hud';

      const makeBtn = (label, opts = {}) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `kh-btn ${opts.className || ''}`.trim();
        if (opts.title) b.title = opts.title;
        if (opts.html) b.innerHTML = opts.html;
        else b.textContent = label;
        if (opts.onClick) b.addEventListener('click', opts.onClick);
        return b;
      };

      // Replay
      hud.appendChild(
        makeBtn('▶ Replay', {
          className: 'kh-btn-primary',
          title: 'Replay animation (R / Space)',
          onClick: () => this.replay()
        })
      );

      const sep1 = document.createElement('div');
      sep1.className = 'kh-sep';
      hud.appendChild(sep1);

      // Presets
      const presetGroup = document.createElement('div');
      presetGroup.className = 'kh-group';
      const presets = [
        ['original', 'Original', '1'],
        ['custom', 'Custom', '2'],
        ['obsidian', 'Obsidian', '3'],
        ['neon', 'Neon', '4']
      ];
      this._presetBtns = {};
      this._customDot = null;
      this._customColorInput = null;
      this._customHexInput = null;
      this._customSwatches = {};
      this._colorPopover = null;

      for (const [id, label, keyHint] of presets) {
        if (id === 'custom') {
          const colorWrap = document.createElement('div');
          colorWrap.className = 'kh-color-wrap';

          const popover = document.createElement('div');
          popover.className = 'kh-color-popover';
          popover.setAttribute('data-open', '0');

          const swatchRow = document.createElement('div');
          swatchRow.className = 'kh-swatch-row';
          const palette = ['#fde047', '#ff5c8a', '#22d3ee', '#a3e635', '#fb923c', '#c084fc', '#fb7185', '#34d399'];

          for (const hex of palette) {
            const sw = document.createElement('button');
            sw.type = 'button';
            sw.className = 'kh-swatch';
            sw.style.backgroundColor = hex;
            sw.title = hex.toUpperCase();
            sw.setAttribute('data-selected', hex.toLowerCase() === this.customColor.toLowerCase() ? '1' : '0');
            sw.addEventListener('click', (e) => {
              e.stopPropagation();
              this.setCustomColor(hex);
            });
            this._customSwatches[hex] = sw;
            swatchRow.appendChild(sw);
          }

          const customRow = document.createElement('div');
          customRow.className = 'kh-custom-row';

          const colorInput = document.createElement('input');
          colorInput.type = 'color';
          colorInput.className = 'kh-native-color';
          colorInput.value = this.customColor;
          colorInput.title = 'Open full color spectrum';
          colorInput.setAttribute('aria-label', 'Pick custom highlighter color');
          colorInput.addEventListener('input', (e) => {
            this.setCustomColor(e.target.value);
          });
          colorInput.addEventListener('change', (e) => {
            this.setCustomColor(e.target.value);
          });

          const hexInput = document.createElement('input');
          hexInput.type = 'text';
          hexInput.className = 'kh-hex-input';
          hexInput.maxLength = 7;
          hexInput.spellcheck = false;
          hexInput.value = this.customColor.toUpperCase();
          hexInput.setAttribute('aria-label', 'Hex color code');
          hexInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              this._toggleColorPopover(false);
              hexInput.blur();
              return;
            }
            e.stopPropagation();
          });
          hexInput.addEventListener('input', (e) => {
            let val = e.target.value.trim();
            if (/^[0-9a-fA-F]{6}$/.test(val)) val = `#${val}`;
            if (/^#[0-9a-fA-F]{6}$/.test(val)) {
              this.setCustomColor(val);
            }
          });

          const customLabel = document.createElement('span');
          customLabel.className = 'kh-custom-label';
          customLabel.textContent = 'Picker / HEX';

          customRow.appendChild(colorInput);
          customRow.appendChild(hexInput);
          customRow.appendChild(customLabel);

          popover.appendChild(swatchRow);
          popover.appendChild(customRow);

          const btn = makeBtn('', {
            title: 'Custom color (2) — Click to pick any color',
            html: `<span class="kh-color-dot" style="background:${this.customColor}"></span><span>Custom</span>`,
            onClick: () => {
              if (this.preset !== 'custom') {
                this.setPreset('custom');
                this._toggleColorPopover(true);
              } else {
                this._toggleColorPopover();
              }
            }
          });
          btn.setAttribute('data-active', this.preset === 'custom' ? '1' : '0');

          this._customDot = btn.querySelector('.kh-color-dot');
          this._customColorInput = colorInput;
          this._customHexInput = hexInput;
          this._colorPopover = popover;
          this._presetBtns[id] = btn;

          colorWrap.appendChild(popover);
          colorWrap.appendChild(btn);
          presetGroup.appendChild(colorWrap);
        } else {
          const btn = makeBtn(label, {
            title: `Preset: ${label} (${keyHint})`,
            onClick: () => this.setPreset(id)
          });
          btn.setAttribute('data-active', this.preset === id ? '1' : '0');
          this._presetBtns[id] = btn;
          presetGroup.appendChild(btn);
        }
      }
      hud.appendChild(presetGroup);

      // Aspect ratio
      const aspectGroup = document.createElement('div');
      aspectGroup.className = 'kh-group';
      const aspects = [
        ['9:16', '9:16'],
        ['16:9', '16:9'],
        ['free', 'Free']
      ];
      this._aspectBtns = {};
      for (const [id, label] of aspects) {
        const btn = makeBtn(label, {
          title: `Aspect Ratio: ${label}`,
          onClick: () => this.setAspect(id)
        });
        btn.setAttribute('data-active', this.aspect === id ? '1' : '0');
        this._aspectBtns[id] = btn;
        aspectGroup.appendChild(btn);
      }
      this._startBtn = makeBtn('⌖ Start', {
        title: 'Choose starting section (drag or Left/Center/Right)',
        onClick: () => this.setFramingMode()
      });
      this._startBtn.setAttribute('data-active', this.framingStart ? '1' : '0');
      aspectGroup.appendChild(this._startBtn);
      hud.appendChild(aspectGroup);

      // Speed
      const speedGroup = document.createElement('div');
      speedGroup.className = 'kh-group';
      this._speedBtns = {};
      for (const spd of [0.75, 1, 1.5]) {
        const btn = makeBtn(`${spd}×`, {
          title: `Playback speed ${spd}×`,
          onClick: () => this.setSpeed(spd)
        });
        btn.setAttribute('data-active', this.speed === spd ? '1' : '0');
        this._speedBtns[spd] = btn;
        speedGroup.appendChild(btn);
      }
      hud.appendChild(speedGroup);

      const sep2 = document.createElement('div');
      sep2.className = 'kh-sep';
      hud.appendChild(sep2);

      // Sound toggle
      this._soundBtn = makeBtn(this.audio.muted ? '🔇' : '🔊', {
        title: 'Toggle Sound (M)',
        onClick: () => this.toggleMute()
      });
      this._soundBtn.setAttribute('data-active', this.audio.muted ? '0' : '1');
      hud.appendChild(this._soundBtn);

      // Hide HUD toggle
      hud.appendChild(
        makeBtn('Hide (H)', {
          title: 'Hide HUD for clean screen recording (H)',
          onClick: () => this.toggleHud()
        })
      );

      // Direct Clip Export (MediaRecorder)
      this._recBtn = makeBtn('', {
        className: 'kh-btn-rec',
        title: 'Record & export clip directly (WebM/MP4)',
        html: '<span class="kh-rec-dot"></span><span>Rec</span>',
        onClick: () => this.recordClip()
      });
      hud.appendChild(this._recBtn);

      // Close
      hud.appendChild(
        makeBtn('✕', {
          className: 'kh-btn-close',
          title: 'Exit to webpage (Esc)',
          onClick: () => this.close()
        })
      );

      wrap.appendChild(hud);
      return wrap;
    }

    _showToast(msg, durationMs = 2000) {
      if (!this._els?.toast) return;
      clearTimeout(this._toastTimer);
      this._els.toast.textContent = msg;
      this._els.toast.setAttribute('data-visible', '1');
      this._toastTimer = setTimeout(() => {
        if (this._els?.toast) {
          this._els.toast.setAttribute('data-visible', '0');
        }
      }, durationMs);
    }

    _measureStageLayout() {
      if (!this._els) return;
      const { viewport } = this._els;
      const vpRect = viewport.getBoundingClientRect();

      if (this.lineBoxes.length === 0 || vpRect.width <= 0 || vpRect.height <= 0) {
        this.focalOffset = {
          x: 0,
          y: 0,
          peakScale: 1.4,
          hlW: 240,
          hlH: 40,
          vpW: Math.max(1, vpRect.width),
          vpH: Math.max(1, vpRect.height)
        };
        this.lineMetrics = [];
        this.lineBreakFractions = [];
        return;
      }

      let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
      let totalW = 0;
      const breaks = [];
      const metrics = [];

      for (let i = 0; i < this.lineBoxes.length; i++) {
        const b = this.lineBoxes[i];
        minL = Math.min(minL, b.left);
        minT = Math.min(minT, b.top);
        maxR = Math.max(maxR, b.right);
        maxB = Math.max(maxB, b.bottom);

        if (i > 0) {
          breaks.push(totalW);
        }
        const startW = totalW;
        totalW += Math.max(1, b.width);
        const el = this._liveHlEls[i];
        if (el) {
          metrics.push({ el, startW, endW: totalW });
        }
      }

      const hlCx = (minL + maxR) / 2;
      const hlCy = (minT + maxB) / 2;
      const hlW = Math.max(80, maxR - minL);
      const hlH = Math.max(28, maxB - minT);

      const targetZoomW = (vpRect.width * 0.78) / hlW;
      const targetZoomH = (vpRect.height * 0.52) / hlH;
      const fitScale = Math.min(targetZoomW, targetZoomH);
      const minScale = Math.max(0.85, Math.min(1.18, targetZoomW));
      const peakScale = clamp(fitScale, minScale, 1.38);

      this.focalOffset = {
        x: hlCx - window.innerWidth / 2,
        y: hlCy - window.innerHeight / 2,
        peakScale,
        hlW,
        hlH,
        vpW: vpRect.width,
        vpH: vpRect.height
      };

      if (!this.hasCustomStartPan) {
        this.startPan = this._computeAutoStartPan(this.focalOffset.x, this.focalOffset.y, vpRect.width);
      }

      const safeTotal = Math.max(1, totalW);
      this.lineMetrics = metrics.map((m) => ({
        el: m.el,
        startFrac: m.startW / safeTotal,
        endFrac: m.endW / safeTotal
      }));
      this.lineBreakFractions = breaks.map((w) => w / safeTotal);
    }

    _computeAutoStartPan(ox, oy, vpW) {
      const maxX = Math.max(0, (window.innerWidth - vpW) / 2);
      if (this.aspect === '9:16' && maxX > 20) {
        return { x: clamp(-ox, -maxX, maxX), y: 0 };
      }
      return { x: 0, y: 0 };
    }

    setFramingMode(enable) {
      const next = typeof enable === 'boolean' ? enable : !this.framingStart;
      this.framingStart = next;

      if (this._els?.backdrop) {
        this._els.backdrop.setAttribute('data-framing', next ? '1' : '0');
        if (!next) this._els.backdrop.setAttribute('data-dragging', '0');
      }
      if (this._startBtn) {
        this._startBtn.setAttribute('data-active', next ? '1' : '0');
      }

      if (next) {
        cancelAnimationFrame(this.rafId);
        this.audio.stopAll();
        this._toggleColorPopover(false);
        this._applyFrame(0, 0);
      } else {
        this.replay();
      }
    }

    _toggleColorPopover(forceOpen) {
      if (!this._colorPopover) return;
      const isOpen = this._colorPopover.getAttribute('data-open') === '1';
      const next = typeof forceOpen === 'boolean' ? forceOpen : !isOpen;
      this._colorPopover.setAttribute('data-open', next ? '1' : '0');
    }

    setPreset(preset) {
      this.preset = preset;
      if (preset !== 'custom') {
        this._toggleColorPopover(false);
      }
      if (this._els?.backdrop) {
        this._els.backdrop.setAttribute('data-preset', preset);
      }
      if (this._presetBtns) {
        for (const [id, btn] of Object.entries(this._presetBtns)) {
          btn.setAttribute('data-active', id === preset ? '1' : '0');
        }
      }
      this._updateLiveHighlighterTheme();
    }

    setCustomColor(hex) {
      if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
      this.customColor = hex;
      try {
        localStorage.setItem('__kh3d_custom_color__', hex);
      } catch (_) {}
      if (this.preset !== 'custom') {
        this.setPreset('custom');
      } else {
        this._updateLiveHighlighterTheme();
      }
    }

    setAspect(aspect) {
      this.aspect = aspect;
      this.hasCustomStartPan = false;
      if (this._els?.backdrop) {
        this._els.backdrop.setAttribute('data-aspect', aspect);
      }
      if (this._aspectBtns) {
        for (const [id, btn] of Object.entries(this._aspectBtns)) {
          btn.setAttribute('data-active', id === aspect ? '1' : '0');
        }
      }
      setTimeout(() => {
        this._measureStageLayout();
        if (this.framingStart) {
          this._applyFrame(0, 0);
        }
      }, 280);
    }

    setSpeed(speed) {
      this.speed = speed;
      if (this._speedBtns) {
        for (const [val, btn] of Object.entries(this._speedBtns)) {
          btn.setAttribute('data-active', Number(val) === speed ? '1' : '0');
        }
      }
      this.replay();
    }

    toggleMute() {
      this.audio.setMuted(!this.audio.muted);
      if (this._soundBtn) {
        this._soundBtn.textContent = this.audio.muted ? '🔇' : '🔊';
        this._soundBtn.setAttribute('data-active', this.audio.muted ? '0' : '1');
      }
    }

    toggleHud(forceHidden) {
      this.hudHidden = typeof forceHidden === 'boolean' ? forceHidden : !this.hudHidden;
      if (this.hudHidden) {
        this._toggleColorPopover(false);
      }
      if (this._els?.hudWrap) {
        this._els.hudWrap.setAttribute('data-hidden', this.hudHidden ? '1' : '0');
      }
      if (this.hudHidden && !this.isRecording) {
        this._showToast('HUD hidden — Press H to show • Esc to exit', 1600);
      }
    }

    replay() {
      cancelAnimationFrame(this.rafId);
      this.audio.stopAll();

      if (this.framingStart) {
        this.framingStart = false;
        if (this._els?.backdrop) {
          this._els.backdrop.setAttribute('data-framing', '0');
          this._els.backdrop.setAttribute('data-dragging', '0');
        }
        if (this._startBtn) {
          this._startBtn.setAttribute('data-active', '0');
        }
      }

      this.startTimeMs = performance.now();
      this.swooshPlayed = false;
      this.markerPlayed = false;
      this.lastGrainTs = 0;

      for (const m of this.lineMetrics) {
        m.el.style.setProperty('--kh-fill', '0%');
      }

      this._applyFrame(0, 0);
      const tick = (now) => {
        if (this.mode !== 'stage') return;
        const elapsedSec = ((now - this.startTimeMs) / 1000) * this.speed;
        this._applyFrame(elapsedSec, now);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    _applyFrame(t, nowMs) {
      if (!this._els) return;
      const { backdrop, viewport, grain } = this._els;

      // 1. Trigger synchronized Web Audio SFX
      if (t >= 0.2 && !this.swooshPlayed) {
        this.swooshPlayed = true;
        this.audio.playSwoosh(0.8 / this.speed);
      }
      if (t >= 0.85 && !this.markerPlayed) {
        this.markerPlayed = true;
        this.audio.playMarkerStroke(0.8 / this.speed, this.lineBreakFractions);
      }

      // 2. Camera Zoom 3D directly on live document.body (0.20s -> 1.00s)
      const zoomRaw = clamp((t - 0.2) / 0.8, 0, 1);
      const pZoom = easeInOutQuint(zoomRaw);

      // 3. Handheld drift (> 1.00s) — keep scale settled at peakScale so text re-rasterizes sharply
      const driftRamp = easeOutCubic(clamp((t - 1.0) / 0.65, 0, 1));
      const dt = Math.max(0, t - 1.0);
      const driftRx = driftRamp * (Math.sin(dt * 1.13) * 0.65 + Math.cos(dt * 0.67) * 0.35);
      const driftRy = driftRamp * (Math.cos(dt * 0.91) * 0.75 + Math.sin(dt * 0.53) * 0.4);
      const driftRz = driftRamp * Math.sin(dt * 0.77) * 0.25;
      const driftTx = driftRamp * Math.sin(dt * 0.83) * 5.0;
      const driftTy = driftRamp * Math.cos(dt * 0.61) * 3.5;

      const { x: ox, y: oy, peakScale, hlW, hlH } = this.focalOffset;
      const rx = lerp(0, 5.4, pZoom) + driftRx;
      const ry = lerp(0, -7.5, pZoom) + driftRy;
      const rz = lerp(0, -1.2, pZoom) + driftRz;
      const scale = lerp(1, peakScale, pZoom);
      const tx = lerp(this.startPan.x, -ox, pZoom) + driftTx;
      const ty = lerp(this.startPan.y, -oy, pZoom) + driftTy;

      // translate3d on the right keeps highlighted phrase centered under 3D rotation & zoom
      document.body.style.transform = `perspective(1500px) rotateX(${rx.toFixed(3)}deg) rotateY(${ry.toFixed(3)}deg) rotateZ(${rz.toFixed(3)}deg) scale(${scale.toFixed(4)}) translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;

      // 4. Progressive Cinema Depth of Field (full-screen backdrop coordinates) & whisper Vignette
      const curCx = window.innerWidth / 2 + (ox + tx) * scale;
      const curCy = window.innerHeight / 2 + (oy + ty) * scale;
      const curW = hlW * scale;
      const curH = hlH * scale;
      const rx1 = Math.max(curW * 0.92 + 48, 145);
      const ry1 = Math.max(curH * 1.1 + 26, 46);
      const rx2 = Math.max(curW * 1.35 + 90, 220);
      const ry2 = Math.max(curH * 1.9 + 62, 105);

      backdrop.style.setProperty('--kh-dof-cx', `${curCx.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof-cy', `${curCy.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof-rx1', `${rx1.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof-ry1', `${ry1.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof-rx2', `${rx2.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof-ry2', `${ry2.toFixed(1)}px`);
      backdrop.style.setProperty('--kh-dof', `${(6.5 * pZoom).toFixed(2)}px`);
      viewport.style.setProperty('--kh-vig', lerp(0, 0.55, pZoom).toFixed(3));

      // 5. Continuous Sequential Multi-Line Highlighter Sweep (0.85s -> 1.65s)
      const hlRaw = clamp((t - 0.85) / 0.8, 0, 1);
      const pHl = easeOutCubic(hlRaw);

      for (const m of this.lineMetrics) {
        const span = Math.max(0.0001, m.endFrac - m.startFrac);
        const local = clamp((pHl - m.startFrac) / span, 0, 1);
        m.el.style.setProperty('--kh-fill', `${(local * 100).toFixed(1)}%`);
      }

      // 6. Subtle film grain jitter (~12fps)
      if (nowMs - this.lastGrainTs > 82) {
        this.lastGrainTs = nowMs;
        const gx = (Math.random() * 24 - 12).toFixed(1);
        const gy = (Math.random() * 24 - 12).toFixed(1);
        grain.style.setProperty('--kh-gx', `${gx}px`);
        grain.style.setProperty('--kh-gy', `${gy}px`);
      }
    }

    // ---------------- Direct Clip Export (MediaRecorder) ----------------
    async recordClip() {
      if (this.isRecording) return;

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
        this._showToast('Direct Rec requires HTTPS/localhost. Press H to hide HUD & use OBS.', 3200);
        return;
      }

      if (typeof MediaRecorder === 'undefined') {
        this._showToast('MediaRecorder unavailable. Press H to hide HUD & record with OBS.', 3200);
        return;
      }

      let displayStream = null;
      let captureVideo = null;
      let drawRaf = 0;

      try {
        if (this.framingStart) {
          this.framingStart = false;
          if (this._els?.backdrop) {
            this._els.backdrop.setAttribute('data-framing', '0');
            this._els.backdrop.setAttribute('data-dragging', '0');
          }
          if (this._startBtn) {
            this._startBtn.setAttribute('data-active', '0');
          }
        }
        this.isRecording = true;
        if (this._recBtn) this._recBtn.setAttribute('data-recording', '1');

        // Pre-warm audio destination track while in user gesture
        const audioTrack = this.audio.ensureReadyForCapture();

        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 60 },
          audio: false,
          preferCurrentTab: true,
          selfBrowserSurface: 'include'
        });
        this._activeDisplayStream = displayStream;

        captureVideo = document.createElement('video');
        captureVideo.srcObject = displayStream;
        captureVideo.muted = true;
        captureVideo.playsInline = true;
        await captureVideo.play();

        await new Promise((resolve) => {
          if (captureVideo.videoWidth > 0) return resolve();
          captureVideo.onloadedmetadata = () => resolve();
          setTimeout(resolve, 400);
        });

        const vpRect = this._els.viewport.getBoundingClientRect();
        const scaleX = captureVideo.videoWidth / Math.max(1, window.innerWidth);
        const scaleY = captureVideo.videoHeight / Math.max(1, window.innerHeight);

        const sx = Math.max(0, Math.round(vpRect.left * scaleX));
        const sy = Math.max(0, Math.round(vpRect.top * scaleY));
        const sw = Math.max(2, Math.round(vpRect.width * scaleX));
        const sh = Math.max(2, Math.round(vpRect.height * scaleY));

        // Ensure even dimensions capped at 1920px max edge for crisp 60fps encoding
        const downScale = Math.min(1, 1920 / Math.max(sw, sh));
        const outW = Math.max(2, Math.floor((sw * downScale) / 2) * 2);
        const outH = Math.max(2, Math.floor((sh * downScale) / 2) * 2);

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d', { alpha: false });

        const canvasStream = canvas.captureStream(60);
        const combinedTracks = [...canvasStream.getVideoTracks()];
        if (audioTrack) combinedTracks.push(audioTrack);
        const mixedStream = new MediaStream(combinedTracks);

        const mimeCandidates = [
          'video/mp4;codecs=avc1,mp4a.40.2',
          'video/mp4',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm'
        ];
        const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
        const recorder = new MediaRecorder(
          mixedStream,
          mimeType ? { mimeType, videoBitsPerSecond: 10_000_000 } : { videoBitsPerSecond: 10_000_000 }
        );
        this._activeRecorder = recorder;

        const chunks = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const donePromise = new Promise((resolve) => {
          recorder.onstop = () => resolve();
        });

        // Hide HUD cleanly before recording begins
        const prevHudHidden = this.hudHidden;
        this.toggleHud(true);

        const pump = () => {
          if (!this.isRecording) return;
          if (captureVideo.readyState >= 2) {
            ctx.drawImage(captureVideo, sx, sy, sw, sh, 0, 0, outW, outH);
          }
          drawRaf = requestAnimationFrame(pump);
        };
        drawRaf = requestAnimationFrame(pump);

        recorder.start(100);
        this.replay();

        // Choreography (1.65s) + 1.8s handheld drift tail, scaled by speed
        const totalRecordMs = Math.round(((1.65 + 1.8) / this.speed) * 1000);
        await new Promise((r) => setTimeout(r, totalRecordMs));

        cancelAnimationFrame(drawRaf);
        if (recorder.state === 'recording') {
          recorder.stop();
          await donePromise;
        }

        if (chunks.length > 0) {
          const finalType = recorder.mimeType || mimeType || 'video/webm';
          const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
          const blob = new Blob(chunks, { type: finalType });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `kinetic-highlight-3d-${this.preset}-${this.aspect.replace(':', 'x')}.${ext}`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          this._showToast(`Clip exported (.${ext})`, 2400);
        }

        this.toggleHud(prevHudHidden);
      } catch (err) {
        const msg = err?.name === 'NotAllowedError'
          ? 'Capture cancelled — Press H to hide HUD & record with OBS/Screen Studio'
          : 'Direct capture unavailable here — Press H to hide HUD & record with OBS';
        this._showToast(msg, 3000);
      } finally {
        cancelAnimationFrame(drawRaf);
        this.isRecording = false;
        this._activeRecorder = null;
        if (this._recBtn) this._recBtn.setAttribute('data-recording', '0');
        if (displayStream) {
          displayStream.getTracks().forEach((t) => t.stop());
        }
        this._activeDisplayStream = null;
        if (captureVideo) {
          captureVideo.srcObject = null;
        }
        this.toggleHud(false);
      }
    }

    _handleResize() {
      if (this.mode === 'stage') {
        this._measureStageLayout();
      }
    }

    _handleKeyDown(e) {
      if (this.mode !== 'stage') return;

      const targetEl = e.composedPath ? e.composedPath()[0] : e.target;
      if (targetEl && targetEl.tagName === 'INPUT') {
        if (e.code === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this._toggleColorPopover(false);
          targetEl.blur();
        }
        return;
      }

      const key = e.code;
      if (key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (this.framingStart) {
          this.setFramingMode(false);
        } else {
          this.close();
        }
      } else if (key === 'KeyH') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleHud();
      } else if (key === 'KeyM') {
        e.preventDefault();
        e.stopPropagation();
        this.toggleMute();
      } else if (key === 'KeyR' || key === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        this.replay();
      } else if (key === 'Digit1') {
        e.preventDefault();
        this.setPreset('original');
      } else if (key === 'Digit2') {
        e.preventDefault();
        this.setPreset('custom');
      } else if (key === 'Digit3') {
        e.preventDefault();
        this.setPreset('obsidian');
      } else if (key === 'Digit4') {
        e.preventDefault();
        this.setPreset('neon');
      }
    }

    close() {
      cancelAnimationFrame(this.rafId);
      clearTimeout(this._toastTimer);

      if (this._activeRecorder && this._activeRecorder.state === 'recording') {
        try {
          this._activeRecorder.stop();
        } catch (_) {}
      }
      if (this._activeDisplayStream) {
        this._activeDisplayStream.getTracks().forEach((t) => t.stop());
        this._activeDisplayStream = null;
      }
      this.isRecording = false;

      if (this._pickerCleanup) {
        this._pickerCleanup();
        this._pickerCleanup = null;
      }
      if (this._dragCleanup) {
        this._dragCleanup();
        this._dragCleanup = null;
      }

      window.removeEventListener('keydown', this._onKeyDown, true);
      window.removeEventListener('resize', this._onResize);

      this.audio.stopAll();
      this.audio.dispose();

      if (this._liveLayer && this._liveLayer.isConnected) {
        this._liveLayer.remove();
      }
      this._liveLayer = null;
      this._liveHlEls = [];

      this.isolator.release();

      if (this.host && this.host.isConnected) {
        this.host.remove();
      }
      this.host = null;
      this.shadow = null;
      this._els = null;
      this._customDot = null;
      this._customColorInput = null;
      this._customHexInput = null;
      this._customSwatches = null;
      this._colorPopover = null;
      this._startBtn = null;
      this.framingStart = false;
      this.hasCustomStartPan = false;
      this.startPan = { x: 0, y: 0 };
      this.lineBoxes = [];
      this.lineMetrics = [];
      this.mode = 'idle';
    }
  }

  const engine = new KineticEngine();

  window[GLOBAL_KEY] = {
    trigger: () => engine.trigger(),
    launchWithRange: (range) => engine.launchWithRange(range),
    enterPicker: () => engine.enterPicker(),
    close: () => engine.close(),
    isActive: () => engine.isActive()
  };

  if (window.__KINETIC_AUTO_TRIGGER__ !== false) {
    engine.trigger();
  }
})();
