/* Pixel-art night skyline (black / white / blue) used on the empty canvas and the New project page.
   Deterministic: same seed, same picture. Drawn small and scaled with image-rendering: pixelated. */
// biome-ignore-all lint: ported drawing routine, kept close to the reviewed mockup version
/* eslint-disable */
// @ts-nocheck
  const C = { black: '#000000', n0: '#02040b', n1: '#040a1a', n2: '#07132e', n3: '#0b1d45', n4: '#10285e',
    b0: '#0b3a8c', b1: '#155dfc', b2: '#2b7fff', b3: '#51a2ff', b4: '#8ec5ff', b5: '#bedbff', white: '#ffffff',
    t0: '#08080a', t1: '#0e0e11', t2: '#141418', t3: '#1c1c21', t4: '#27272a', t5: '#3f3f46' };
  function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function pixelArt(canvas: HTMLCanvasElement, opt: { px?: number; seed?: number; horizon?: number; rocket?: boolean } = {}) {
    const PX = opt.px || 4, seed = opt.seed || 7, HZ = opt.horizon || 0.78;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const ctx = canvas.getContext('2d');
    let W, H, base, stars = [], leds = [], pad = null, raf = 0, t0 = performance.now(), last = 0;

    function build() {
      const r = canvas.getBoundingClientRect();
      W = Math.max(40, Math.ceil(r.width / PX)); H = Math.max(30, Math.ceil(r.height / PX));
      canvas.width = W; canvas.height = H;
      base = document.createElement('canvas'); base.width = W; base.height = H;
      const g = base.getContext('2d'), rand = rng(seed);
      const P = (x, y, c) => { g.fillStyle = c; g.fillRect(x | 0, y | 0, 1, 1); };
      const hz = Math.round(H * HZ);
      // sky: black at the top, dithered navy bands towards the horizon
      g.fillStyle = C.black; g.fillRect(0, 0, W, H);
      const bands = [C.n0, C.n1, C.n2, C.n3, C.n4];
      const top = Math.round(hz - H * 0.42);
      for (let y = Math.max(0, top); y < hz; y++) {
        const k = (y - top) / (hz - top) * bands.length; const i = Math.min(bands.length - 1, Math.floor(k)); const f = k - i;
        for (let x = 0; x < W; x++) P(x, y, (f > 0.5 && ((x + y) & 1) && i + 1 < bands.length) ? bands[i + 1] : bands[i]);
      }
      // stars (denser at the top), a few blue ones; some twinkle
      stars = [];
      const nStars = Math.round(W * hz / 230);
      for (let i = 0; i < nStars; i++) {
        const y = Math.floor(Math.pow(rand(), 1.6) * (hz - 8)), x = Math.floor(rand() * W);
        const c = rand() < 0.15 ? C.b4 : (rand() < 0.6 ? C.white : C.b5);
        P(x, y, c);
        if (rand() < 0.22) { stars.push({ x, y, c, ph: rand() * 6.28, sp: 0.6 + rand() * 1.4 }); }
        if (rand() < 0.04 && y > 2) { P(x - 1, y, C.n3); P(x + 1, y, C.n3); P(x, y - 1, C.n3); P(x, y + 1, C.n3); }
      }
      // planet with ring
      const pr = Math.max(6, Math.round(Math.min(W, H) * 0.115)), pcx = Math.round(W * 0.74), pcy = Math.round(hz - H * 0.5);
      for (let y = -pr; y <= pr; y++) for (let x = -pr; x <= pr; x++) {
        const d = Math.hypot(x, y) / pr; if (d > 1) continue;
        const light = (-x - y) / (pr * 1.41); // light from the top-left
        let c = C.b1; if (d > 0.9) c = C.b0; else if (light > 0.45) c = ((x + y) & 1) ? C.b3 : C.b2; else if (light > 0.15) c = C.b2; else if (light < -0.35) c = ((x + y) & 1) ? C.b0 : C.b1;
        if (light > 0.62 && d < 0.75) c = ((x ^ y) & 1) ? C.b4 : C.b3;
        P(pcx + x, pcy + y, c);
      }
      for (let a = 0; a < 6.283; a += 0.004) { // ring: 2px band, tilted ellipse; the far half hides behind the planet
        for (const k of [1.8, 1.86, 1.92]) {
          const x = Math.round(pcx + Math.cos(a) * pr * k), y = Math.round(pcy + Math.sin(a) * pr * 0.36 * (k / 1.86) - Math.cos(a) * pr * 0.22);
          const far = Math.sin(a) < 0; if (far && Math.hypot(x - pcx, y - pcy) < pr + 0.5) continue;
          P(x, y, far ? (k === 1.86 ? C.b2 : C.b1) : (k === 1.86 ? C.b5 : C.b3));
        }
      }
      // back skyline (silhouettes)
      leds = [];
      const skyline = (yBase, minH, maxH, col, edge, ledP, front) => {
        let x = -2;
        while (x < W) {
          const w = 5 + Math.floor(rand() * (front ? 9 : 7)), h = minH + Math.floor(rand() * (maxH - minH));
          for (let yy = yBase - h; yy < yBase; yy++) for (let xx = x; xx < x + w; xx++) P(xx, yy, (xx === x || yy === yBase - h) ? edge : col);
          if (front && rand() < 0.35) { const ax = x + Math.floor(w / 2); for (let yy = yBase - h - 4; yy < yBase - h; yy++) P(ax, yy, C.t4); leds.push({ x: ax, y: yBase - h - 5, c: C.white, ph: rand() * 6.28, sp: 0.5, beacon: true }); }
          if (front) for (let yy = yBase - h + 2; yy < yBase - 1; yy += 2) for (let xx = x + 2; xx < x + w - 1; xx += 2) {
            const q = rand(); if (q < ledP) { const c = q < ledP * 0.55 ? C.b2 : (q < ledP * 0.8 ? C.b4 : C.white); P(xx, yy, c); if (rand() < 0.18) leds.push({ x: xx, y: yy, c, ph: rand() * 6.28, sp: 0.4 + rand() * 1.2 }); }
            else P(xx, yy, C.t2);
          }
          x += w + (front ? 1 + Math.floor(rand() * 3) : Math.floor(rand() * 2));
        }
      };
      skyline(hz, Math.round(H * 0.08), Math.round(H * 0.24), C.n1, C.n2, 0, false);
      skyline(hz, Math.round(H * 0.05), Math.round(H * 0.18), C.t1, C.t3, 0.32, true);
      // ground + glowing data lines
      for (let y = hz; y < H; y++) for (let x = 0; x < W; x++) P(x, y, y === hz ? C.t4 : ((y - hz) % 4 === 2 && (x + y * 3) % 9 === 0 ? C.n3 : C.black));
      // launch pad (left third) with its tower
      const px0 = Math.round(W * 0.3), py = hz - 1;
      for (let x = px0 - 5; x <= px0 + 5; x++) P(x, py, C.t5);
      for (let y = py - 14; y < py; y++) { P(px0 + 5, y, C.t4); if (y % 3 === 0) { P(px0 + 4, y, C.t3); P(px0 + 6, y, C.t3); } }
      leds.push({ x: px0 + 5, y: py - 15, c: C.b3, ph: 0, sp: 0.8, beacon: true });
      pad = { x: px0, y: py };
    }

    const ROCKET = ['..W..', '.WWW.', '.WBW.', '.WWW.', '.WWW.', 'WWWWW', 'W.W.W'];
    function frame(now) {
      if (!base) return;
      const t = (now - t0) / 1000;
      ctx.drawImage(base, 0, 0);
      for (const s of stars) { const v = Math.sin(t * s.sp * 2 + s.ph); if (v < -0.3) { ctx.fillStyle = C.black; ctx.fillRect(s.x, s.y, 1, 1); } else if (v > 0.85) { ctx.fillStyle = C.n3; ctx.fillRect(s.x - 1, s.y, 3, 1); ctx.fillRect(s.x, s.y - 1, 1, 3); ctx.fillStyle = C.white; ctx.fillRect(s.x, s.y, 1, 1); } }
      for (const l of leds) { const v = Math.sin(t * l.sp * 3 + l.ph); if (l.beacon ? v < 0.6 : v < -0.55) { ctx.fillStyle = l.beacon ? C.t3 : C.t2; ctx.fillRect(l.x, l.y, 1, 1); } }
      if (opt.rocket !== false && pad) {
        const cyc = 11, k = (t % cyc) / cyc;              // 11s loop: 1.5s ignition, ~6s climb, rest empty sky
        const ign = 0.14, climb = 0.7;
        let y = pad.y - 8;
        if (k > ign) { const u = Math.min(1, (k - ign) / (climb - ign)); y = pad.y - 8 - Math.round(u * u * (pad.y + 12)); }
        const x = pad.x - 2;
        if (y > -10) {
          // exhaust trail
          if (k > ign) for (let i = 1; i < 26; i++) { const ty = y + 7 + i; if (ty >= pad.y) break; if ((i + Math.floor(t * 20)) % 3 === 0) continue; ctx.fillStyle = i < 4 ? C.b4 : (i < 10 ? C.b2 : C.b0); ctx.fillRect(x + 2 + ((i * 7 + Math.floor(t * 9)) % 3) - 1, ty, 1, 1); }
          ROCKET.forEach((row, ry) => [...row].forEach((ch, rx) => { if (ch === '.') return; ctx.fillStyle = ch === 'B' ? C.b2 : C.white; ctx.fillRect(x + rx, y + ry, 1, 1); }));
          const fl = Math.floor(t * 12) % 2; ctx.fillStyle = k > ign * 0.6 ? (fl ? C.b3 : C.white) : C.t3; ctx.fillRect(x + 2, y + 7, 1, 1 + fl);
          if (k > ign * 0.6 && k < ign + 0.05) { ctx.fillStyle = C.b0; ctx.fillRect(x - 2, pad.y - 1, 9, 1); } // ignition glow on the pad
        }
      }
    }
    function loop(now) { if (now - last > 80) { frame(now); last = now; } raf = requestAnimationFrame(loop); }
    build(); frame(performance.now());
    if (!reduce) raf = requestAnimationFrame(loop);
    const ro = new ResizeObserver(() => { build(); frame(performance.now()); }); ro.observe(canvas);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
}
