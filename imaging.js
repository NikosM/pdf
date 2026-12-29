// Επεξεργασία εικόνας: εντοπισμός χαρτιού, ίσιωμα, φίλτρα. Τρέχει σε Web Worker (ή απευθείας, αν δεν υπάρχει).
var Imaging = (() => {
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  // ---------- εντοπισμός άκρων ----------
  function otsu(g) {
    const h = new Float64Array(256); let sum = 0;
    for (const v of g) { h[v]++; sum += v; }
    let wB = 0, sB = 0, best = 0, t = 127;
    for (let i = 0; i < 256; i++) {
      wB += h[i]; if (!wB) continue;
      const wF = g.length - wB; if (!wF) break;
      sB += i * h[i];
      const d = sB / wB - (sum - sB) / wF, v = wB * wF * d * d;
      if (v > best) { best = v; t = i; }
    }
    return t;
  }
  function blur(g, w, h) {
    const o = new Uint8Array(g);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = (g[i - w - 1] + g[i - w] + g[i - w + 1] + g[i - 1] + g[i] + g[i + 1] + g[i + w - 1] + g[i + w] + g[i + w + 1]) / 9;
    }
    return o;
  }
  function erode(m, w, h) {
    const o = new Uint8Array(m.length);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      o[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w];
    }
    return o;
  }
  // Ομαλές περιοχές που τις χωρίζει από το φόντο μια γραμμή έντονης αλλαγής
  function inside(g, w, h, t) {
    const m = new Uint8Array(w * h), st = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x; m[i] = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w]) < t ? 1 : 0;
    }
    const kill = i => { if (m[i]) { m[i] = 0; st.push(i); } };
    for (let x = 1; x < w - 1; x++) { kill(w + x); kill((h - 2) * w + x); }
    for (let y = 1; y < h - 1; y++) { kill(y * w + 1); kill(y * w + w - 2); }
    while (st.length) { const i = st.pop(); kill(i - 1); kill(i + 1); kill(i - w); kill(i + w); }
    return m;
  }
  // Κυρτό περίβλημα της μεγαλύτερης φωτεινής περιοχής
  function largestHull(m, w, h) {
    const seen = new Uint8Array(m.length), stack = new Int32Array(m.length);
    let best = null, bestN = 0;
    for (let s = 0; s < m.length; s++) {
      if (!m[s] || seen[s]) continue;
      const lo = new Int32Array(h).fill(w), hi = new Int32Array(h).fill(-1);
      let sp = 0, n = 0; stack[sp++] = s; seen[s] = 1;
      while (sp) {
        const i = stack[--sp], x = i % w, y = (i / w) | 0; n++;
        if (x < lo[y]) lo[y] = x; if (x > hi[y]) hi[y] = x;
        if (x && m[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
        if (x < w - 1 && m[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
        if (y && m[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
        if (y < h - 1 && m[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
      }
      if (n > bestN) { bestN = n; best = { lo, hi }; }
    }
    if (!best) return [];
    const p = [];
    for (let y = 0; y < h; y++) if (best.hi[y] >= 0) { p.push({ x: best.lo[y], y }); if (best.hi[y] > best.lo[y]) p.push({ x: best.hi[y], y }); }
    p.sort((a, b) => a.x - b.x || a.y - b.y);
    const cr = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x), half = pts => {
      const s = [];
      for (const q of pts) { while (s.length > 1 && cr(s[s.length - 2], s[s.length - 1], q) <= 0) s.pop(); s.push(q); }
      s.pop(); return s;
    };
    return half(p).concat(half(p.slice().reverse()));
  }
  const area = q => Math.abs(q.reduce((s, a, i) => { const b = q[(i + 1) % q.length]; return s + a.x * b.y - b.x * a.y; }, 0)) / 2;
  // Αφαιρεί πλευρές του περιβλήματος (προεκτείνοντας τις γειτονικές) μέχρι να μείνουν τέσσερις
  function hullToQuad(hull) {
    const p = hull.slice();
    while (p.length > 4) {
      let bi = -1, bc = Infinity, bp;
      for (let i = 0; i < p.length; i++) {
        const n = p.length, a = p[(i + n - 1) % n], b = p[i], c = p[(i + 1) % n], d = p[(i + 2) % n];
        const r = { x: b.x - a.x, y: b.y - a.y }, s = { x: c.x - d.x, y: c.y - d.y }, k = r.x * s.y - r.y * s.x;
        if (Math.abs(k) < 1e-9) continue;
        const t = ((d.x - a.x) * s.y - (d.y - a.y) * s.x) / k, u = ((d.x - a.x) * r.y - (d.y - a.y) * r.x) / k;
        if (t < 1 || u < 1) continue;
        const x = { x: a.x + r.x * t, y: a.y + r.y * t }, cost = area([b, x, c]);
        if (cost < bc) { bc = cost; bi = i; bp = x; }
      }
      if (bi < 0) return null;
      const j = (bi + 1) % p.length; p[bi] = bp; p.splice(j, 1);
    }
    return p.length === 4 ? p : null;
  }
  function order(q) {
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    const s = q.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    let k = 0; for (let i = 1; i < 4; i++) if (s[i].x + s[i].y < s[k].x + s[k].y) k = i;
    return [0, 1, 2, 3].map(i => s[(k + i) % 4]);
  }
  function convex(q) {
    let sg = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], z = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(z) < 1e-9 || (sg && Math.sign(z) !== sg)) return false;
      sg = Math.sign(z);
    }
    return true;
  }
  // img: μικρή εικόνα RGBA (~320px). Επιστρέφει γωνίες 0..1 ή null.
  function detect({ data, w, h }) {
    const N = w * h, lum = new Uint8Array(N), pap = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2], l = .299 * r + .587 * g + .114 * b;
      lum[i] = l; pap[i] = clamp(l - .8 * (Math.max(r, g, b) - Math.min(r, g, b)), 0, 255);
    }
    let best = null, bs = 0, grow = 0;
    for (const src of [lum, pap]) {
      const g = blur(blur(src, w, h), w, h), t = otsu(g), masks = [];
      for (const d of [0, 15, 30, -15]) {
        const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = g[i] > t + d ? 1 : 0;
        masks.push([erode(erode(m, w, h), w, h), .2]);
      }
      for (const d of [5, 8, 12, 18]) masks.push([inside(g, w, h, d), 1.2]); // λευκό χαρτί σε ανοιχτόχρωμο τραπέζι
      for (const [m, out] of masks) {
        const hull = largestHull(m, w, h); if (hull.length < 4) continue;
        let q = hullToQuad(hull); if (!q || !convex(q)) continue;
        q = order(q);
        const A = area(q) / N, fit = area(hull) / area(q);
        if (A < .12 || A > .97 || fit < .85) continue;
        if (q.some(p => p.x < -w * .06 || p.y < -h * .06 || p.x > w * 1.06 || p.y > h * 1.06)) continue;
        // πόσο έντονη είναι η αλλαγή φωτεινότητας κατά μήκος των πλευρών
        const cx = (q[0].x + q[2].x) / 2, cy = (q[0].y + q[2].y) / 2; let e = 0, n = 0;
        for (let i = 0; i < 4; i++) {
          const a = q[i], b = q[(i + 1) % 4], L = dist(a, b); let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
          if ((cx - a.x) * nx + (cy - a.y) * ny < 0) { nx = -nx; ny = -ny; }
          for (let k = 1; k < 20; k++) {
            const x = a.x + (b.x - a.x) * k / 20, y = a.y + (b.y - a.y) * k / 20, at = o => {
              const X = Math.round(x + nx * o), Y = Math.round(y + ny * o);
              return X < 0 || Y < 0 || X >= w || Y >= h ? -1 : g[Y * w + X];
            };
            const I = at(3), O = at(-6); n++; if (I >= 0 && O >= 0 && I - O > 12) e++;
          }
        }
        const s = fit * fit * (.25 + e / n) * Math.sqrt(A);
        if (e / n > .45 && s > bs) { bs = s; best = q; grow = out; }
      }
    }
    if (!best) return null;
    // η διάβρωση «έφαγε» 2px: άνοιξε ξανά ελάχιστα
    const cx = best.reduce((s, p) => s + p.x, 0) / 4, cy = best.reduce((s, p) => s + p.y, 0) / 4;
    return best.map(p => ({ x: clamp((p.x + .5 + grow * Math.sign(p.x - cx)) / w, 0, 1), y: clamp((p.y + .5 + grow * Math.sign(p.y - cy)) / h, 0, 1) }));
  }

  // ---------- ίσιωμα ----------
  // Προοπτικός μετασχηματισμός από μοναδιαίο τετράγωνο σε τετράπλευρο
  function homography(q) {
    const [a, b, c, d] = q, sx = a.x - b.x + c.x - d.x, sy = a.y - b.y + c.y - d.y;
    const x1 = b.x - c.x, x2 = d.x - c.x, y1 = b.y - c.y, y2 = d.y - c.y, k = x1 * y2 - x2 * y1;
    const g = (sx * y2 - x2 * sy) / k, h = (x1 * sy - sx * y1) / k;
    return [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x, b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y, g, h];
  }
  // Πραγματικές αναλογίες του χαρτιού (πλάτος/ύψος) από την προοπτική· 0 αν δεν βγαίνουν με ασφάλεια
  function aspect(q, w, h) {
    const m = homography(q.map(p => ({ x: (p.x - w / 2) / w, y: (p.y - h / 2) / w }))), g = m[6], k = m[7];
    if (Math.abs(g * k) < .004) return 0;
    const f2 = -(m[0] * m[1] + m[3] * m[4]) / (g * k); if (!(f2 > .3 && f2 < 6)) return 0;
    return Math.sqrt((m[0] ** 2 / f2 + m[3] ** 2 / f2 + g * g) / (m[1] ** 2 / f2 + m[4] ** 2 / f2 + k * k));
  }
  function warp({ data, w, h }, quad, rot, max) {
    const q = quad.map(p => ({ x: p.x * w, y: p.y * h }));
    let W = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), H = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const ar = aspect(q, w, h), cur = W / H;
    if (ar && Math.abs(Math.log(ar / cur)) < .3) { if (ar > cur) W = H * ar; else H = W / ar; }
    const s = Math.min(1, max / Math.max(W, H)); W = Math.max(8, Math.round(W * s)); H = Math.max(8, Math.round(H * s));
    const m = homography(q), sw = rot % 2 ? H : W, sh = rot % 2 ? W : H, out = new Uint8ClampedArray(sw * sh * 4);
    // σε σμίκρυνση παίρνουμε μέσο όρο 2x2 δειγμάτων για καθαρά γράμματα
    const S = s < .75 ? [[.25, .25], [.75, .25], [.25, .75], [.75, .75]] : [[.5, .5]], K = S.length;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < K; k++) {
        const u = (x + S[k][0]) / W, v = (y + S[k][1]) / H, z = m[6] * u + m[7] * v + 1;
        const fx = clamp((m[0] * u + m[1] * v + m[2]) / z - .5, 0, w - 1.001), fy = clamp((m[3] * u + m[4] * v + m[5]) / z - .5, 0, h - 1.001);
        const X = fx | 0, Y = fy | 0, p = fx - X, t = fy - Y, i = (Y * w + X) * 4, j = i + w * 4;
        const A = (1 - p) * (1 - t), B = p * (1 - t), C = (1 - p) * t, D = p * t;
        r += data[i] * A + data[i + 4] * B + data[j] * C + data[j + 4] * D;
        g += data[i + 1] * A + data[i + 5] * B + data[j + 1] * C + data[j + 5] * D;
        b += data[i + 2] * A + data[i + 6] * B + data[j + 2] * C + data[j + 6] * D;
      }
      const X = rot === 1 ? H - 1 - y : rot === 2 ? W - 1 - x : rot === 3 ? y : x, Y = rot === 1 ? x : rot === 2 ? H - 1 - y : rot === 3 ? W - 1 - x : y;
      const o = (Y * sw + X) * 4; out[o] = r / K; out[o + 1] = g / K; out[o + 2] = b / K; out[o + 3] = 255;
    }
    return { data: out, w: sw, h: sh };
  }

  // ---------- φίλτρα ----------
  // Εκτίμηση του χρώματος του χαρτιού ανά περιοχή, για να φύγουν σκιές και κιτρίνισμα
  function paper({ data, w, h }) {
    const c = Math.max(8, Math.round(Math.max(w, h) / 56)), gw = Math.ceil(w / c), gh = Math.ceil(h / c);
    let G = new Float32Array(gw * gh * 3); const L = [], hist = new Uint32Array(256);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      hist.fill(0); let n = 0; const x1 = Math.min(w, gx * c + c), y1 = Math.min(h, gy * c + c), px = [];
      for (let y = gy * c; y < y1; y += 2) for (let x = gx * c; x < x1; x += 2) {
        const i = (y * w + x) * 4, l = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8; hist[l]++; n++; px.push(i, l);
      }
      let t = 255, a = 0; while (t > 0 && (a += hist[t]) < n * .25) t--;
      let r = 0, g = 0, b = 0, k = 0;
      for (let i = 0; i < px.length; i += 2) if (px[i + 1] >= t) { const p = px[i]; r += data[p]; g += data[p + 1]; b += data[p + 2]; k++; }
      const o = (gy * gw + gx) * 3; G[o] = r / k; G[o + 1] = g / k; G[o + 2] = b / k; L.push(t);
    }
    const ref = L.sort((a, b) => a - b)[Math.floor(L.length * .85)], near = (F, big) => {
      const O = new Float32Array(F.length);
      for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let k = 0; k < 3; k++) {
        let v = 0, n = 0;
        for (let j = Math.max(0, y - 1); j <= Math.min(gh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(gw - 1, x + 1); i++) {
          const f = F[(j * gw + i) * 3 + k]; if (big) v = Math.max(v, f); else { v += f; n++; }
        }
        O[(y * gw + x) * 3 + k] = big ? v : v / n;
      }
      return O;
    };
    G = near(near(near(near(G, true), true), false), false);
    const floor = Math.max(30, ref * .45); for (let i = 0; i < G.length; i++) if (G[i] < floor) G[i] = floor;
    return { G, gw, gh, c };
  }
  // level: -50 (ανοιχτό) .. 50 (σκούρο)
  function filter(img, { mode, level = 0, clean = true }) {
    const { data, w, h } = img, bw = mode === 'bw', B = bw || clean ? paper(img) : null, gray = mode !== 'color';
    const lut = new Uint8Array(256), ga = Math.pow(2, level / 40);
    for (let i = 0; i < 256; i++) { let v = i / 255; if (clean) v = clamp((v - .06) / .9, 0, 1); lut[i] = Math.pow(v, ga) * 255; }
    const Y = bw ? new Float32Array(w * h) : null;
    for (let y = 0; y < h; y++) {
      let gy = 0, y0 = 0, y1 = 0;
      if (B) { gy = clamp((y + .5) / B.c - .5, 0, B.gh - 1); y0 = gy | 0; y1 = Math.min(B.gh - 1, y0 + 1); gy -= y0; }
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4; let r = data[i], g = data[i + 1], b = data[i + 2];
        if (B) {
          let gx = clamp((x + .5) / B.c - .5, 0, B.gw - 1); const x0 = gx | 0, x1 = Math.min(B.gw - 1, x0 + 1); gx -= x0;
          const p = (y0 * B.gw + x0) * 3, q = (y0 * B.gw + x1) * 3, s = (y1 * B.gw + x0) * 3, t = (y1 * B.gw + x1) * 3, G = B.G;
          const at = k => (G[p + k] * (1 - gx) + G[q + k] * gx) * (1 - gy) + (G[s + k] * (1 - gx) + G[t + k] * gx) * gy;
          r = Math.min(255, r * 250 / at(0)); g = Math.min(255, g * 250 / at(1)); b = Math.min(255, b * 250 / at(2));
        }
        if (bw) { Y[y * w + x] = .299 * r + .587 * g + .114 * b; continue; }
        if (gray) r = g = b = .299 * r + .587 * g + .114 * b;
        data[i] = lut[r | 0]; data[i + 1] = lut[g | 0]; data[i + 2] = lut[b | 0];
      }
    }
    if (bw) {
      const T = 178 + level * 1.1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
        const v = Y[i] + .5 * (Y[i] - (Y[l] + Y[r] + Y[u] + Y[d]) / 4) < T ? 0 : 255, o = i * 4;
        data[o] = data[o + 1] = data[o + 2] = v;
      }
      trim(data, w, h);
    }
    return img;
  }
  // Σβήνει τις μαύρες λωρίδες που μένουν στην άκρη όταν φαίνεται λίγο τραπέζι
  function trim(data, w, h) {
    const M = Math.round(Math.max(w, h) * .012), st = [], kill = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h || (x >= M && y >= M && x < w - M && y < h - M)) return;
      const o = (y * w + x) * 4; if (!data[o]) { data[o] = data[o + 1] = data[o + 2] = 255; st.push(x, y); }
    };
    for (let x = 0; x < w; x++) { kill(x, 0); kill(x, h - 1); }
    for (let y = 0; y < h; y++) { kill(0, y); kill(w - 1, y); }
    while (st.length) { const y = st.pop(), x = st.pop(); kill(x - 1, y); kill(x + 1, y); kill(x, y - 1); kill(x, y + 1); }
  }
  const render = (img, o) => filter(warp(img, o.quad, o.rot || 0, o.max || 2600), o);
  return { detect, render, convex };
})();

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let src = null; // η τελευταία φωτογραφία μένει εδώ, ώστε οι ρυθμίσεις να αλλάζουν γρήγορα
  onmessage = ({ data: { id, op, img, opt } }) => {
    try {
      if (op === 'source') { src = img; postMessage({ id }); }
      else if (op === 'detect') postMessage({ id, res: Imaging.detect(img) });
      else { const r = Imaging.render(src, opt); postMessage({ id, res: r }, [r.data.buffer]); }
    } catch (e) { postMessage({ id, err: String(e && e.message || e) }); }
  };
}
if (typeof module !== 'undefined') module.exports = Imaging;
