/* ARCO_IMU X8 - núcleo de análisis (detector de disparos + métricas). */
(function (root) {
'use strict';

const SERVICE_UUID = '12345678-1234-1234-1234-1234567890ab';
const CHAR_UUID = 'abcdefab-1234-1234-1234-abcdefabcdef';

// Preajustes por tipo de arco. Son puntos de partida: afínalos con tus disparos reales.
const MODES = {
  compuesto: {
    name: 'Compuesto',
    draw_w: 0.40, aim_w: 0.18, aim_hold: 0.40,   // rad/s, rad/s, s
    rel_w: 2.0, rel_acc: 5.0, follow_s: 1.0,     // rad/s, m/s², s
    max_aim: 40,                                  // s de sujeción máxima antes de descartar
    collapse_deg: 10, collapse_speed: 180,        // recogida de brazo: caída (°) y velocidad (°/s)
    K_SPEED: 8, K_SPREAD: 1.2, K_RELEASE: 1.5, K_FOLLOW: 30,
    aim_ok: [3, 10],                              // tiempo de apuntado ideal (s)
    wt: { stab: 0.55, rel: 0.25, aim: 0.10, fol: 0.10 }
  },
  desnudo: {
    name: 'Arco desnudo',
    draw_w: 0.50, aim_w: 0.32, aim_hold: 0.30,
    rel_w: 2.0, rel_acc: 5.0, follow_s: 1.5,
    max_aim: 12,
    collapse_deg: 14, collapse_speed: 230,
    K_SPEED: 14, K_SPREAD: 2.5, K_RELEASE: 2.5, K_FOLLOW: 25,
    aim_ok: [1.5, 5],
    wt: { stab: 0.40, rel: 0.15, aim: 0.10, fol: 0.35 }
  },
  tradicional: {
    name: 'Tradicional',
    draw_w: 0.55, aim_w: 0.40, aim_hold: 0.25,
    rel_w: 2.0, rel_acc: 5.0, follow_s: 1.5,
    max_aim: 8,
    collapse_deg: 16, collapse_speed: 260,
    K_SPEED: 18, K_SPREAD: 3.0, K_RELEASE: 3.0, K_FOLLOW: 25,
    aim_ok: [0.8, 3.5],
    wt: { stab: 0.35, rel: 0.20, aim: 0.15, fol: 0.30 }
  },
  longbow: {
    name: 'Longbow',
    draw_w: 0.50, aim_w: 0.35, aim_hold: 0.30,
    rel_w: 2.0, rel_acc: 5.0, follow_s: 1.5,
    max_aim: 10,
    collapse_deg: 15, collapse_speed: 240,
    K_SPEED: 16, K_SPREAD: 2.8, K_RELEASE: 2.8, K_FOLLOW: 25,
    aim_ok: [1.5, 4.5],
    wt: { stab: 0.40, rel: 0.15, aim: 0.10, fol: 0.35 }
  },
  olimpico: {
    name: 'Olímpico (recurvo)',
    draw_w: 0.50, aim_w: 0.28, aim_hold: 0.35,
    rel_w: 2.0, rel_acc: 5.0, follow_s: 1.5,
    max_aim: 15,
    collapse_deg: 14, collapse_speed: 220,
    K_SPEED: 12, K_SPREAD: 2.0, K_RELEASE: 2.5, K_FOLLOW: 25,
    aim_ok: [1.5, 5],
    wt: { stab: 0.45, rel: 0.15, aim: 0.10, fol: 0.30 }
  }
};

function hv(g, c) {
  return [g[c.axisH] * (c.invH ? -1 : 1), g[c.axisV] * (c.invV ? -1 : 1)];
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const DEG = 180 / Math.PI;

// Reparte de forma uniforme las marcas de llegada BLE (llegan a ráfagas).
class TimeBase {
  constructor() { this.t = null; this.dt = 0.02; this.last = null; }
  stamp(real) {
    if (this.t === null) { this.t = this.last = real; return real; }
    const raw = real - this.last; this.last = real;
    if (raw > 0 && raw < 0.5) this.dt += 0.02 * (raw - this.dt);
    this.t += this.dt;
    const err = real - this.t;
    if (Math.abs(err) > 0.15) this.t = real; else this.t += 0.05 * err;
    return this.t;
  }
}

function analyse(buf, tDraw, tAim, tRel, cfg, n) {
  const d = buf.filter(r => r[0] >= tDraw - 0.5 && r[0] <= tRel + cfg.follow_s);
  const N = d.length;
  const t = d.map(r => r[0]);
  const hv_ = d.map(r => hv([r[4], r[5], r[6]], cfg));
  let h = hv_.map(x => x[0]), v = hv_.map(x => x[1]);
  const w = d.map(r => Math.hypot(r[4], r[5], r[6]) * DEG);
  const dt = t.map((x, i) => i ? x - t[i - 1] : 0);

  const idx = (f) => { const o = []; for (let i = 0; i < N; i++) if (f(t[i])) o.push(i); return o; };

  if (tAim !== null) {                       // quitar deriva con la media del apuntado
    const hm = idx(x => x >= tAim && x <= tRel - 0.15);
    if (hm.length >= 10) {
      const mh = mean(hm.map(i => h[i])), mv = mean(hm.map(i => v[i]));
      h = h.map(x => x - mh); v = v.map(x => x - mv);
    }
  }
  const ah = [], av = [];
  let ch = 0, cv = 0;
  for (let i = 0; i < N; i++) { ch += h[i] * dt[i] * DEG; cv += v[i] * dt[i] * DEG; ah.push(ch); av.push(cv); }

  let start = tAim !== null ? Math.max(tRel - 1.5, tAim) : tRel - 1.0;
  if (tRel - 0.05 - start < 0.3) start = tRel - 1.0;
  let fw = idx(x => x >= start && x <= tRel - 0.05);
  if (fw.length < 3) fw = idx(x => x <= tRel);

  const mh = mean(fw.map(i => ah[i])), mv = mean(fw.map(i => av[i]));
  const rh = ah.map(x => x - mh), rv = av.map(x => x - mv);
  const spread = Math.sqrt(mean(fw.map(i => rh[i] ** 2 + rv[i] ** 2)));
  const speed = Math.sqrt(mean(fw.map(i => h[i] ** 2 + v[i] ** 2))) * DEG;
  const stability = 100 * (0.5 * Math.exp(-speed / cfg.K_SPEED) + 0.5 * Math.exp(-spread / cfg.K_SPREAD));

  const pm = idx(x => x >= tRel - 0.3 && x < tRel);
  const path = pm.reduce((s, i) => s + Math.hypot(h[i], v[i]) * dt[i], 0) * DEG;
  const release = 100 * Math.exp(-path / cfg.K_RELEASE);

  let iRel = t.findIndex(x => x >= tRel); if (iRel < 0) iRel = N - 1;
  const fm = idx(x => x >= tRel && x <= tRel + 0.5);
  const exc = fm.length ? Math.max(...fm.map(i => Math.hypot(rh[i] - rh[iRel], rv[i] - rv[iRel]))) : 0;
  const follow = 100 * Math.exp(-exc / cfg.K_FOLLOW);

  const aimTime = tAim !== null ? tRel - tAim : 0;
  const drawTime = (tAim !== null ? tAim : tRel) - tDraw;
  const [lo, hi] = cfg.aim_ok;
  const aimScore = aimTime < lo ? 100 * aimTime / lo : aimTime <= hi ? 100 : Math.max(0, 100 - (aimTime - hi) * 10);

  const W = cfg.wt;
  const score = Math.round(W.stab * stability + W.rel * release + W.aim * aimScore + W.fol * follow);

  // --- inclinación (cant) del arco: giro alrededor del eje de la flecha, con la gravedad ---
  // eje "arriba" del arco = eje de giro que mueve la mira en horizontal (axisH);
  // eje lateral = eje de giro que mueve la mira en vertical (axisV).
  let cant = null, cantStd = null;
  if (cfg.axisH !== cfg.axisV && fw.length >= 3) {
    const sg = cfg.invCant ? -1 : 1, z = cfg.cantZero || 0;
    const wrap = (a) => ((a + 540) % 360) - 180;
    const angs = fw.map(i => wrap(Math.atan2(d[i][1 + cfg.axisV], d[i][1 + cfg.axisH]) * DEG - z) * sg);
    const rad = angs.map(a => a / DEG);
    cant = Math.atan2(mean(rad.map(Math.sin)), mean(rad.map(Math.cos))) * DEG;
    cantStd = Math.sqrt(mean(angs.map(a => wrap(a - cant) ** 2)));
  }

  // --- movimiento del arco tras la suelta (¿recoge el brazo?) ---
  const arm = { speed: 0, tPeak: 0, drop: 0, side: 0, angle: 0, ratio: 0, verdict: 'Firme' };
  const am = idx(x => x >= tRel + 0.06 && x <= tRel + Math.min(0.5, cfg.follow_s));
  if (am.length >= 3) {
    const i0 = am[0];
    am.forEach(i => {
      const sp = Math.hypot(h[i], v[i]) * DEG;
      if (sp > arm.speed) { arm.speed = sp; arm.tPeak = t[i] - tRel; }
      arm.drop = Math.max(arm.drop, rv[i0] - rv[i]);
    });
    const iN = am[am.length - 1];
    arm.side = rh[iN] - rh[i0];
    arm.angle = (Math.atan2(rv[iN] - rv[i0], arm.side) * DEG + 360) % 360;   // 0°=derecha, 90°=arriba
    arm.ratio = Math.max(arm.drop / cfg.collapse_deg, arm.speed / cfg.collapse_speed);
    arm.verdict = arm.ratio >= 1 ? 'Recoge el brazo' : arm.ratio >= 0.6 ? 'Se relaja' : 'Firme';
  }

  const ts = tAim !== null ? Math.max(tAim, tRel - 4) : tRel - 1.5;
  let pre = idx(x => x >= ts && x <= tRel).map(i => [rh[i], rv[i]]);
  let post = idx(x => x >= tRel && x <= tRel + 0.6).map(i => [rh[i], rv[i]]);
  if (pre.length < 2) pre = [[0, 0], [0, 0]];
  if (post.length < 2) post = [[0, 0], [0, 0]];

  return {
    n, when: new Date().toLocaleTimeString(), mode: cfg.name, abs: { draw: tDraw, aim: tAim, rel: tRel },
    drawTime, aimTime, stability, release, follow, aimScore, score, spread, speed, cant, cantStd, arm,
    pre, post, tt: t.map(x => x - tRel), w,
    bounds: [tDraw - tRel, tAim !== null ? tAim - tRel : null, cfg.follow_s]
  };
}

class Detector {
  constructor(cfg, gRef = 9.81) { this.cfg = cfg; this.gRef = gRef; this.n = 0; this.reset(); }
  reset() {
    this.state = 'IDLE'; this.buf = []; this.h = 0; this.ws = 0; this.lastT = null; this.dt = 0.02;
    this.tMotion = this.tQuiet = this.tLoud = this.tLoose = null;
    this.tDraw = this.tAim = this.tRel = null; this.armed = true; this.rearm = null;
  }
  spike(w, a) { return w > this.cfg.rel_w || a > this.cfg.rel_acc; }
  toIdle() {
    this.state = 'IDLE'; this.armed = false; this.rearm = null;
    this.tMotion = this.tQuiet = this.tLoud = this.tLoose = null; this.tDraw = this.tAim = null;
  }
  push(t, acc, gyr) {
    const c = this.cfg;
    this.dt = this.lastT === null ? 0.02 : Math.max(1e-3, t - this.lastT); this.lastT = t;
    const w = Math.hypot(gyr[0], gyr[1], gyr[2]);
    this.ws += (1 - Math.exp(-this.dt / 0.10)) * (w - this.ws);
    const a = Math.abs(Math.hypot(acc[0], acc[1], acc[2]) - this.gRef);
    this.buf.push([t, acc[0], acc[1], acc[2], gyr[0], gyr[1], gyr[2]]);
    while (this.buf[this.h][0] < t - 40) this.h++;
    if (this.h > 3000) { this.buf.splice(0, this.h); this.h = 0; }

    if (this.state === 'IDLE') {
      if (!this.armed) {
        if (this.ws < c.draw_w) {
          if (this.rearm === null) this.rearm = t; else if (t - this.rearm >= 1.0) this.armed = true;
        } else this.rearm = null;
      } else if (this.ws > c.draw_w) {
        if (this.tMotion === null) this.tMotion = t;
        else if (t - this.tMotion >= 0.15) { this.state = 'DRAW'; this.tDraw = this.tMotion; this.tQuiet = null; }
      } else this.tMotion = null;
    } else if (this.state === 'DRAW') {
      const sp = this.spike(w, a);
      if (!sp) {                                    // apuntado "flojo" para manos temblorosas
        if (this.ws < c.aim_w * 2) { if (this.tLoose === null) this.tLoose = t; } else this.tLoose = null;
      }
      if (sp && t - this.tDraw >= 1.0) {
        if (this.tLoose !== null && t - this.tLoose >= 0.6) this.tAim = this.tLoose;
        this.state = 'RELEASE'; this.tRel = t;
      } else if (t - this.tDraw > 15) this.toIdle();
      else if (this.ws < c.aim_w) {
        if (this.tQuiet === null) this.tQuiet = t;
        else if (t - this.tQuiet >= c.aim_hold) { this.state = 'AIM'; this.tAim = this.tQuiet; this.tLoud = null; }
      } else this.tQuiet = null;
    } else if (this.state === 'AIM') {
      if (this.spike(w, a)) { this.state = 'RELEASE'; this.tRel = t; }
      else if (t - this.tAim > c.max_aim) this.toIdle();
      else if (this.ws > c.aim_w * 2) {
        if (this.tLoud === null) this.tLoud = t;
        else if (t - this.tLoud >= 0.25) { this.state = 'DRAW'; this.tAim = null; this.tQuiet = null; this.tLoose = null; }
      } else this.tLoud = null;
    } else if (this.state === 'RELEASE') {
      if (t - this.tRel >= c.follow_s) {
        this.n++;
        const shot = analyse(this.buf.slice(this.h), this.tDraw, this.tAim, this.tRel, c, this.n);
        this.toIdle();
        return shot;
      }
    }
    return null;
  }
}

const r2 = (x, k = 2) => +x.toFixed(k);
function decimate(arr, n) {
  if (arr.length <= n) return arr.map(p => [r2(p[0]), r2(p[1])]);
  const out = [];
  for (let i = 0; i < n; i++) { const p = arr[Math.round(i * (arr.length - 1) / (n - 1))]; out.push([r2(p[0]), r2(p[1])]); }
  return out;
}
function poolMax(tt, w, n) {
  if (tt.length <= n) return { tt: tt.map(x => r2(x, 3)), w: w.map(x => r2(x, 1)) };
  const step = tt.length / n, T = [], W = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step)); let m = 0;
    for (let j = a; j < b; j++) m = Math.max(m, w[j]);
    T.push(r2(tt[a], 3)); W.push(r2(m, 1));
  }
  return { tt: T, w: W };
}
// Reduce las series para guardar muchos disparos en el almacenamiento del dispositivo.
function compactShot(s) {
  const p = poolMax(s.tt, s.w, 120), o = Object.assign({}, s);
  ['drawTime', 'aimTime', 'stability', 'release', 'follow', 'aimScore', 'spread', 'speed'].forEach(k => { o[k] = r2(s[k]); });
  if (s.cant !== null && s.cant !== undefined) { o.cant = r2(s.cant); o.cantStd = r2(s.cantStd); }
  o.arm = Object.assign({}, s.arm); Object.keys(o.arm).forEach(k => { if (typeof o.arm[k] === 'number') o.arm[k] = r2(o.arm[k]); });
  o.pre = decimate(s.pre, 80); o.post = decimate(s.post, 30); o.tt = p.tt; o.w = p.w;
  o.bounds = s.bounds.map(x => x === null ? null : r2(x));
  delete o.abs;
  return o;
}

// Sesgo del giroscopio = media de la ventana más quieta de la grabación.
function estimateBias(t, g, win = 1.5) {
  let best = null;
  for (let s = t[0]; s < t[t.length - 1] - win; s += 0.5) {
    const ii = []; for (let i = 0; i < t.length; i++) if (t[i] >= s && t[i] < s + win) ii.push(i);
    if (ii.length < 10) continue;
    const m = [0, 1, 2].map(k => mean(ii.map(i => g[i][k])));
    const sd = [0, 1, 2].reduce((acc, k) => acc + Math.sqrt(mean(ii.map(i => (g[i][k] - m[k]) ** 2))), 0);
    if (!best || sd < best.sd) best = { sd, m };
  }
  return best ? best.m : [0, 0, 0];
}

// Analiza un CSV (tiempo_s, ax_m_s2 ... gz_rad_s) y devuelve los disparos.
function analyseCSV(text, cfg) {
  const lines = text.trim().split(/\r?\n/);
  const head = lines[0].split(',').map(s => s.trim());
  const keys = ['tiempo_s', 'ax_m_s2', 'ay_m_s2', 'az_m_s2', 'gx_rad_s', 'gy_rad_s', 'gz_rad_s'];
  const col = keys.map(k => head.indexOf(k));
  if (col.some(i => i < 0)) return { error: 'El CSV no tiene las columnas esperadas.' };
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split(',');
    const r = col.map(k => parseFloat(p[k]));
    if (r.every(Number.isFinite)) rows.push(r);
  }
  if (rows.length < 50) return { error: 'El CSV no tiene datos suficientes.' };
  const t = rows.map(r => r[0]), g = rows.map(r => [r[4], r[5], r[6]]);
  const b = estimateBias(t, g);
  const gRef = [...rows.map(r => Math.hypot(r[1], r[2], r[3]))].sort((x, y) => x - y)[rows.length >> 1];
  const det = new Detector(cfg, gRef);
  const shots = [];
  for (let i = 0; i < rows.length; i++) {
    const s = det.push(t[i], [rows[i][1], rows[i][2], rows[i][3]], [g[i][0] - b[0], g[i][1] - b[1], g[i][2] - b[2]]);
    if (s) shots.push(s);
  }
  return { shots };
}

const api = { SERVICE_UUID, CHAR_UUID, MODES, TimeBase, Detector, analyse, analyseCSV, hv, compactShot };
if (typeof module !== 'undefined') module.exports = api; else root.ARCO = api;
})(typeof window !== 'undefined' ? window : globalThis);
