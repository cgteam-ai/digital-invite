/*
 * Blush Lilac — the purple satin bow on the envelope, and its untying.
 *
 * The bow is drawn rather than a picture, so that it can really come undone: a satin ribbon
 * described by its centre line, its width, how far it is twisted about its own length and how far it arcs towards or away from the viewer. Every frame it
 * is lit like satin (a soft sheen across the width, a sharp highlight where the surface faces the
 * light), so when the shape moves the light moves over it the way it does on real ribbon.
 *
 * The untie, after the wax seal is lifted off:
 *   1. each loop is drawn in through the knot, the tail on that side growing as it does;
 *   2. the knot comes loose and the two halves sag a little;
 *   3. each half is drawn back out along its own path, as when a ribbon is slid off a parcel: the
 *      cut end runs up the tail, through where the knot was and away along the band to the edge.
 * Then the template opens the flap.
 *
 * Geometry is in ribbon widths, origin at the knot (the flap's point), x right, y down.
 */
(function () {
  'use strict';

  // The dusty purple of the couple's reference card, sampled from it: about rgb(160,140,156) where
  // the band lies flat, highlights near rgb(223,207,224), plum shadows near rgb(73,49,66).
  const PURPLE = { deep: [84, 60, 84], base: [178, 157, 178], hi: [240, 230, 242] };
  const norm = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const LIGHT = norm([-0.42, -0.62, 0.66]);              // upper left, in front of the envelope
  const HALF  = norm([LIGHT[0], LIGHT[1], LIGHT[2] + 1]); // half-way to the viewer, for the highlight
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => { t = clamp(t); return t * t * (3 - 2 * t); };
  const easeInOut = t => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  const span = (now, from, to) => clamp((now - from) / (to - from));

  // ── Satin shading ──────────────────────────────────────────────────────────────────────────
  // The colour of the ribbon surface whose normal is n (unit, facing the viewer).
  function shade(n, pal) {
    const d = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
    const h = Math.max(0, n[0] * HALF[0] + n[1] * HALF[1] + n[2] * HALF[2]);
    const spec = Math.pow(h, 46) * .85 + Math.pow(h, 7) * .16;    // sharp satin highlight + soft sheen
    const k = clamp(.3 + d * .85);
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      const c = lerp(pal.deep[i], pal.base[i], k);
      out[i] = lerp(c, pal.hi[i], clamp(spec));
    }
    return out;
  }
  // Surface normal at a point of the ribbon: tangent (tx, ty), twist about the length, arc along it.
  function normalAt(tx, ty, twist, arc) {
    const a = Math.cos(twist), b = -Math.sin(twist);        // N = a·Z + b·n2   (n2 = in-plane normal)
    const ca = Math.cos(arc), sa = Math.sin(arc);           // arc: Z tilts towards the tangent
    let n = [a * sa * tx + b * -ty, a * sa * ty + b * tx, a * ca];
    if (n[2] < 0) n = [-n[0], -n[1], -n[2]];                // its other face (satin both sides)
    return n;
  }
  const rgb = (c, m = 1) => `rgb(${(c[0] * m) | 0},${(c[1] * m) | 0},${(c[2] * m) | 0})`;
  // Across the width the ribbon is very slightly cupped, so its sheen has a soft shape to it.
  const CUP = .32;
  const STOPS = [[0, -1, .9], [.1, -.8, .98], [.5, 0, 1], [.9, .8, .98], [1, 1, .9]];

  // ── Centre line ────────────────────────────────────────────────────────────────────────────
  // Control points {x, y, tw, arc, ws}; sampled with a centripetal Catmull-Rom (no cusps or
  // overshoot even where points crowd together, as a loop being drawn in does).
  function sample(ctrl, step) {
    const P = [];
    for (const p of ctrl) {                                  // drop coincident points
      const q = P[P.length - 1];
      if (!q || Math.hypot(p.x - q.x, p.y - q.y) > .05) P.push(p);
      else Object.assign(q, { tw: p.tw, arc: p.arc, ws: p.ws });
    }
    if (P.length < 2) return [];
    const ext = [P[0], ...P, P[P.length - 1]];
    const out = [];
    for (let i = 1; i < ext.length - 2; i++) {
      const p0 = ext[i - 1], p1 = ext[i], p2 = ext[i + 1], p3 = ext[i + 2];
      const d01 = Math.max(1e-4, Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y)));
      const d12 = Math.max(1e-4, Math.sqrt(Math.hypot(p2.x - p1.x, p2.y - p1.y)));
      const d23 = Math.max(1e-4, Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y)));
      const tan = (a, b, c, da, db) => ((b - a) / da - (c - a) / (da + db) + (c - b) / db) * db;
      const m1x = tan(p0.x, p1.x, p2.x, d01, d12), m1y = tan(p0.y, p1.y, p2.y, d01, d12);
      const m2x = (p2.x - p1.x) / d12 - (p3.x - p1.x) / (d12 + d23) + (p3.x - p2.x) / d23;
      const m2y = (p2.y - p1.y) / d12 - (p3.y - p1.y) / (d12 + d23) + (p3.y - p2.y) / d23;
      const t2x = m2x * d12, t2y = m2y * d12;
      const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const n = Math.max(1, Math.ceil(len / (p1.step || step)));
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t;
        const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
        const s = smooth(t);
        out.push({
          x: h00 * p1.x + h10 * m1x + h01 * p2.x + h11 * t2x,
          y: h00 * p1.y + h10 * m1y + h01 * p2.y + h11 * t2y,
          tw: lerp(p1.tw || 0, p2.tw || 0, s), arc: lerp(p1.arc || 0, p2.arc || 0, s),
          ws: lerp(p1.ws == null ? 1 : p1.ws, p2.ws == null ? 1 : p2.ws, s)
        });
      }
    }
    const last = P[P.length - 1];
    out.push({ x: last.x, y: last.y, tw: last.tw || 0, arc: last.arc || 0, ws: last.ws == null ? 1 : last.ws });
    return out;
  }

  // ── Drawing ────────────────────────────────────────────────────────────────────────────────
  // Cross-sections of a strand (points in screen pixels, w the ribbon width in pixels): centre,
  // unit tangent, half-width vector.
  function sections(pts, w) {
    const n = pts.length, sec = new Array(n);
    for (let i = 0; i < n; i++) {                            
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let tx = b.x - a.x, ty = b.y - a.y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const half = w * .5 * pts[i].ws;
      const c = Math.cos(pts[i].tw);
      const hx = -ty * half * c, hy = tx * half * c;
      sec[i] = { x: pts[i].x, y: pts[i].y, tx, ty, hx, hy, p: pts[i] };
    }
    return sec;
  }
  // The strand's outline (for its shadow).
  function outline(ctx, sec, sc) {
    const n = sec.length;
    for (let i = 0; i < n; i++) ctx[i ? 'lineTo' : 'moveTo']((sec[i].x + sec[i].hx) * sc, (sec[i].y + sec[i].hy) * sc);
    for (let i = n - 1; i >= 0; i--) ctx.lineTo((sec[i].x - sec[i].hx) * sc, (sec[i].y - sec[i].hy) * sc);
    ctx.closePath();
  }
  function drawStrand(ctx, sec, w, pal, alpha, opts) {
    const n = sec.length;
    if (n < 2 || alpha <= .003) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    // The ribbon itself: one quad per step, each with the sheen across its width.
    const ov = .7;                                          // overlap so no hairline shows between quads
    let cols = null;                                        // the sheen, reused for the next slice
    for (let i = 0; i < n - 1; i++) {
      const s = sec[i], t = sec[i + 1], p = s.p;
      const lx = s.x + s.hx, ly = s.y + s.hy, rx = s.x - s.hx, ry = s.y - s.hy;
      const nx = t.x + t.tx * ov, ny = t.y + t.ty * ov;
      let fill;
      if (Math.hypot(s.hx, s.hy) < .35) {
        fill = rgb(shade(normalAt(s.tx, s.ty, p.tw, p.arc), pal), .9);
      } else {
        const g = ctx.createLinearGradient(lx, ly, rx, ry);
        if (!cols || i % 2 === 0) cols = STOPS.map(([, u, m]) => rgb(shade(normalAt(s.tx, s.ty, p.tw + u * CUP, p.arc), pal), m));
        for (let k = 0; k < STOPS.length; k++) g.addColorStop(STOPS[k][0], cols[k]);
        fill = g;
      }
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(nx + t.hx, ny + t.hy);
      ctx.lineTo(nx - t.hx, ny - t.hy);
      ctx.lineTo(rx, ry);
      ctx.closePath();
      ctx.fill();
    }
    // A dovetail cut at the free end of a tail.
    if (opts.vcut) {
      const e = sec[n - 1], d = w * .55;
      const g = ctx.createLinearGradient(e.x + e.hx, e.y + e.hy, e.x - e.hx, e.y - e.hy);
      for (const [pos, u, m] of STOPS) g.addColorStop(pos, rgb(shade(normalAt(e.tx, e.ty, e.p.tw + u * CUP, e.p.arc), pal), m));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(e.x + e.hx - e.tx * .5, e.y + e.hy - e.ty * .5);
      ctx.lineTo(e.x + e.hx + e.tx * d, e.y + e.hy + e.ty * d);
      ctx.lineTo(e.x + e.tx * d * .15, e.y + e.ty * d * .15);
      ctx.lineTo(e.x - e.hx + e.tx * d, e.y - e.hy + e.ty * d);
      ctx.lineTo(e.x - e.hx - e.tx * .5, e.y - e.hy - e.ty * .5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  // ── The bow ────────────────────────────────────────────────────────────────────────────────
  // One half of the ribbon (side = -1 left, +1 right): the band coming in from that edge, its loop
  // and its tail, as one continuous strand. `st` is the state of the untie at this moment.
  function halfBow(side, E, st, time) {
    const s = side, R = s > 0;
    const lam = R ? st.loopR : st.loopL;                     // 1 = loop as tied, 0 = drawn in
    const pull = 1 - lam;
    const sag = st.sag, fall = st.fall;
    const live = st.live;                                    // 0 at rest, 1 while it moves
    const pts = [];
    const P = (x, y, tw = 0, arc = 0, ws = 1, step) => pts.push({ x: x * s, y, tw: tw * s, arc, ws, step });

    // the band, from beyond the screen edge to the knot
    P(-E, 0, 0, 0, 1, 14); P(-E * .55, 0, 0, 0, 1, 10); P(-3.2, 0, 0, 0, 1, 6); P(-1.1, .02); P(-.35, .03);

    // the loop, scaled in towards the knot as it is drawn through
    const lc = { x: -.25, y: -.05 };
    const L = (x, y, tw, arc) => {
      // a loop being pulled also turns slightly, its far end swinging down towards the tail
      const k = lam, rot = pull * .35;
      let dx = (x - lc.x) * k, dy = (y - lc.y) * k;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      [dx, dy] = [dx * cr + dy * sr, -dx * sr + dy * cr];
      P(lc.x + dx, lc.y + dy, tw * (.4 + .6 * k) + live * .25 * Math.sin(time * 5 + x), arc * k);
    };
    const asym = R ? 1.06 : 1;                               // hand-tied: never quite symmetrical
    L(-1.3, -.7, .2, .6);
    L(-2.7 * asym, -1.6, .35, .5);
    L(-4.05 * asym, -1.75, .7, .2);
    L(-4.9 * asym, -.95, 1.15, -.1);
    L(-4.6 * asym, .2, 1.0, -.45);
    L(-3.0, .7, .5, -.6);
    L(-1.3, .45, .2, -.4);
    L(-.3, .14, 0, 0);

    // the tail, longer by what the loop gave up, swaying while it moves
    const base = { x: -.32, y: .5 };
    const grow = 1 + .32 * pull;
    const tail = R
      ? [[-1.15, 1.9, .25], [-2.3, 3.7, .7], [-2.95, 5.6, .35], [-3.1, 7.4, -.35], [-3.6, 8.9, -.1]]
      : [[-1.3, 2.0, .3], [-2.55, 3.8, .75], [-3.25, 5.75, .3], [-3.35, 7.6, -.4], [-3.95, 9.1, -.15]];
    P(base.x, base.y, .1, 0);
    tail.forEach(([x, y, tw], j) => {
      const f = (j + 1) / tail.length;
      let tx = base.x + (x - base.x) * grow, ty = base.y + (y - base.y) * grow;
      tx += live * Math.sin(time * 3.1 + j * 1.3 + (R ? 1 : 0)) * .22 * f;   // sway
      tx -= sag * .5 * f;                                    // loosened: the tail swings outward
      P(tx, ty, tw + live * .45 * Math.sin(time * 4.2 + j * .9), 0);
    });

    // loosened: the middle sags a little, the ribbon turning loosely on itself
    for (const p of pts) {
      const ax = Math.abs(p.x);
      p.y += sag * .9 * Math.exp(-Math.pow(ax / 4, 2));
      p.tw += sag * .45 * Math.sin(ax * .9 + time * 2) * s;
    }
    return pts;
  }

  // The knot: a short wrap round the middle, rounded top to bottom.
  function knot(st) {
    const k = 1 - st.sag * .6, y = st.sag * 1.2;
    return [
      { x: -.02, y: -.62 * k + y, tw: 0, arc: 1.05, ws: 1.02 },
      { x: 0, y: y, tw: .05, arc: 0, ws: 1.08 },
      { x: .02, y: .66 * k + y, tw: 0, arc: -1.05, ws: 1.02 }
    ];
  }

  // A strand drawn back along itself by d pixels from its free end (it is pulled from the edge end):
  // what is left is the part from the edge up to length L - d.
  function pullBack(pts, d) {
    if (d <= 0 || pts.length < 2) return pts;
    let L = 0;
    const acc = [0];
    for (let i = 1; i < pts.length; i++) acc.push(L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const keep = L - d;
    if (keep <= 2) return [];
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      if (acc[i] <= keep) { out.push(pts[i]); continue; }
      const a = pts[i - 1], b = pts[i], t = (keep - acc[i - 1]) / ((acc[i] - acc[i - 1]) || 1);
      out.push({ ...b, x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
      break;
    }
    return out;
  }

  // ── The controller ─────────────────────────────────────────────────────────────────────────
  const R = {
    canvas: null, ctx: null, pal: PURPLE, W: 0, H: 0, dpr: 1,
    cx: 0, cy: 0, w: 32, raf: 0,
    state: { loopL: 1, loopR: 1, sag: 0, fall: 0, knot: 1, live: 0 },

    enable(stage) {
      if (!this.canvas) {
        this.canvas = document.createElement('canvas');
        this.canvas.className = 'rib-canvas';
        this.canvas.setAttribute('aria-hidden', 'true');
        stage.querySelector('.env-ribbon').appendChild(this.canvas);
        this.ctx = this.canvas.getContext('2d');
      }
    },
    get on() { return !!this.canvas; },

    // Called by drawEnvelope() with the knot position and the classic ribbon's scale.
    layout(stage, cx, cy, k) {
      if (!this.canvas) return;
      if (cx != null) { this.cx = cx; this.cy = cy; this.w = 38 * k; }
      this.W = stage.clientWidth; this.H = stage.clientHeight;
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      this.render(0);
    },

    render(time) {
      const { ctx, W, H, dpr, w } = this;
      if (!ctx || !W) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const st = this.state;
      const E = (W / 2) / w + 3;                             // band reaches past the screen edges
      const toPx = pts => pts.map(p => ({ ...p, x: this.cx + p.x * w, y: this.cy + p.y * w }));
      const alpha = 1 - smooth((st.fall - .75) / .25);
      // each half, then the knot on top of both
      const strands = [];
      for (const side of [-1, 1]) {
        let pts = sample(toPx(halfBow(side, E, st, time)), 3.2);
        if (st.fall > 0) {
          let L = 0;
          for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
          pts = pullBack(pts, st.fall * L);
        }
        strands.push({ sec: sections(pts, w), a: alpha, vcut: true });
      }
      if (st.knot > .01) {
        const kp = toPx(knot(st)).map(p => ({ ...p, ws: p.ws * (.55 + .45 * st.knot) }));
        strands.push({ sec: sections(sample(kp, 2), w), a: alpha * clamp(st.knot * 1.4) });
      }
      // The soft shadow on the paper: the outline laid down three times, a little further each
      // time. No blur filter and no second canvas, both of which cost a phone dearly every frame.
      ctx.save();
      ctx.fillStyle = 'rgb(74,53,32)';
      for (const [dy, a] of [[.05, .06], [.13, .05], [.24, .035]]) {
        ctx.globalAlpha = a * alpha;
        ctx.translate(0, w * dy);
        for (const s of strands) if (s.sec.length > 1 && s.a > .3) { ctx.beginPath(); outline(ctx, s.sec, 1); ctx.fill(); }
        ctx.translate(0, -w * dy);
      }
      ctx.restore();
      for (const s of strands) drawStrand(ctx, s.sec, w, this.pal, s.a, { vcut: s.vcut });
    },

    // The whole untie. Times in ms from the tap; the CSS lifts the seal over the first 0.5 s.
    // The ribbon as it is t ms after the tap.
    frame(t) {
      const st = this.state;
      st.live  = smooth(span(t, 150, 650)) * (1 - smooth(span(t, 1900, 2400)));
      st.loopL = 1 - easeInOut(span(t, 300, 1150));
      st.loopR = 1 - easeInOut(span(t, 430, 1280));
      st.knot  = 1 - smooth(span(t, 1150, 1550));
      st.sag   = easeInOut(span(t, 1150, 1700));
      st.fall  = Math.pow(span(t, 1500, 2350), 1.7);      // drawn out, gathering speed
      this.render(t / 1000);
    },
    END: 2400,

    play(done) {
      const t0 = performance.now();
      const tick = now => {
        const t = now - t0;
        this.frame(t);
        if (t < this.END) this.raf = requestAnimationFrame(tick);
        else { this.canvas.style.visibility = 'hidden'; if (done) done(); }
      };
      this.raf = requestAnimationFrame(tick);
    }
  };

  window.RibbonUntie = R;
})();
