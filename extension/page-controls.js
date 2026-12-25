// Controls placed on the chat page: a connection pill, the workspace above the composer and buttons inside it.
// Where they go is the provider's to say (providers/<id>/ui.js). Shadow roots are closed and handlers ignore
// untrusted events, so page scripts cannot change the permission mode.
(function (root) {
  'use strict';

  const ICONS = {
    folder: '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/>',
    shield: '<path d="M12 3a12 12 0 0 0 8.5 3a12 12 0 0 1 -8.5 15a12 12 0 0 1 -8.5 -15a12 12 0 0 0 8.5 -3"/><path d="M9 12l2 2l4 -4"/>',
    bolt: '<path d="M13 3v7h6l-8 11v-7h-6l8 -11"/>',
    arrowUp: '<path d="M12 19v-14"/><path d="M18 11l-6 -6l-6 6"/>',
    target: '<circle cx="12" cy="12" r="1"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="9"/>',
    plan: '<path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2"/><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/><path d="M9 12h6"/><path d="M9 16h6"/>',
    send: '<path d="M10 14l11 -11"/><path d="M21 3l-6.5 18a.55 .55 0 0 1 -1 0l-3.5 -7l-7 -3.5a.55 .55 0 0 1 0 -1l18 -6.5"/>',
    compact: '<path d="M12 3a9 9 0 1 0 9 9"/>',
    database: '<path d="M4 6a8 3 0 1 0 16 0a8 3 0 1 0 -16 0"/><path d="M4 6v6a8 3 0 0 0 16 0v-6"/><path d="M4 12v6a8 3 0 0 0 16 0v-6"/>',
    download: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4v12"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M12 17v.01"/><path d="M12 13.5a1.5 1.5 0 0 1 1 -1.5a2.6 2.6 0 1 0 -3 -4"/>',
    paperclip: '<path d="M15 7l-6.5 6.5a1.5 1.5 0 0 0 3 3l6.5 -6.5a3 3 0 0 0 -6 -6l-6.5 6.5a4.5 4.5 0 0 0 9 9l6.5 -6.5"/>',
    chevronDown: '<path d="M6 9l6 6l6 -6"/>',
    chevronRight: '<path d="M9 6l6 6l-6 6"/>',
    chevronLeft: '<path d="M15 6l-6 6l6 6"/>',
    check: '<path d="M5 12l5 5l10 -10"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01"/><path d="M11 12h1v4h1"/>',
    terminal: '<path d="M5 7l5 5l-5 5"/><path d="M12 17h7"/>',
    spinner: '<path d="M12 3a9 9 0 1 0 9 9"/>',
    circle: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/>',
    x:'<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>',
    clock: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M12 7v5l2 2"/>',
    ban: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M5.7 5.7l12.6 12.6"/>',
  };

  // Endless Animation backdrop: pure #000000 void with a flowing 3D twisted liquid-glass chrome/prism ribbon
  // rendered on a lightweight WebGL1 canvas (with Canvas 2D fallback). Pauses when hidden or reduced-motion.
  const AMBIENT_STYLES = `
    :host {
      position: fixed; inset: 0; z-index: -1; pointer-events: none; overflow: hidden;
      background: #000000;
    }
    canvas {
      display: block; width: 100%; height: 100%;
    }
    @media (prefers-reduced-transparency: reduce) {
      canvas { display: none; }
    }
  `;

  const AMBIENT_VS = `
    attribute vec2 a_pos;
    void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
  `;

  // Procedural 3D twisted liquid-glass ribbon inspired directly by Aleksei Vasileika's "Endless animation":
  // pure #000000 background, one sculpted sweeping S-curve crystalline liquid-glass wave with interwoven internal
  // folds, razor-sharp silver-white/cobalt-blue Fresnel rims, deep obsidian liquid interior, and localized
  // thin-film chromatic dispersion (cyan, cobalt, violet, fiery coral-red, amber, emerald) at the twist folds.
  const AMBIENT_FS = `
    precision highp float;
    uniform vec2 u_res;
    uniform float u_time;

    vec3 prism(float t) {
      vec3 base = vec3(0.40, 0.54, 0.98);
      vec3 amp  = vec3(0.50, 0.42, 0.36);
      vec3 ph   = vec3(0.06, 0.33, 0.63);
      return clamp(base + amp * cos(6.28318 * (t + ph)), 0.0, 1.0);
    }

    vec3 ribbonLayer(vec2 p, float t, float phase, float yOffset, float widthScale, float pinchShift) {
      // Sculpted diagonal spine sweeping bottom-left to top-right with left crest & twisting center pinch.
      float spine = 0.42 * p.x + yOffset
        + 0.21 * sin(p.x * 1.85 - t * 0.34 + phase)
        + 0.055 * cos(p.x * 3.45 + t * 0.24 - phase * 0.8);

      // Pinch near center-left like Endless Animation, flaring gracefully on the left crest & upper-right sweep.
      float twist = 0.5 + 0.5 * sin(p.x * 2.15 - t * 0.28 + pinchShift);
      float halfW = (0.052 + 0.25 * pow(twist, 1.35)) * widthScale;

      float d = p.y - spine;
      float nd = d / max(halfW, 0.014);
      float ad = abs(nd);

      float outside = max(ad - 1.0, 0.0);
      float outerGlow = exp(-outside * 11.0) * 0.16;
      float inside = 1.0 - smoothstep(0.955, 1.015, ad);

      // Smooth 3D liquid glass normal for chrome Fresnel contour.
      float clamped = min(ad, 0.999);
      float nz = sqrt(max(0.0, 1.0 - clamped * clamped));
      float fresnel = pow(1.0 - nz, 3.4);
      float razorRim = pow(1.0 - nz, 16.0);

      // Smooth liquid internal folds & studio specular streaks (no noisy spaghetti).
      float fold = sin(p.x * 7.5 - nd * 4.4 - t * 0.85 + phase * 1.6);
      float caustic = pow(max(0.0, 0.5 + 0.5 * sin(nd * 3.4 + fold * 0.95 + p.x * 2.8 - t * 0.55)), 6.0);
      float glossStreak = pow(max(0.0, 0.5 + 0.5 * sin(nd * 7.2 - fold * 0.7 + p.x * 5.2 - t * 0.75)), 18.0);

      // Thin-film chromatic dispersion focused at grazing Fresnel angles and the center-left twist fold.
      float filmAngle = fresnel * 1.25 + 0.22 * fold + 0.14 * p.x - t * 0.07 + phase * 0.18;
      vec3 irid = prism(filmAngle);
      float pinchZone = exp(-pow((p.x + 0.28 - 0.10 * sin(t * 0.20 + phase)) * 2.3, 2.0));
      vec3 warmPrism = vec3(1.0, 0.36, 0.22) * pinchZone * (caustic * 0.95 + fresnel * 0.45);
      vec3 chromeRim = mix(vec3(0.32, 0.66, 1.0), vec3(0.96, 0.98, 1.0), pow(fresnel, 1.4));

      // Deep glossy obsidian liquid body so the glass feels solid and sculptural on pure #000000.
      vec3 glassBody = vec3(0.008, 0.014, 0.034) * (0.35 + 0.65 * nz);
      vec3 color = glassBody
        + irid * (fresnel * 0.68 + caustic * 0.48)
        + warmPrism
        + chromeRim * (razorRim * 1.95 + glossStreak * 0.58);

      vec3 aura = mix(vec3(0.07, 0.20, 0.60), irid, 0.35) * outerGlow * (1.0 - inside);
      return color * inside + aura;
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / u_res;
      float aspect = u_res.x / max(u_res.y, 1.0);
      vec2 p = (uv - 0.5) * vec2(aspect * 1.26, 1.46);

      float t = u_time;
      vec3 col = vec3(0.0);

      // Primary Endless Animation diagonal crest + soft secondary prism under-caustic behind the lower dock
      // so the composer and bottom widgets actually refract real liquid color instead of sitting on dead black.
      col += ribbonLayer(p, t, 0.00,  0.00, 1.15, 0.20) * 0.92;
      col += ribbonLayer(p, t, 0.48,  0.02, 0.74, 1.35) * 0.66;
      col += ribbonLayer(p, t, 0.95, -0.02, 0.42, 2.55) * 0.48;
      col += ribbonLayer(p, t, 2.10, -0.34, 0.62, 0.70) * 0.34;

      col = col / (1.0 + col * 0.36);
      float vig = smoothstep(1.42, 0.22, length((uv - 0.5) * vec2(1.10, 1.02)));
      col *= mix(0.42, 0.80, vig);

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  function createAmbient() {
    const ambient = attach('dsx-ambient', AMBIENT_STYLES, '<canvas aria-hidden="true"></canvas>');
    const canvas = ambient.shadow.querySelector('canvas');
    let raf = 0;
    let started = false;
    let gl = null;
    let program = null;
    let uRes = null;
    let uTime = null;
    let ctx2d = null;
    let lastDraw = 0;
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    function reducedMotion() {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function reducedTransparency() {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
    }

    function initWebGL() {
      try {
        const context = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
        if (!context) return false;
        const compile = (type, src) => {
          const sh = context.createShader(type);
          context.shaderSource(sh, src);
          context.compileShader(sh);
          if (!context.getShaderParameter(sh, context.COMPILE_STATUS)) {
            context.deleteShader(sh);
            return null;
          }
          return sh;
        };
        const vs = compile(context.VERTEX_SHADER, AMBIENT_VS);
        const fs = compile(context.FRAGMENT_SHADER, AMBIENT_FS);
        if (!vs || !fs) return false;
        const prog = context.createProgram();
        context.attachShader(prog, vs);
        context.attachShader(prog, fs);
        context.linkProgram(prog);
        if (!context.getProgramParameter(prog, context.LINK_STATUS)) return false;
        const buf = context.createBuffer();
        context.bindBuffer(context.ARRAY_BUFFER, buf);
        context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), context.STATIC_DRAW);
        const loc = context.getAttribLocation(prog, 'a_pos');
        context.enableVertexAttribArray(loc);
        context.vertexAttribPointer(loc, 2, context.FLOAT, false, 0, 0);
        context.useProgram(prog);
        gl = context;
        program = prog;
        uRes = context.getUniformLocation(prog, 'u_res');
        uTime = context.getUniformLocation(prog, 'u_time');
        return true;
      } catch {
        return false;
      }
    }

    function resize() {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 1);
      const w = Math.max(1, Math.floor((window.innerWidth || 1280) * dpr));
      const h = Math.max(1, Math.floor((window.innerHeight || 720) * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (gl) gl.viewport(0, 0, w, h);
    }

    function drawFallback2D(t) {
      if (!ctx2d) return;
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.fillStyle = '#000000';
      ctx2d.fillRect(0, 0, w, h);
      ctx2d.save();
      ctx2d.globalCompositeOperation = 'screen';
      const layers = [
        { phase: 0, width: h * 0.14, color: 'rgba(56, 189, 248, 0.34)' },
        { phase: 1.6, width: h * 0.08, color: 'rgba(251, 113, 133, 0.24)' },
        { phase: 3.1, width: h * 0.03, color: 'rgba(240, 248, 255, 0.55)' },
      ];
      for (const layer of layers) {
        ctx2d.beginPath();
        for (let i = 0; i <= 48; i += 1) {
          const u = i / 48;
          const x = u * w;
          const y = h * (0.68 - 0.38 * u + 0.12 * Math.sin(u * 5.2 - t * 0.55 + layer.phase));
          if (i === 0) ctx2d.moveTo(x, y);
          else ctx2d.lineTo(x, y);
        }
        ctx2d.strokeStyle = layer.color;
        ctx2d.lineWidth = layer.width;
        ctx2d.lineCap = 'round';
        ctx2d.stroke();
      }
      ctx2d.restore();
    }

    function frame(now) {
      raf = 0;
      if (!ambient.host.isConnected || document.hidden || reducedTransparency()) return;
      const at = typeof now === 'number' ? now : Date.now();
      // The ribbon drifts slowly; about 30 fps is smooth enough and leaves the compositor idle between frames.
      if (lastDraw && at - lastDraw < 33) {
        if (!reducedMotion() && typeof requestAnimationFrame === 'function') {
          raf = requestAnimationFrame(frame);
        }
        return;
      }
      lastDraw = at;
      const t = (at - startMs) * 0.001;
      resize();
      if (gl && program) {
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uTime, t);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } else {
        drawFallback2D(t);
      }
      if (!reducedMotion() && typeof requestAnimationFrame === 'function') {
        raf = requestAnimationFrame(frame);
      }
    }

    function start() {
      if (!canvas || typeof canvas.getContext !== 'function') return;
      if (!started) {
        started = true;
        if (!initWebGL()) {
          try { ctx2d = canvas.getContext('2d'); } catch { ctx2d = null; }
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', () => { lastDraw = 0; if (!raf) frame(performance.now()); });
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden && !raf) frame(performance.now());
          });
        }
        // Turning reduced transparency or reduced motion off must restart the loop the frame callback stopped.
        const watchMedia = (query, onChange) => {
          if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
          const mq = window.matchMedia(query);
          if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
          else if (typeof mq.addListener === 'function') mq.addListener(onChange);
        };
        const resume = () => {
          if (raf || document.hidden || reducedTransparency()) return;
          frame(typeof performance !== 'undefined' ? performance.now() : Date.now());
        };
        watchMedia('(prefers-reduced-transparency: reduce)', () => { if (!reducedTransparency()) resume(); });
        watchMedia('(prefers-reduced-motion: reduce)', () => { if (!reducedMotion()) resume(); });
      }
      if (!raf) frame(typeof performance !== 'undefined' ? performance.now() : Date.now());
    }

    return { host: ambient.host, start };
  }

  // Smoked obsidian crystal pill controls inside the composer toolbar capsule.
  const BUTTON_STYLES = `
    :host { display: inline-flex; }
    button {
      box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
      height: var(--dsx-control-height, 30px); padding: var(--dsx-control-padding, 0 10px); border-radius: 999px; cursor: pointer; user-select: none; outline: none; position: relative;
      font: inherit; font-size: 13px; line-height: 20px; font-weight: 500; white-space: nowrap;
      color: var(--dsw-alias-label-secondary, rgba(232, 238, 252, 0.86)); background: transparent;
      border: 1px solid transparent;
      transition: border-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), background-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    button[aria-expanded="true"] {
      background-color: rgba(255, 255, 255, 0.12);
      border-color: rgba(255, 255, 255, 0.22);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
      color: #ffffff;
    }
    button:active { transform: scale(0.96); }
    button:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary, #38bdf8); }
    button[data-mode="bypass"] { color: #fda4af; background-color: rgba(244, 63, 94, 0.15); border-color: rgba(244, 63, 94, 0.34); }
    button[data-mode="plan"] { color: #fde047; background-color: rgba(253, 224, 71, 0.12); border-color: rgba(253, 224, 71, 0.30); }
    button[data-mode="workspace"] { color: #f4f7ff; }
    button.round {
      width: var(--dsx-control-height, 30px); padding: 0; border-radius: 999px;
      background-color: rgba(255, 255, 255, 0.08);
      border-color: rgba(255, 255, 255, 0.15);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
    }
    @media (hover: hover) and (pointer: fine) {
      button:hover {
        background-color: rgba(255, 255, 255, 0.10);
        border-color: rgba(255, 255, 255, 0.18);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26);
        color: #ffffff;
      }
      button[data-mode="bypass"]:hover { background-color: rgba(244, 63, 94, 0.24); border-color: rgba(251, 113, 133, 0.48); color: #fecdd3; }
      button[data-mode="plan"]:hover { background-color: rgba(253, 224, 71, 0.20); border-color: rgba(253, 224, 71, 0.48); color: #fef08a; }
      button.round:hover { background-color: rgba(255, 255, 255, 0.14); border-color: rgba(255, 255, 255, 0.26); }
    }
    /* The workspace control is drawn as a glass pill by default — custom properties cross shadow boundaries. */
    button.workspace {
      height: var(--dsx-workspace-height, 30px); padding: var(--dsx-workspace-padding, 0 10px);
      border-radius: var(--dsx-workspace-radius, 999px); font-weight: var(--dsx-workspace-weight, 500);
    }
    button.busy { opacity: 0.45; cursor: progress; }
    .muted { color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.70)); font-weight: 400; }
    .muted.effort { display: var(--dsx-effort-display, inline); }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    svg.chev { width: 12px; height: 12px; opacity: 0.78; transition: transform 170ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), opacity 140ms ease; }
    button[aria-expanded="true"] svg.chev { transform: rotate(180deg); opacity: 1; }
    button.round svg { width: 15px; height: 15px; }
    @media (prefers-reduced-motion: reduce) { button, svg.chev { transition: none; } }
  `;

  // Floating smoked-crystal top-right capsules: status readout, Galaxy Charging 3D terminal orb, update pill.
  const PILL_STYLES = `
    :host { position: fixed; top: 12px; right: calc(16px + var(--dsx-terminal-width, 0px)); z-index: 2147483000; display: flex; align-items: center; gap: 8px; }
    .term {
      display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border-radius: 999px; cursor: pointer; outline: none;
      color: #f0f4ff;
      background: var(--dsx-glass-surface, linear-gradient(168deg, rgba(255, 255, 255, 0.11) 0%, rgba(16, 20, 34, 0.42) 48%, rgba(8, 10, 18, 0.56) 100%));
      backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      -webkit-backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      border: 1px solid rgba(255, 255, 255, 0.20);
      box-shadow: var(--dsx-glass-rim, inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(255, 255, 255, 0.06)), 0 10px 26px rgba(0, 0, 0, 0.50);
      transition: background-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), border-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .term:active { transform: scale(0.95); }
    .term:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary, #38bdf8); }
    .term[aria-pressed="true"] {
      color: #ffffff;
      background: radial-gradient(circle at 50% 45%, rgba(56, 189, 248, 0.42) 0%, rgba(37, 99, 235, 0.28) 54%, rgba(10, 12, 20, 0.92) 100%);
      border-color: rgba(125, 211, 252, 0.62);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.48), 0 0 20px rgba(56, 189, 248, 0.38), 0 10px 26px rgba(0, 0, 0, 0.68);
    }
    .status {
      display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 14px; border-radius: 999px;
      font: 500 12px/16px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      font-variant-numeric: tabular-nums;
      color: #f5f7ff;
      background: var(--dsx-glass-surface, linear-gradient(168deg, rgba(255, 255, 255, 0.11) 0%, rgba(16, 20, 34, 0.42) 48%, rgba(8, 10, 18, 0.56) 100%));
      backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      -webkit-backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      border: 1px solid rgba(255, 255, 255, 0.20);
      box-shadow: var(--dsx-glass-rim, inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(255, 255, 255, 0.06)), 0 10px 26px rgba(0, 0, 0, 0.50);
      transition: border-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .status i { position: relative; width: 7px; height: 7px; flex: none; border-radius: 50%; box-shadow: 0 0 10px currentColor; transition: background-color 180ms ease; }
    .status i::after {
      content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; opacity: 0; pointer-events: none;
    }
    .status.attn i::after {
      animation: dot-pulse 2.2s var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)) infinite;
    }
    .update {
      display: inline-flex; align-items: center; height: 32px; border-radius: 999px;
      font: 500 12px/16px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: #7dd3fc;
      background: linear-gradient(180deg, rgba(20, 32, 54, 0.82) 0%, rgba(10, 14, 24, 0.90) 100%);
      backdrop-filter: var(--dsx-glass-blur, blur(22px) saturate(165%));
      -webkit-backdrop-filter: var(--dsx-glass-blur, blur(22px) saturate(165%));
      border: 1px solid rgba(125, 211, 252, 0.38);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32), 0 10px 26px rgba(0, 0, 0, 0.65);
      animation: pill-in 220ms var(--dsx-ease-spring, cubic-bezier(0.22, 1.15, 0.36, 1));
      transition: background-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), border-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .update[hidden] { display: none; }
    .update a { display: inline-flex; align-items: center; gap: 6px; height: 100%; padding: 0 6px 0 12px; color: inherit; text-decoration: none; border-radius: 999px; }
    .update button { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; margin-right: 5px; padding: 0; border: 0; border-radius: 999px; background: none; color: inherit; cursor: pointer; font: inherit; font-size: 14px; line-height: 1; transition: background-color 140ms ease, transform 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .update button:active { transform: scale(0.95); }
    .update a:focus-visible, .update button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #38bdf8); outline-offset: 2px; }
    @media (hover: hover) and (pointer: fine) {
      .term:hover {
        color: #ffffff; border-color: rgba(125, 211, 252, 0.42);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.44), inset 1px 0 0 rgba(56, 189, 248, 0.32), inset -1px 0 0 rgba(251, 113, 133, 0.20), 0 12px 30px rgba(0, 0, 0, 0.72);
      }
      .term[aria-pressed="true"]:hover {
        color: #ffffff;
        background: radial-gradient(circle at 50% 45%, rgba(56, 189, 248, 0.42) 0%, rgba(37, 99, 235, 0.28) 54%, rgba(10, 12, 20, 0.92) 100%);
        border-color: rgba(125, 211, 252, 0.62);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.48), 0 0 20px rgba(56, 189, 248, 0.38), 0 10px 26px rgba(0, 0, 0, 0.68);
      }
      .update:hover { border-color: rgba(125, 211, 252, 0.62); }
      .update button:hover { background: rgba(255, 255, 255, 0.14); }
    }
    svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    @keyframes dot-pulse { 0% { transform: scale(1); opacity: 0.6; } 100% { transform: scale(2.5); opacity: 0; } }
    @keyframes pill-in { from { opacity: 0; transform: translateY(-4px) scale(0.95); } to { opacity: 1; transform: none; } }
    @keyframes pill-fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      .status.attn i::after { animation: none; }
      .update { animation: pill-fade 140ms ease; }
      .update, .term, .status, .status i, .update button { transition: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .term, .status, .update { background: #0c0e14; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;

  // Smart Stack Concept 10 inspired dark obsidian crystal task widget docked above the composer.
  const TODO_STYLES = `
    :host { display: block; align-self: stretch; margin: 0 0 10px; }
    :host([hidden]) { display: none; }
    * { box-sizing: border-box; }
    .panel {
      position: relative; overflow: hidden; border-radius: 18px;
      font: 400 13px/20px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: var(--dsw-alias-label-primary, #f5f7ff);
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: var(--dsx-glass-surface, linear-gradient(168deg, rgba(255, 255, 255, 0.11) 0%, rgba(16, 20, 34, 0.42) 48%, rgba(8, 10, 18, 0.56) 100%));
      backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      -webkit-backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      box-shadow: var(--dsx-glass-rim, inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(255, 255, 255, 0.06)), 0 14px 36px rgba(0, 0, 0, 0.52);
    }
    .panel::before {
      content: ''; position: absolute; inset: 0; pointer-events: none;
      background: radial-gradient(220px 90px at 0% 0%, rgba(56, 189, 248, 0.14), transparent 72%);
    }
    .head {
      position: relative; z-index: 1;
      display: flex; align-items: center; gap: 8px; width: 100%; min-height: 40px; padding: 8px 14px; border: 0; cursor: pointer; text-align: left;
      font: inherit; font-weight: 500; color: inherit; background: transparent; outline: none;
      transition: background-color 140ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    @media (hover: hover) and (pointer: fine) {
      .head:hover { background: rgba(255, 255, 255, 0.06); }
    }
    .head:focus-visible { box-shadow: inset 0 0 0 2px var(--dsw-alias-brand-primary, #38bdf8); }
    .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count {
      padding: 2px 8px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.14);
      font: 500 11px/15px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums; color: #f5f7ff;
    }
    .head svg.chev { transition: transform 170ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .head[aria-expanded="false"] svg.chev { transform: rotate(-90deg); }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    svg.chev { width: 12px; height: 12px; opacity: 0.72; }
    .bar { position: relative; z-index: 1; height: 2px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
    .bar i {
      display: block; width: 100%; height: 100%;
      background: linear-gradient(90deg, #38bdf8 0%, #60a5fa 48%, #34d399 100%);
      transform-origin: left center; transform: scaleX(0);
      transition: transform 280ms var(--dsx-ease-in-out, cubic-bezier(0.77, 0, 0.175, 1));
    }
    ul { position: relative; z-index: 1; margin: 0; padding: 6px 14px 10px; list-style: none; max-height: 168px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
    ul[hidden] { display: none; }
    li { display: flex; align-items: flex-start; gap: 8px; padding: 5px 0; animation: todo-item-in 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)) both; }
    li:nth-child(2) { animation-delay: 30ms; }
    li:nth-child(3) { animation-delay: 55ms; }
    li:nth-child(4) { animation-delay: 75ms; }
    li:nth-child(5) { animation-delay: 90ms; }
    li:nth-child(6) { animation-delay: 105ms; }
    li:nth-child(n+7) { animation-delay: 115ms; }
    li .mark { margin-top: 2px; }
    li.done { color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.56)); }
    li.done .text { text-decoration: line-through; }
    li.done .mark { color: var(--dsw-alias-state-success-primary, #34d399); }
    li.active {
      font-weight: 500; color: #ffffff;
      background: linear-gradient(90deg, rgba(56, 189, 248, 0.16), rgba(56, 189, 248, 0.04));
      border: 1px solid rgba(125, 211, 252, 0.24);
      border-radius: 10px; padding: 5px 10px; margin: 2px -8px;
    }
    li.active .mark { color: #7dd3fc; animation: spin 750ms linear infinite; }
    li.pending .mark { color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.58)); }
    li .text { min-width: 0; overflow-wrap: anywhere; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes todo-item-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
    @keyframes todo-fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      li.active .mark { animation: none; }
      li { animation: todo-fade 120ms ease both; animation-delay: 0ms !important; }
      .head, .head svg.chev, .bar i { transition: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .panel { background: #0c0e14; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;

  // Smart Stack Liquid Glass telemetry dock beneath the composer: semantic frosted micro-chips,
  // tabular numerals, inline context micro-gauge, subtle update glint, and live streaming beacon.
  const STATS_STYLES = `
    :host { display: flex; justify-content: center; width: 100%; max-width: 100%; box-sizing: border-box; }
    :host([hidden]) { display: none; }
    * { box-sizing: border-box; }
    .line {
      position: relative; overflow: hidden;
      display: inline-flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 4px;
      margin: var(--dsx-stats-margin, 8px 4px 0); padding: 3px 5px; max-width: 100%;
      border-radius: 16px;
      background: var(--dsx-glass-surface, linear-gradient(168deg, rgba(255, 255, 255, 0.11) 0%, rgba(16, 20, 34, 0.42) 48%, rgba(8, 10, 18, 0.56) 100%));
      backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      -webkit-backdrop-filter: var(--dsx-glass-blur, blur(30px) saturate(200%));
      border: 1px solid rgba(255, 255, 255, 0.16);
      box-shadow: var(--dsx-glass-rim, inset 0 1px 0 rgba(255, 255, 255, 0.26), inset 0 -1px 0 rgba(255, 255, 255, 0.05)), 0 10px 26px rgba(0, 0, 0, 0.48);
      font: 400 10.5px/14px "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      color: var(--dsw-alias-label-secondary, rgba(226, 234, 252, 0.86));
      animation: stats-in 200ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
      transition: border-color 160ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), box-shadow 180ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .line.live::after {
      content: ''; position: absolute; left: 0; right: 0; top: 0; height: 1.5px; pointer-events: none;
      background: linear-gradient(90deg, transparent 0%, rgba(56, 189, 248, 0.85) 38%, rgba(255, 255, 255, 0.95) 50%, rgba(99, 102, 241, 0.85) 62%, transparent 100%);
      transform: translateX(-100%);
      animation: stats-sweep 2.2s linear infinite;
    }
    .part {
      position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      padding: 2.5px 7px; border-radius: 999px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.07);
      transition: background-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), border-color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)), color 150ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    .part::after {
      content: ''; position: absolute; inset: 0; pointer-events: none; opacity: 0;
      background: linear-gradient(105deg, transparent 20%, rgba(255, 255, 255, 0.22) 50%, transparent 80%);
      transform: translateX(-110%);
    }
    .part.tick-a::after { animation: chip-glint-a 420ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .part.tick-b::after { animation: chip-glint-b 420ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)); }
    .part .k { color: var(--dsw-alias-label-tertiary, rgba(186, 198, 228, 0.62)); font-weight: 400; }
    .part .v { color: #f5f7ff; font-weight: 500; }
    .part .sep { color: rgba(186, 198, 228, 0.34); margin: 0 1px; }
    .part.kind-llm {
      background: rgba(56, 189, 248, 0.08);
      border-color: rgba(125, 211, 252, 0.18);
    }
    .part.kind-llm .v { color: #bae6fd; }
    .part.kind-speed .v.fast { color: #7dd3fc; }
    .part.kind-ctx { gap: 6px; }
    .beacon {
      position: relative; width: 6px; height: 6px; flex: none; border-radius: 50%;
      background: #38bdf8; color: #38bdf8; box-shadow: 0 0 8px currentColor;
    }
    .beacon.idle { background: #34d399; color: #34d399; opacity: 0.85; box-shadow: 0 0 6px currentColor; }
    .beacon.live::after {
      content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; opacity: 0; pointer-events: none;
      animation: dot-pulse 1.6s var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1)) infinite;
    }
    .gauge {
      display: inline-block; width: 24px; height: 4px; border-radius: 999px; overflow: hidden; flex: none;
      background: rgba(255, 255, 255, 0.10); border: 1px solid rgba(255, 255, 255, 0.10);
    }
    .gauge i {
      display: block; width: 100%; height: 100%; border-radius: 999px;
      background: linear-gradient(90deg, #38bdf8 0%, #6366f1 100%);
      transform-origin: left center;
      transition: transform 280ms var(--dsx-ease-in-out, cubic-bezier(0.77, 0, 0.175, 1));
    }
    .gauge.warn i { background: linear-gradient(90deg, #fde047, #f59e0b); }
    .gauge.full i { background: linear-gradient(90deg, #fb7185, #f43f5e); }
    @media (hover: hover) and (pointer: fine) {
      .line:hover {
        border-color: rgba(255, 255, 255, 0.22);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 1px 0 0 rgba(125, 211, 252, 0.20), inset -1px 0 0 rgba(251, 113, 133, 0.14), 0 12px 30px rgba(0, 0, 0, 0.70);
      }
      .part:hover { background: rgba(255, 255, 255, 0.09); border-color: rgba(255, 255, 255, 0.18); }
      .part.kind-llm:hover { background: rgba(56, 189, 248, 0.14); border-color: rgba(125, 211, 252, 0.32); }
    }
    @keyframes stats-in { from { opacity: 0; transform: translateY(4px) scale(0.985); } to { opacity: 1; transform: none; } }
    @keyframes stats-fade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes stats-sweep { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
    @keyframes chip-glint-a { 0% { opacity: 0; transform: translateX(-110%); } 35% { opacity: 1; } 100% { opacity: 0; transform: translateX(110%); } }
    @keyframes chip-glint-b { 0% { opacity: 0; transform: translateX(-110%); } 35% { opacity: 1; } 100% { opacity: 0; transform: translateX(110%); } }
    @keyframes dot-pulse { 0% { transform: scale(1); opacity: 0.6; } 100% { transform: scale(2.5); opacity: 0; } }
    @media (prefers-reduced-motion: reduce) {
      .line { animation: stats-fade 120ms ease; transition: none; }
      .line.live::after, .beacon.live::after, .part.tick-a::after, .part.tick-b::after { animation: none; }
      .part, .gauge i { transition: none; }
    }
    @media (prefers-reduced-transparency: reduce) {
      .line { background: #0c0e14; backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;
  const SESSION_IN_PATH = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

  const DOT_COLORS = { ok: 'var(--dsw-alias-state-success-primary, #34d399)', warn: 'var(--dsx-warn-primary, #fbbf24)' };

  function attach(tag, styles, markup) {
    const host = document.createElement(tag);
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = styles;
    const body = document.createElement('template');
    body.innerHTML = markup;
    shadow.append(style, body.content);
    return { host, shadow };
  }

  function iconMarkup(name) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  }

  // ---- Tooltip ---------------------------------------------------------------------------------
  // The browser's own title tooltip waits about a second. the page's native buttons show theirs at
  // once, so ours does too. One bubble is shared by every control and lives on the body, where no
  // ancestor of the composer can clip it.

  const TOOLTIP_STYLES = `
    :host { position: fixed; left: 0; top: 0; z-index: 2147483001; pointer-events: none; }
    div {
      position: fixed; box-sizing: border-box; max-width: 380px; overflow-wrap: anywhere; padding: 7px 11px; border-radius: 12px;
      font: 400 12px/16px var(--ds-font-family-sans, "SF Pro Text", "Geist", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif);
      color: var(--dsw-alias-label-primary, #f4f7ff);
      background: var(--dsx-glass-elevated, linear-gradient(168deg, rgba(255, 255, 255, 0.12) 0%, rgba(16, 20, 34, 0.62) 46%, rgba(8, 11, 20, 0.72) 100%));
      backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      -webkit-backdrop-filter: var(--dsx-glass-blur-heavy, blur(42px) saturate(215%));
      border: 1px solid rgba(255, 255, 255, 0.20);
      box-shadow: var(--dsx-glass-rim, inset 0 1px 0 rgba(255, 255, 255, 0.28)), 0 14px 36px rgba(0, 0, 0, 0.56);
      transform-origin: bottom center;
      animation: tip-in-top 135ms var(--dsx-ease, cubic-bezier(0.23, 1, 0.32, 1));
    }
    div[data-side="bottom"] { transform-origin: top center; animation-name: tip-in-bottom; }
    div[data-instant] { animation: none; }
    div[hidden] { display: none; }
    @keyframes tip-in-top { from { opacity: 0; transform: translateY(3px) scale(0.96); } to { opacity: 1; transform: none; } }
    @keyframes tip-in-bottom { from { opacity: 0; transform: translateY(-3px) scale(0.96); } to { opacity: 1; transform: none; } }
    @keyframes tip-fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { div, div[data-side="bottom"] { animation: tip-fade 120ms ease; } }
    @media (prefers-reduced-transparency: reduce) {
      div { background: var(--dsx-tooltip-opaque-background, #101522); backdrop-filter: none; -webkit-backdrop-filter: none; }
    }
  `;
  const TOOLTIP_GAP_PX = 8;
  const TOOLTIP_MARGIN_PX = 8;
  const TOOLTIP_INSTANT_WINDOW_MS = 300;

  function createTooltip() {
    const tip = attach('dsx-tooltip', TOOLTIP_STYLES, '<div hidden></div>');
    const bubble = tip.shadow.querySelector('div');
    let current = null;
    let lastHiddenAt = 0;

    function place(target) {
      const rect = target.getBoundingClientRect();
      bubble.style.left = '0px';
      bubble.style.top = '0px';
      const size = bubble.getBoundingClientRect();
      // Above the control, or below it when there is no room, like the pill at the top edge.
      let top = rect.top - TOOLTIP_GAP_PX - size.height;
      let side = 'top';
      if (top < TOOLTIP_MARGIN_PX) {
        top = rect.bottom + TOOLTIP_GAP_PX;
        side = 'bottom';
      }
      bubble.dataset.side = side;
      const centered = rect.left + rect.width / 2 - size.width / 2;
      const left = Math.min(Math.max(centered, TOOLTIP_MARGIN_PX), Math.max(window.innerWidth - size.width - TOOLTIP_MARGIN_PX, TOOLTIP_MARGIN_PX));
      bubble.style.left = `${Math.round(left)}px`;
      bubble.style.top = `${Math.round(top)}px`;
    }

    // The text is cleared when hidden, so a hidden tooltip leaves nothing behind in the page.
    function hide() {
      if (current) lastHiddenAt = Date.now();
      current = null;
      bubble.hidden = true;
      bubble.textContent = '';
      delete bubble.dataset.instant;
    }

    function show(target, getText) {
      const text = getText();
      if (!text) {
        hide();
        return;
      }
      // Once one tooltip is open, hovering straight onto an adjacent control snaps without re-animating.
      const instant = Boolean(current) || (Date.now() - lastHiddenAt < TOOLTIP_INSTANT_WINDOW_MS);
      if (instant) bubble.dataset.instant = '';
      else delete bubble.dataset.instant;
      current = { target, getText };
      bubble.textContent = text;
      bubble.hidden = false;
      place(target);
    }

    // Updates the text of a tooltip that is already showing, such as after a mode change.
    function refresh() {
      if (current) show(current.target, current.getText);
    }

    function bind(target, getText) {
      target.addEventListener('mouseenter', () => show(target, getText));
      target.addEventListener('mouseleave', hide);
      target.addEventListener('focus', () => {
        if (target.matches(':focus-visible')) show(target, getText);
      });
      target.addEventListener('blur', hide);
    }

    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);

    return { host: tip.host, bind, refresh, hide };
  }

  // ---- Mode switch wave ------------------------------------------------------------------------
  // A short pixel wave across the composer when the permission mode changes: white, or red and flickering,
  // in which case it is redrawn in steps, a frame now and then drops out, the edge shimmers
  // and the red changes in strength from frame to frame. Cells are
  // dithered with a Bayer matrix and a little fixed noise, so the front reads as a detailed pixel
  // pattern instead of a smooth gradient.

  const WAVE_STYLES = `
    :host { position: fixed; z-index: 2147482999; pointer-events: none; overflow: hidden; }
    canvas { display: block; width: 100%; height: 100%; }
  `;
  const WAVE_CELL_PX = 4;
  const WAVE_DURATION_MS = 1300;
  const WAVE_LEVELS = 5;
  const FLICKER_DURATION_MS = 1100;
  const FLICKER_FRAME_MS = 45;
  const FLICKER_DROP_CHANCE = 0.2;
  const WAVE_TONES = {
    light: { rgb: [255, 255, 255], alpha: 0.6 },
    danger: { rgb: [242, 90, 90], alpha: 0.75 },
    // White would vanish on the page's light theme, so it turns into a soft grey there.
    lightOnLight: { rgb: [96, 102, 118], alpha: 0.42 },
  };
  const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

  function cellNoise(column, row) {
    let value = Math.imul(column + 1, 374761393) ^ Math.imul(row + 1, 668265263);
    value = Math.imul(value ^ (value >>> 13), 1274126177);
    return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
  }

  function backgroundBrightness(node) {
    for (let current = node; current; current = current.parentElement) {
      const match = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+%?))?\)/.exec(getComputedStyle(current).backgroundColor);
      if (match && (match[4] === undefined || parseFloat(match[4]) > 0.5)) {
        return (Number(match[1]) * 0.299 + Number(match[2]) * 0.587 + Number(match[3]) * 0.114) / 255;
      }
    }
    return 0;
  }

  // The rounded box that holds the textarea (or, on a site with a rich editor, the contenteditable) and the
  // composer buttons. Prefer the outermost card inside Depth<10 containing a Send/Submit button so an inner
  // rounded textarea wrapper inside <form> cannot hijack toolbar/stats/glow placement.
  function findComposerBox(from) {
    // Called on every mutation pass, including the ones before the composer has been drawn. A caller that has
    // nothing to measure gets nothing back rather than a throw that would abort the pass.
    if (!from) return null;
    let firstRounded = null;
    let fallback = null;
    for (let node = from.parentElement, depth = 0; node && depth < 10; node = node.parentElement, depth += 1) {
      if ((!node.querySelector('textarea') && !node.querySelector('[contenteditable="true"]')) || node.getBoundingClientRect().width < 300) continue;
      fallback = fallback || node;
      if (parseFloat(getComputedStyle(node).borderTopLeftRadius) >= 12) {
        firstRounded = firstRounded || node;
        if (typeof node.querySelector === 'function' && node.querySelector('button[aria-label*="Send" i], button[type="submit"]')) return node;
      }
    }
    return firstRounded || fallback;
  }

  function createWave() {
    const wave = attach('dsx-wave', WAVE_STYLES, '<canvas></canvas>');
    const canvas = wave.shadow.querySelector('canvas');
    const motion = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const context = canvas.getContext('2d');
    let frame = null;

    function stop() {
      if (frame) cancelAnimationFrame(frame);
      frame = null;
      wave.host.remove();
    }

    function play(origin, kind) {
      stop();
      // The updated permission label still conveys the mode change without animation.
      if (!context || motion?.matches) return;
      const box = findComposerBox(origin);
      if (!box || !document.body) return;

      const rect = box.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width < 40 || height < 20) return;

      const flicker = kind === 'danger';
      const ratio = window.devicePixelRatio || 1;
      const columns = Math.ceil(width / WAVE_CELL_PX);
      const rows = Math.ceil(height / WAVE_CELL_PX);
      const light = kind === 'light' && backgroundBrightness(box) > 0.6;
      const tone = WAVE_TONES[light ? 'lightOnLight' : kind];
      const fills = Array.from({ length: WAVE_LEVELS }, (_, level) => `rgba(${tone.rgb.join(',')},${((level + 1) / WAVE_LEVELS * tone.alpha).toFixed(3)})`);

      Object.assign(wave.host.style, {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${width}px`,
        height: `${height}px`,
        borderRadius: getComputedStyle(box).borderRadius,
      });
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      document.body.append(wave.host);

      // The wave spreads from the button that was clicked.
      const source = origin.getBoundingClientRect();
      const originX = Math.min(Math.max(source.left + source.width / 2 - rect.left, 0), width);
      const originY = Math.min(Math.max(source.top + source.height / 2 - rect.top, 0), height);
      const farthest = Math.max(
        Math.hypot(originX, originY),
        Math.hypot(width - originX, originY),
        Math.hypot(originX, height - originY),
        Math.hypot(width - originX, height - originY),
      );
      const travel = farthest + 110;
      const levels = new Uint8Array(columns * rows);
      const startedAt = performance.now();
      let lastDrawn = -FLICKER_FRAME_MS;

      function draw(now) {
        if (motion?.matches) { stop(); return; }
        const progress = Math.min((now - startedAt) / (flicker ? FLICKER_DURATION_MS : WAVE_DURATION_MS), 1);
        if (progress >= 1) {
          stop();
          return;
        }
        let strengthFactor = 1;
        if (flicker) {
          // Redrawn about every 45 ms, and now and then a frame is left empty, so it flickers.
          if (now - lastDrawn < FLICKER_FRAME_MS) {
            frame = requestAnimationFrame(draw);
            return;
          }
          lastDrawn = now;
          if (progress > 0.04 && Math.random() < FLICKER_DROP_CHANCE) {
            context.clearRect(0, 0, width, height);
            frame = requestAnimationFrame(draw);
            return;
          }
          strengthFactor = 0.55 + Math.random() * 0.45;
        }
        const front = travel * (1 - (1 - progress) ** 1.8);
        const envelope = Math.min(1, (1 - progress) * 1.7);
        levels.fill(0);

        for (let row = 0; row < rows; row += 1) {
          const y = row * WAVE_CELL_PX + WAVE_CELL_PX / 2;
          for (let column = 0; column < columns; column += 1) {
            const x = column * WAVE_CELL_PX + WAVE_CELL_PX / 2;
            // The ripple bends the front, so it is a wave rather than a perfect ring.
            const distance = Math.hypot(x - originX, y - originY) + Math.sin(x * 0.085 + y * 0.06 + progress * 9) * 5;
            const behind = front - distance;
            let strength = behind < 0 ? Math.max(0, 1 + behind / 14) : Math.exp(-behind / 42);
            strength += 0.35 * Math.max(0, 1 - Math.abs(behind - 64) / 9);
            // The border of the box catches the wave a little more, so its outline lights up.
            if (Math.min(x, width - x, y, height - y) < 7) strength += 0.3 * Math.exp(-Math.abs(behind) / 60);
            const threshold = (BAYER_4[(row & 3) * 4 + (column & 3)] / 16) * 0.7 + cellNoise(column, row) * 0.3;
            // The edge of a flickering wave shimmers: every frame each cell is nudged by chance.
            const shimmer = flicker ? (Math.random() - 0.5) * 0.7 : 0;
            levels[row * columns + column] = Math.max(0, Math.min(WAVE_LEVELS, Math.floor(Math.min(Math.max(strength * envelope * strengthFactor + shimmer, 0), 1) * WAVE_LEVELS + threshold)));
          }
        }

        context.clearRect(0, 0, width, height);
        const size = WAVE_CELL_PX - 1;
        for (let level = 1; level <= WAVE_LEVELS; level += 1) {
          context.fillStyle = fills[level - 1];
          for (let index = 0; index < levels.length; index += 1) {
            if (levels[index] === level) context.fillRect((index % columns) * WAVE_CELL_PX, Math.floor(index / columns) * WAVE_CELL_PX, size, size);
          }
        }

        frame = requestAnimationFrame(draw);
      }

      frame = requestAnimationFrame(draw);
    }

    return { play };
  }

  // The last visible composer: a textarea, or a rich editor on a site that uses one.
  function findComposerArea() {
    const visible = (area) => area.getClientRects().length > 0;
    const textareas = [...document.querySelectorAll('textarea')].filter(visible);
    if (textareas.length) return textareas[textareas.length - 1];
    const editables = [...document.querySelectorAll('[contenteditable="true"]')]
      .filter((area) => visible(area) && !area.closest('[data-dsx-ui]'));
    return editables[editables.length - 1] || null;
  }

  function chevron() {
    return iconMarkup('chevronDown').replace('<svg ', '<svg class="chev" ');
  }

  // No UI action grants permissions on its own. The content script returns the effective mode,
  // rechecking its scope at the instant of the user's request.
  function requestPermissionMode(next, state, onChangeMode, playModeWave) {
    const { MODES, permissionReason, isElevatedMode } = root.DsxMenus;
    if (!MODES.some((entry) => entry.id === next)) return null;
    if (isElevatedMode(next) && permissionReason(state)) return null;
    const before = state.mode;
    let effective;
    try { effective = onChangeMode(next); } catch { return null; }
    if (effective === next && effective !== before) {
      try { playModeWave(effective); } catch { /* Decoration must not mask the actual result. */ }
    }
    return effective;
  }

  function createPageControls({ onPickFolder, onChangeMode, onSelectWorkspace, onSetThinking, onSetMaxAutoTurns, onSetMaxToolSteps, onSetStopAfterTasks, onSetAutoContinue, onSetMaxAutoReplies, onDismissUpdate, onToggleTerminal }) {
    const { MODES, DEFAULT_WORKSPACE, basename, modeLabel, permissionReason } = root.DsxMenus;
    // The page's own layout is the provider's business: where the composer's controls go, and its file dialog.
    const provider = root.DsxProviders.current();
    const { ui } = provider;
    const ambient = provider.id === 'arena' ? createAmbient() : null;
    const pill = attach(
      'dsx-status',
      PILL_STYLES,
      `<span class="update" hidden><a target="_blank" rel="noopener noreferrer">${iconMarkup('arrowUp')}<span></span></a><button type="button" aria-label="Dismiss" data-action="dismiss-update">×</button></span><button type="button" class="term" data-action="toggle-terminal" aria-label="Terminal" aria-pressed="false">${iconMarkup('terminal')}</button><div class="status"><i></i><span></span></div>`,
    );
    const terminalButton = pill.shadow.querySelector('.term');
    const updateBox = pill.shadow.querySelector('.update');
    const updateLink = updateBox.querySelector('a');
    const updateLabel = updateBox.querySelector('a span');
    const updateClose = updateBox.querySelector('button');
    const statusLabel = pill.shadow.querySelector('.status span');
    let updateTag = '';

    // Above the composer: the workspace. Inside it: attach and the permission preset on the left, the
    // model on the right. The attach button opens the page's own file dialog.
    const workspace = attach('dsx-workspace', BUTTON_STYLES, `<button type="button" class="workspace" data-action="workspace-menu" aria-haspopup="menu" aria-expanded="false">${iconMarkup('folder')}<span class="label"></span>${chevron()}</button>`);
    const attachment = attach('dsx-composer-button', BUTTON_STYLES, `<button type="button" class="round" data-action="attach" aria-label="Attach file">${iconMarkup('paperclip')}</button>`);
    const permission = attach('dsx-composer-button', BUTTON_STYLES, '<button type="button" data-action="permission-menu" aria-haspopup="menu" aria-expanded="false"></button>');
    const model = attach('dsx-composer-button', BUTTON_STYLES, `<button type="button" data-action="model-menu" aria-haspopup="menu" aria-expanded="false"><span class="name"></span><span class="muted effort"></span>${chevron()}</button>`);

    // The workspace sits on its own row above the composer.
    const workspaceRow = document.createElement('dsx-workspace-row');
    workspaceRow.style.cssText = 'display: flex; align-items: center; gap: 2px; align-self: flex-start; margin: 0 0 8px 4px;';
    workspace.host.style.cssText = 'display: flex;';
    workspaceRow.append(workspace.host);

    // The task list, above the workspace row. Nothing shows until the model has written one.
    const todo = attach(
      'dsx-todo',
      TODO_STYLES,
      `<div class="panel"><button type="button" class="head" data-action="todo-toggle" aria-expanded="true">${iconMarkup('plan')}<span class="title">Tasks</span><span class="count"></span>${chevron()}</button><div class="bar"><i></i></div><ul></ul></div>`,
    );
    todo.host.hidden = true;
    const todoHead = todo.shadow.querySelector('.head');
    const todoTitle = todo.shadow.querySelector('.title');
    const todoCount = todo.shadow.querySelector('.count');
    const todoFill = todo.shadow.querySelector('.bar i');
    const todoList = todo.shadow.querySelector('ul');
    let todoKey = '';
    let todoFolded = false;

    // Shown only while a conversation is open, and then only when it has figures.
    const stats = attach('dsx-stats', STATS_STYLES, '<div class="line"></div>');
    stats.host.hidden = true;
    const statsLine = stats.shadow.querySelector('.line');
    let statsText = '';

    const pillBox = pill.shadow.querySelector('.status');
    const workspaceButton = workspace.shadow.querySelector('button');
    const workspaceLabel = workspace.shadow.querySelector('.label');
    const attachButton = attachment.shadow.querySelector('button');
    const permissionButton = permission.shadow.querySelector('button');
    const modelButton = model.shadow.querySelector('button');
    const modelName = model.shadow.querySelector('.name');
    const modelEffort = model.shadow.querySelector('.effort');
    const tooltip = createTooltip();
    const wave = createWave();
    let current = { mode: 'ask', permissionBlockReason: permissionReason({}), cwd: '', workspaces: [], thinking: true, maxAutoTurns: 25, maxToolSteps: 20, stopAfterTasks: true };
    // Tokens the open chat has used, and the most it can hold (null while that is not known).
    // Null, not zero: before the first measurement the chat has not been counted, and a "0" would say it is empty.
    let contextUsage = { used: null, limit: null, estimated: false };
    // What each tooltip says right now. The tooltips read it when they show, and update() fills it in.
    const tips = { terminal: 'Open the terminal', pill: '', workspace: '', permission: '', attach: 'Attach files', update: 'Open the release page. Run the new setup and the extension updates itself.' };
    tooltip.bind(terminalButton, () => tips.terminal);
    tooltip.bind(pillBox, () => tips.pill);
    tooltip.bind(updateLink, () => tips.update);
    tooltip.bind(workspaceButton, () => tips.workspace);
    tooltip.bind(permissionButton, () => tips.permission);
    tooltip.bind(attachButton, () => tips.attach);

    // The host sits in the page's own tree, so the wave can find the composer from it.
    function playModeWave(next) {
      wave.play(permission.host, 'light');
    }

    const menus = root.DsxMenus.createMenus({
      icon: iconMarkup,
      tooltip,
      getState: () => ({ ...current, context: contextUsage }),
      actions: {
        selectMode: (next) => requestPermissionMode(next, current, onChangeMode, playModeWave),
        selectWorkspace: (path) => onSelectWorkspace(path),
        addWorkspace: () => onPickFolder(),
        setThinking: (thinking) => onSetThinking(thinking),
        setMaxAutoTurns: (value) => onSetMaxAutoTurns(value),
        // The menu draws from `current` before the storage event comes back, so a toggle that keeps
        // the submenu open shows its new state on the very next render.
        setMaxToolSteps: (value) => {
          current.maxToolSteps = value;
          onSetMaxToolSteps(value);
        },
        setStopAfterTasks: (value) => {
          current.stopAfterTasks = value;
          onSetStopAfterTasks(value);
        },
        setAutoContinue: (value) => {
          current.autoContinue = value;
          onSetAutoContinue(value);
        },
        setMaxAutoReplies: (value) => {
          current.maxAutoReplies = value;
          onSetMaxAutoReplies(value);
        },
      },
    });

    // Marks which button holds a menu open, for its look and for screen readers.
    const openers = { workspace: workspaceButton, permission: permissionButton, model: modelButton };
    function syncExpanded() {
      for (const [kind, button] of Object.entries(openers)) button.setAttribute('aria-expanded', String(menus.isOpen(kind)));
    }

    // Opens a menu on its button. A second click on the same button closes it. `onClose` is what
    // happens after: by default the focus goes back to the composer when something was picked.
    function openMenu(kind, host, onClose) {
      if (menus.isOpen(kind)) {
        menus.close('toggle');
        return;
      }
      menus.open(kind, {
        anchor: host,
        box: kind === 'permission' ? findComposerBox(host) : null,
        onClose: (reason) => {
          syncExpanded();
          if (onClose) onClose(reason);
          else if (reason === 'pick' || reason === 'escape') {
            const area = findComposerArea();
            if (area) area.focus();
          }
        },
      });
      syncExpanded();
    }

    // The file dialog belongs to the page: its own attach button, or the file input behind it.
    function openFileDialog() {
      ui.composer.openFileDialog();
    }

    // Page scripts can only produce untrusted events.
    const trusted = (handler) => (event) => {
      if (event.isTrusted) handler();
    };
    terminalButton.addEventListener('click', trusted(onToggleTerminal));
    updateClose.addEventListener('click', trusted(() => onDismissUpdate(updateTag)));
    workspaceButton.addEventListener('click', trusted(() => openMenu('workspace', workspace.host)));
    permissionButton.addEventListener('click', trusted(() => openMenu('permission', permission.host)));
    modelButton.addEventListener('click', trusted(() => openMenu('model', model.host)));
    attachButton.addEventListener('click', trusted(openFileDialog));

    function update({ alive, stale, hookMissing, broken, settings, permissionBlockReason, maxAutoTurns, maxToolSteps, stopAfterTasks, autoContinue, maxAutoReplies, hostInfo, hostError, picking, pickError, update: newerRelease }) {
      const workspaces = Array.isArray(settings.workspaces) ? settings.workspaces : [];
      current = {
        mode: MODES.some((entry) => entry.id === settings.mode) ? settings.mode : 'ask',
        permissionBlockReason: permissionReason({ permissionBlockReason }),
        cwd: settings.cwd || '',
        workspaces,
        thinking: settings.thinking !== false,
        // Already normalised by the content script, where the gates read them. 0 is no limit.
        maxAutoTurns: Number.isFinite(maxAutoTurns) && maxAutoTurns >= 0 ? maxAutoTurns : 25,
        maxToolSteps: Number.isFinite(maxToolSteps) && maxToolSteps >= 0 ? maxToolSteps : 20,
        stopAfterTasks: stopAfterTasks !== false,
        autoContinue: autoContinue !== false,
        maxAutoReplies: Number.isFinite(maxAutoReplies) && maxAutoReplies >= 0 ? maxAutoReplies : 40,
      };

      // The link returns for the next release after the user closes this one. While it is hidden
      // it holds no text, so nothing is left behind in the page.
      updateTag = newerRelease && newerRelease.tag !== settings.dismissedUpdate ? newerRelease.tag : '';
      updateBox.hidden = !updateTag;
      updateLabel.textContent = updateTag ? `Update available: ${updateTag}` : '';
      if (updateTag) updateLink.href = newerRelease.url;
      else updateLink.removeAttribute('href');

      // A stale script is worse than a dead one: everything looks connected while the tab runs older code. A page
      // hook that never loaded is the same trouble from the other side — nothing rewrites the site's replies, so every
      // answer shows its tags as text — and reloading the tab is the way out of both.
      const noHook = hookMissing === true;
      // The extension answered when this tab loaded and cannot be reached any more: a reload of the extension under a
      // live tab. Reloading the tab is the only cure, and saying "Not connected" would send the user to the host.
      const lost = broken === true;
      let extensionVersion = '';
      try {
        extensionVersion = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '';
      } catch {
        // The extension context can already be gone after a reload; `!alive` handles that state.
      }
      const compat = root.DsxHostCompat
        ? root.DsxHostCompat.assess(hostInfo, extensionVersion)
        : { level: hostInfo ? 'ok' : 'none', missing: [], message: '' };
      const outdated = compat.level === 'outdated';
      const ok = Boolean(alive && hostInfo && !stale && !noHook && !lost && !outdated);
      const status = stale || !alive || noHook || lost ? 'Reload page' : !hostInfo ? 'Not connected' : outdated ? 'Host outdated' : 'Connected';
      const dot = pill.shadow.querySelector('i');
      const dotColor = ok ? DOT_COLORS.ok : DOT_COLORS.warn;
      dot.style.background = dotColor;
      dot.style.color = dotColor;
      pillBox.classList.toggle('attn', !ok);
      statusLabel.textContent = `Shell · ${status}`;
      tips.pill = noHook
        ? 'The page hook did not load, so replies show their tags as text and no call runs. Reload the tab.'
        : lost
          ? 'The extension was reloaded, so this tab can no longer reach it. Reload the tab.'
          : alive && !hostInfo
            ? ['Run node host/install.js, then restart the browser.', hostError].filter(Boolean).join('\n')
            : alive && !stale && (outdated || compat.level === 'mismatch') ? compat.message : '';

      const permissionNote = current.permissionBlockReason ? ` Workspace Write and Full access are unavailable. ${current.permissionBlockReason}` : '';
      permissionButton.setAttribute('aria-label', `Permissions: ${modeLabel(current.mode)}.${permissionNote}`);
      // The preset says what runs by itself. Two independent budgets say when the job stops: one counts
      // changes before the next approval, the other counts every tool call (reads included).
      const limit = current.maxAutoTurns;
      const limitNote = limit > 0 ? `Pauses after ${limit} changes in a row` : 'Never pauses to ask';
      const steps = current.maxToolSteps;
      const stepsNote = steps > 0 ? `Stops after ${steps} tool calls per message` : 'No tool-call limit';
      const tasksNote = current.stopAfterTasks
        ? 'Also stops when the task list is complete'
        : 'Keeps calling after the task list is complete';
      const continueNote = current.autoContinue
        ? `Keeps working by itself, up to ${current.maxAutoReplies} automatic replies per message`
        : 'Waits for you when the agent stops';
      tips.permission = `${{
        plan: 'Looks around and presents a plan. Nothing changes until you approve it',
        ask: 'Reads run by themselves in the workspace. Everything else asks first',
        workspace: 'Reads and edits run by themselves in the workspace. Commands ask first',
        bypass: 'Commands run without asking',
      }[current.mode]}. ${limitNote}. ${stepsNote}. ${tasksNote}. ${continueNote}. Click for the permission preset and the budgets.${permissionNote}`;
      permissionButton.dataset.mode = current.mode;
      permissionButton.innerHTML = `${iconMarkup('shield')}<span>${modeLabel(current.mode)}</span>${chevron()}`;

      workspaceButton.className = ['workspace', picking ? 'busy' : ''].join(' ').trim();
      workspaceLabel.textContent = current.cwd ? basename(current.cwd) : DEFAULT_WORKSPACE;
      const location = current.cwd || (hostInfo && hostInfo.home) || 'your home folder';
      workspaceButton.setAttribute('aria-label', `Workspace: ${location}`);
      tips.workspace = pickError ? `Couldn't open the folder dialog: ${pickError}` : location;

      refreshModelLabel();

      menus.refresh();
      ui.composer.sync({ thinking: current.thinking });
      tooltip.refresh();
    }

    // `text` is the finished line, figures separated by " | ", or '' for none. Drawn via DOM nodes and
    // textContent only (zero innerHTML), turning each segment into a semantic Liquid Glass telemetry chip.
    let lastStatsParts = [];
    function statSpan(className, content) {
      const span = document.createElement('span');
      span.className = className;
      span.textContent = content;
      return span;
    }

    function classifyStatPart(part) {
      if (/^LLM\b/.test(part)) return 'llm';
      if (/^TTFT\b|tok\/s/.test(part)) return 'speed';
      if (/^(In|Out)\b/.test(part)) return 'io';
      if (/^Ctx\b/.test(part)) return 'ctx';
      return 'activity';
    }

    function fillStatChip(chip, kind, part) {
      chip.replaceChildren();
      const subParts = part.split(' · ');
      if (kind === 'llm') {
        const live = part.includes('…');
        const dot = document.createElement('i');
        dot.className = live ? 'beacon live' : 'beacon idle';
        chip.append(dot);
        const val = part.replace(/^LLM\s+/, '').replace(/\s*…$/, '');
        chip.append(statSpan('k', 'LLM'), statSpan('v', val));
        return;
      }
      if (kind === 'ctx') {
        const pctMatch = /\((\d+)%\)/.exec(part);
        const raw = part.replace(/^Ctx\s+/, '');
        chip.append(statSpan('k', 'Ctx'), statSpan('v', raw));
        if (pctMatch) {
          const pct = Math.max(0, Math.min(100, Number(pctMatch[1]) || 0));
          const gauge = document.createElement('span');
          gauge.className = pct >= 85 ? 'gauge full' : pct >= 65 ? 'gauge warn' : 'gauge';
          gauge.setAttribute('aria-hidden', 'true');
          const fill = document.createElement('i');
          // Keep even 1% visibly lit on the micro-bar so the gauge reads as alive instead of empty.
          fill.style.transform = `scaleX(${pct > 0 ? Math.max(0.06, pct / 100) : 0})`;
          gauge.append(fill);
          chip.append(gauge);
        }
        return;
      }
      subParts.forEach((seg, idx) => {
        if (idx > 0) chip.append(statSpan('sep', '·'));
        const labeled = /^(TTFT avg|In|Out)\s+(.+)$/.exec(seg);
        if (labeled) {
          chip.append(statSpan('k', labeled[1]), statSpan('v', labeled[2]));
          return;
        }
        const counted = /^(\d+)\s+([a-z]+)$/i.exec(seg);
        if (counted) {
          chip.append(statSpan('v', counted[1]), statSpan('k', counted[2]));
          return;
        }
        if (/tok\/s$/.test(seg)) {
          chip.append(statSpan('v fast', seg));
          return;
        }
        chip.append(statSpan('v', seg));
      });
    }

    function setStats(text) {
      if (text === statsText) return;
      const hadStats = Boolean(statsText);
      statsText = text;
      const parts = text ? text.split(' | ') : [];
      const isLive = parts.some((part) => /^LLM\b/.test(part) && part.includes('…'));
      statsLine.className = isLive ? 'line live' : 'line';

      if (!parts.length) {
        statsLine.replaceChildren();
        lastStatsParts = [];
        stats.host.hidden = true;
        return;
      }

      // Reuse existing chip nodes in place when segment count matches so only changed chips glint cleanly.
      const existing = [...statsLine.children];
      if (existing.length !== parts.length) {
        statsLine.replaceChildren();
        parts.forEach((part) => {
          const kind = classifyStatPart(part);
          const chip = document.createElement('span');
          chip.className = `part kind-${kind}`;
          fillStatChip(chip, kind, part);
          statsLine.append(chip);
        });
      } else {
        parts.forEach((part, idx) => {
          if (part === lastStatsParts[idx]) return;
          const kind = classifyStatPart(part);
          const chip = existing[idx];
          fillStatChip(chip, kind, part);
          const phase = chip.dataset && chip.dataset.tick === 'a' ? 'b' : 'a';
          if (chip.dataset) chip.dataset.tick = phase;
          chip.className = hadStats ? `part kind-${kind} tick-${phase}` : `part kind-${kind}`;
        });
      }
      lastStatsParts = parts;
      stats.host.hidden = false;
    }

    // `tasks` is the model's list for the open chat: [{ text, status }] with status done, active or pending.
    // Drawn as text nodes only, so nothing the model wrote can be taken for markup.
    let lastTodos = [];
    function setTodos(tasks) {
      const list = Array.isArray(tasks) ? tasks : [];
      lastTodos = list;
      const key = `${todoFolded}${JSON.stringify(list)}`;
      if (key === todoKey) return;
      todoKey = key;
      todo.host.hidden = list.length === 0;
      const done = list.filter((task) => task.status === 'done').length;
      const active = list.find((task) => task.status === 'active');
      todoTitle.textContent = active && todoFolded ? active.text : 'Tasks';
      todoCount.textContent = list.length ? `${done}/${list.length}` : '';
      todoFill.style.transform = `scaleX(${list.length ? done / list.length : 0})`;
      todoHead.setAttribute('aria-expanded', String(!todoFolded));
      todoList.hidden = todoFolded;
      todoList.replaceChildren(
        ...list.map((task) => {
          const item = document.createElement('li');
          item.className = task.status;
          const mark = document.createElement('span');
          mark.className = 'mark';
          mark.innerHTML = iconMarkup(task.status === 'done' ? 'check' : task.status === 'active' ? 'spinner' : 'circle');
          const text = document.createElement('span');
          text.className = 'text';
          text.textContent = task.text;
          item.append(mark, text);
          return item;
        }),
      );
    }

    // The header folds the list up to one line, which names the task being worked on, and opens it again.
    todoHead.addEventListener('click', trusted(() => {
      todoFolded = !todoFolded;
      todoKey = '';
      setTodos(lastTodos);
    }));

    // The button in the top right row shows whether the side terminal is open.
    function setTerminalOpen(open) {
      terminalButton.setAttribute('aria-pressed', String(open));
      terminalButton.setAttribute('aria-label', open ? 'Close the terminal' : 'Open the terminal');
      tips.terminal = open ? 'Close the terminal' : 'Open the terminal';
      tooltip.refresh();
    }

    // `used` and `limit` are tokens, plus optional live run/token breakdown shown in the model panel.
    function setContext({ used, limit, estimated, input = null, output = null, reasoning = 0, turns = 0, steps = 0, toolCalls = 0, llmMs = 0, ttftMs = null, tokensPerSecond = null, generating = false, exact = false }) {
      // `used` stays null when no figure is available: 0 would claim the chat is empty.
      const next = {
        used: used === null || used === undefined ? null : Math.max(0, Number(used) || 0),
        limit: Number.isFinite(limit) && limit > 0 ? limit : null,
        estimated: estimated === true,
        input: typeof input === 'number' ? Math.max(0, input) : null,
        output: typeof output === 'number' ? Math.max(0, output) : null,
        reasoning: Number(reasoning) || 0,
        turns: Number(turns) || 0,
        steps: Number(steps) || 0,
        toolCalls: Number(toolCalls) || 0,
        llmMs: Number(llmMs) || 0,
        ttftMs: typeof ttftMs === 'number' ? ttftMs : null,
        tokensPerSecond: typeof tokensPerSecond === 'number' ? tokensPerSecond : null,
        generating: generating === true,
        exact: exact === true,
      };
      if (JSON.stringify(next) === JSON.stringify(contextUsage)) return;
      contextUsage = next;
      menus.refresh();
    }

    // Puts the controls in the page's composer and returns its rounded box. The layout is the provider's to
    // know, so it does the placing. What it hides, it hides with an attribute, which page.css turns into
    // The model row says what the page will send with, and the effort switch next to it.
    function refreshModelLabel() {
      const label = ui.modelName();
      if (modelName.textContent !== label) modelName.textContent = label;
      const effort = current.thinking ? 'On' : 'Off';
      if (modelEffort.textContent !== effort) modelEffort.textContent = effort;
      const aria = `Model: ${label}, effort ${current.thinking ? 'on' : 'off'}`;
      if (modelButton.getAttribute('aria-label') !== aria) modelButton.setAttribute('aria-label', aria);
    }

    // display: none.
    function mount() {
      if (ambient && document.body && !ambient.host.isConnected) {
        document.body.prepend(ambient.host);
        ambient.start();
      }
      if (document.body && !pill.host.isConnected) document.body.append(pill.host);
      if (document.body && !tooltip.host.isConnected) document.body.append(tooltip.host);
      // A site that keeps more than one textarea (Arena has a reCAPTCHA box and a one-character trap) says which
      // one is the composer. It is marked here because the page hook, in the page's own world, cannot read the
      // provider's selectors; it looks for this attribute before guessing.
      const area = typeof ui.composer.find === 'function' ? ui.composer.find() : null;
      if (area && !area.hasAttribute('data-dsx-composer')) area.setAttribute('data-dsx-composer', '');
      const box = ui.composer.mount(
        { attachment: attachment.host, permission: permission.host, model: model.host, workspaceRow, todo: todo.host, stats: stats.host },
        { thinking: current.thinking, findComposerBox },
      );
      // The model the site will send with can change under us — the user picks another one, or the page draws its
      // default first and the one in the address a moment later. Reading it on every mount keeps the row honest;
      // it used to be read only when a setting changed, so the first name it saw stayed on screen.
      refreshModelLabel();
      // A new chat has no id in its address: the box glows. In a conversation the stats go under it. A site whose
      // ids are not uuids answers for itself, the same way it does for the task list.
      const sessionId = (ui.sessionId && typeof ui.sessionId === 'function' ? ui.sessionId() : null) || SESSION_IN_PATH.exec(location.pathname);
      if (box) box.toggleAttribute('data-dsx-glow', !sessionId);
    }

    // The permission and model menus can also be opened from the slash menu. `onClose` runs when
    // they close, and says why.
    function openPermission(onClose) {
      if (!permission.host.isConnected) return false;
      if (!menus.isOpen('permission')) openMenu('permission', permission.host, onClose);
      return true;
    }

    function openModel(onClose) {
      if (!model.host.isConnected) return false;
      if (!menus.isOpen('model')) openMenu('model', model.host, onClose);
      return true;
    }

    return { update, mount, playModeWave, setContext, setStats, setTodos, setTerminalOpen, openPermission, openModel, openFileDialog, icon: iconMarkup };
  }

  root.DsxPageControls = { createPageControls, findComposerBox };
})(globalThis);
