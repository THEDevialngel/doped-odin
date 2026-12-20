/* ARCO_IMU X8 - pulsómetro: lectura BLE estándar, respiración (RSA) y estadísticas por fase del tiro. */
(function (root) {
'use strict';
const TWO_PI = 2 * Math.PI;
const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const r1 = (x) => (x === null || x === undefined) ? null : Math.round(x * 10) / 10;

// Característica "Heart Rate Measurement" (0x2A37) del perfil estándar.
function parseHRM(dv) {
  if (!dv || dv.byteLength < 2) return null;
  const f = dv.getUint8(0), wide = f & 1;
  let i = 1;
  const bpm = wide ? dv.getUint16(1, true) : dv.getUint8(1);
  i += wide ? 2 : 1;
  if (f & 0x08) i += 2;                                   // energía consumida
  const rr = [];
  if (f & 0x10) while (i + 1 < dv.byteLength) { rr.push(dv.getUint16(i, true) / 1024 * 1000); i += 2; }
  const c = (f >> 1) & 3;
  return { bpm, rr, contact: c === 2 ? false : c === 3 ? true : null };
}

// Fase respiratoria a partir de la arritmia sinusal respiratoria:
// el intervalo RR es máximo al final de la espiración y mínimo al final de la inspiración.
function phaseLabel(phi) {
  const p = ((phi % TWO_PI) + TWO_PI) % TWO_PI;
  if (p < 0.25 * Math.PI || p > 1.75 * Math.PI) return 'Fin de espiración';
  if (p < 0.75 * Math.PI) return 'Inspiración';
  if (p < 1.25 * Math.PI) return 'Fin de inspiración';
  return 'Espiración';
}

class HRStream {
  constructor() { this.reset(); }
  reset() { this.pts = []; this.beats = []; this.hasRR = false; this.lastBeat = null; this.resp = null; this.respSm = null; this.lastT = null; }
  hasData() { return this.pts.length > 0; }

  add(t, bpm, rr, contact) {
    if (contact === false) return;
    this.lastT = t;
    if (rr && rr.length) {
      if (!this.hasRR) { this.hasRR = true; this.pts = []; }        // a partir de ahora, por latido
      let tb = this.lastBeat === null ? t - rr.reduce((a, b) => a + b, 0) / 1000 : this.lastBeat;
      rr.forEach((r) => {
        tb += r / 1000;
        const last = this.pts.length ? this.pts[this.pts.length - 1][0] : -1e9;
        if (r > 300 && r < 2000 && tb > last) { this.beats.push({ t: tb, rr: r }); this.pts.push([tb, 60000 / r]); }
      });
      this.lastBeat = Math.abs(tb - t) > 2 ? t : tb;
    } else if (!this.hasRR && bpm >= 30 && bpm <= 230) {
      this.pts.push([t, bpm]);
    }
  }

  bpmAt(t) {
    const p = this.pts, n = p.length; if (!n) return null;
    if (t <= p[0][0]) return p[0][0] - t < 3 ? p[0][1] : null;
    if (t >= p[n - 1][0]) return t - p[n - 1][0] < 3 ? p[n - 1][1] : null;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m][0] <= t) lo = m; else hi = m; }
    if (p[hi][0] - p[lo][0] > 4) return null;
    return p[lo][1] + (p[hi][1] - p[lo][1]) * (t - p[lo][0]) / (p[hi][0] - p[lo][0]);
  }
  meanBpm(t0, t1) {
    if (t1 - t0 < 0.2) return this.bpmAt((t0 + t1) / 2);
    const st = (t1 - t0) / 20, v = [];
    for (let t = t0; t <= t1 + 1e-9; t += st) { const b = this.bpmAt(t); if (b !== null) v.push(b); }
    return v.length ? mean(v) : null;
  }
  series(t0, t1, step) { const o = []; for (let t = t0; t <= t1; t += step) { const b = this.bpmAt(t); if (b !== null) o.push([t, b]); } return o; }

  cardiacPhase(t) {                          // 0 = justo en un latido, 0.5 = a mitad entre latidos
    const b = this.beats; let k = -1;
    for (let i = b.length - 1; i >= 0; i--) if (b[i].t <= t) { k = i; break; }
    if (k < 0 || k >= b.length - 1) return null;
    const gap = b[k + 1].t - b[k].t; if (gap > 2) return null;
    return (t - b[k].t) / gap;
  }
  rmssd(tNow, win = 60) {
    const b = this.beats.filter((x) => x.t >= tNow - win && x.t <= tNow), d = [];
    for (let i = 1; i < b.length; i++) { const df = b[i].rr - b[i - 1].rr; if (b[i].t - b[i - 1].t < 2 && Math.abs(df) < 250) d.push(df * df); }
    return d.length >= 15 ? Math.sqrt(mean(d)) : null;
  }

  // Señal RR (o 60000/bpm si no hay RR) remuestreada a 4 Hz y sin tendencia lenta.
  _signal(tNow, win) {
    const src = this.hasRR ? this.beats.filter((b) => b.t >= tNow - win && b.t <= tNow).map((b) => [b.t, b.rr])
                           : this.pts.filter((p) => p[0] >= tNow - win && p[0] <= tNow).map((p) => [p[0], 60000 / p[1]]);
    if (src.length < (this.hasRR ? 15 : 20) || src[src.length - 1][0] - src[0][0] < 20) return null;
    const clean = [];
    for (let i = 0; i < src.length; i++) {
      const nb = []; for (let k = Math.max(0, i - 2); k <= Math.min(src.length - 1, i + 2); k++) nb.push(src[k][1]);
      const m = med(nb); if (Math.abs(src[i][1] - m) <= 0.25 * m) clean.push(src[i]);
    }
    if (clean.length < 12) return null;
    const fs = 4, t0 = clean[0][0], N = Math.floor((clean[clean.length - 1][0] - t0) * fs) + 1, y = new Array(N);
    let j = 0;
    for (let k = 0; k < N; k++) {
      const t = t0 + k / fs; while (j < clean.length - 2 && clean[j + 1][0] < t) j++;
      const a = clean[j], b = clean[j + 1], u = (t - a[0]) / ((b[0] - a[0]) || 1);
      y[k] = a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, u));
    }
    const w = 16, z = y.map((v, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - w); k <= Math.min(N - 1, i + w); k++) { s += y[k]; c++; } return v - s / c; });
    return { z, fs, t0, N };
  }

  // Frecuencia respiratoria = pico espectral de la variación RR entre 0,1 y 0,5 Hz (6-30 resp/min).
  estimateResp(tNow) {
    const sg = this._signal(tNow, 45); if (!sg) return null;
    const { z, fs, N, t0 } = sg;
    const hz = z.map((v, i) => v * (0.5 - 0.5 * Math.cos(TWO_PI * i / (N - 1))));
    let best = 0, bf = 0, sum = 0, cnt = 0;
    for (let f = 0.1; f <= 0.5001; f += 0.005) {
      let re = 0, im = 0;
      for (let i = 0; i < N; i++) { const ph = TWO_PI * f * i / fs; re += hz[i] * Math.cos(ph); im -= hz[i] * Math.sin(ph); }
      const p = re * re + im * im; sum += p; cnt++; if (p > best) { best = p; bf = f; }
    }
    const q = best / (sum / cnt);
    if (q < (this.hasRR ? 3.5 : 6)) return null;
    // ajuste sinusoidal en los últimos 24 s para conocer la fase
    const om = TWO_PI * bf, i0 = Math.max(0, N - 96);
    let Scc = 0, Sss = 0, Scs = 0, Syc = 0, Sys = 0;
    for (let i = i0; i < N; i++) { const th = om * i / fs, c = Math.cos(th), s = Math.sin(th); Scc += c * c; Sss += s * s; Scs += c * s; Syc += z[i] * c; Sys += z[i] * s; }
    const det = Scc * Sss - Scs * Scs || 1, a = (Syc * Sss - Sys * Scs) / det, b = (Sys * Scc - Syc * Scs) / det, th0 = Math.atan2(b, a);
    const rate = bf * 60;
    this.respSm = (this.respSm !== null && Math.abs(this.respSm - rate) < 3) ? 0.6 * this.respSm + 0.4 * rate : rate;
    this.resp = { rate: this.respSm, f0: bf, q, tNow, src: this.hasRR ? 'rr' : 'bpm', amp: Math.hypot(a, b),
                  phase: (t) => om * (t - t0) - th0 };
    return this.resp;
  }

  // Pulsaciones y respiración en cada fase de un disparo (ab = tiempos absolutos draw/aim/rel).
  shotStats(ab, follow) {
    if (!this.hasData()) return null;
    const aim0 = ab.aim !== null ? ab.aim : ab.rel - 1.5, tEnd = ab.rel + follow;
    const o = { draw: this.meanBpm(ab.draw, aim0), aim: this.meanBpm(aim0, ab.rel - 0.05), rel: this.bpmAt(ab.rel), follow: this.meanBpm(ab.rel, tEnd) };
    const b0 = this.bpmAt(aim0), b1 = this.bpmAt(ab.rel - 0.1);
    o.aimDelta = (b0 !== null && b1 !== null) ? b1 - b0 : null;
    o.cardiac = this.hasRR ? this.cardiacPhase(ab.rel) : null;
    const r = this.estimateResp(tEnd);
    o.resp = r ? r.rate : null;
    o.phaseRel = r ? phaseLabel(r.phase(ab.rel)) : null;
    o.phaseAim = (r && ab.aim !== null) ? phaseLabel(r.phase(ab.aim)) : null;
    o.rmssd = this.hasRR ? this.rmssd(tEnd) : null;
    o.src = this.hasRR ? 'rr' : 'bpm';
    if (o.draw === null && o.aim === null && o.rel === null && o.follow === null) return null;
    ['draw', 'aim', 'rel', 'follow', 'aimDelta', 'resp', 'rmssd'].forEach((k) => { o[k] = r1(o[k]); });
    if (o.cardiac !== null) o.cardiac = Math.round(o.cardiac * 100) / 100;
    o.series = this.series(ab.draw - 1, tEnd, 0.25).map(([t, b]) => [Math.round((t - ab.rel) * 100) / 100, r1(b)]);
    return o;
  }
}

const api = { parseHRM, HRStream, phaseLabel };
if (typeof module !== 'undefined') module.exports = api; else root.ARCOHR = api;
})(typeof window !== 'undefined' ? window : globalThis);
