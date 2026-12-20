(function () {
'use strict';
const A = window.ARCO;
const $ = (id) => document.getElementById(id);
const DEG = 180 / Math.PI;
const PH = { IDLE: ['EN ESPERA', '#8193A5'], DRAW: ['TENSADO', '#4DA3FF'], AIM: ['APUNTADO', '#35D07F'], RELEASE: ['SUELTA', '#FF5C5C'], FOLLOW: ['SEGUIMIENTO', '#FF9F1C'] };
const TH = [['draw_w', 'Umbral de tensado (rad/s)', 0.05], ['aim_w', 'Umbral de mira quieta (rad/s)', 0.01], ['aim_hold', 'Tiempo quieto para apuntar (s)', 0.05],
  ['rel_w', 'Suelta: velocidad angular (rad/s)', 0.1], ['rel_acc', 'Suelta: aceleración (m/s²)', 0.5], ['follow_s', 'Ventana de seguimiento (s)', 0.1],
  ['collapse_deg', 'Recogida de brazo: caída mínima (°)', 0.5], ['collapse_speed', 'Recogida de brazo: velocidad mínima (°/s)', 10]];
const FACES = {
  f122: { name: '122 cm · 10 anillos', zones: 10, rad: 61 }, f80: { name: '80 cm · 10 anillos', zones: 10, rad: 40 },
  f40: { name: '40 cm · 10 anillos', zones: 10, rad: 20 }, f40t: { name: '40 cm triple · 10 a 6', zones: 5, rad: 10 }
};
const RING_COL = ['#EEE', '#EEE', '#222', '#222', '#3E8EDE', '#3E8EDE', '#E5484D', '#E5484D', '#FFD43B', '#FFD43B'];   // puntos 1..10
const sc = (s) => s >= 75 ? '#35D07F' : s >= 50 ? '#FF9F1C' : '#FF5C5C';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cantTxt = (c) => (c === null || c === undefined) ? '--' : Math.abs(c) < 1 ? 'Recto' : `${Math.abs(c).toFixed(1)}° ${c > 0 ? 'dcha' : 'izq'}`;
const cantCol = (c) => (c === null || c === undefined) ? '#fff' : Math.abs(c) < 2 ? '#35D07F' : Math.abs(c) < 4 ? '#FF9F1C' : '#FF5C5C';
const ARMC = { 'Firme': '#35D07F', 'Se relaja': '#FF9F1C', 'Recoge el brazo': '#FF5C5C' };
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const wrap180 = (a) => ((a + 540) % 360) - 180;
const HRL = window.ARCOHR;
const MODE_KEYS = Object.keys(A.MODES);
const H = () => (S.ses && S.ses.hand) || S.hand || 'diestro';
const inward = (side, hand) => ((side * (hand === 'zurdo' ? -1 : 1)) > 0 ? 'hacia dentro' : 'hacia fuera');
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const pearson = (xs, ys) => {
  const n = xs.length; if (n < 3) return null;
  const mx = avg(xs), my = avg(ys); let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; syy += (ys[i] - my) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
};

// ---------- ajustes guardados ----------
const store = JSON.parse(localStorage.getItem('arco_x8') || '{}');
const S = {
  mode: store.mode || 'compuesto',
  axes: Object.assign({ axisH: 0, axisV: 1, invH: false, invV: false, cantZero: 0, invCant: false }, store.axes),
  over: store.over || { compuesto: {}, olimpico: {} },
  arrows: store.arrows || 3, face: store.face || 'f122', archer: store.archer || '', archers: store.archers || [],
  det: null, tb: new A.TimeBase(), calibrated: false, cal: [], calT0: null, gyroOff: [0, 0, 0],
  raw: [], rawT0: null, t0wall: null, trail: [], ang: [0, 0], prev: 'IDLE', sel: null,
  ses: null, ck: new Set(), selEnd: null, selArrow: null, align: 'release', acc: [0, 0, 0], dev: null, demo: null
};
Object.assign(S, { hand: store.hand || 'diestro', profiles: store.profiles || {}, hrArm: store.hrArm || 'arco', hr: new HRL.HRStream(), hrDev: null, hrCh: null, hrLive: null, lastRs: null });
const save = () => localStorage.setItem('arco_x8', JSON.stringify({ mode: S.mode, axes: S.axes, over: S.over, arrows: S.arrows, face: S.face, archer: S.archer, archers: S.archers, hand: S.hand, profiles: S.profiles, hrArm: S.hrArm }));
const cfg = () => Object.assign({}, A.MODES[S.mode], S.over[S.mode] || {}, S.axes);
const setStatus = (t, c) => { $('status').textContent = t; $('status').style.color = c || '#8193A5'; };
const maxN = () => S.ses.shots.reduce((m, s) => Math.max(m, s.n), 0);
function newDet(g) { S.det = new A.Detector(cfg(), g || 9.81); S.det.n = S.ses ? maxN() : 0; }

// ---------- memoria de sesiones (IndexedDB, con respaldo en memoria) ----------
const DB = (() => {
  const mem = new Map(); let db = null;
  const open = () => new Promise((res) => {
    if (!window.indexedDB) return res(null);
    try {
      const r = indexedDB.open('arco_x8', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('sessions', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
  const ready = open().then((d) => { db = d; });
  const tx = (mode, fn) => new Promise((res) => {
    const t = db.transaction('sessions', mode), rq = fn(t.objectStore('sessions'));
    t.oncomplete = () => res(rq && rq.result); t.onerror = t.onabort = () => res(null);
  });
  const clone = (o) => JSON.parse(JSON.stringify(o));
  return {
    async put(s) { await ready; if (!db) mem.set(s.id, clone(s)); else await tx('readwrite', (st) => st.put(clone(s))); },
    async all() { await ready; return db ? ((await tx('readonly', (st) => st.getAll())) || []) : [...mem.values()].map(clone); },
    async del(id) { await ready; if (!db) mem.delete(id); else await tx('readwrite', (st) => st.delete(id)); }
  };
})();
let saveT = null;
const scheduleSave = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 700); };
function saveNow() {
  const s = S.ses; if (!s) return Promise.resolve();
  const has = s.shots.length || s.ends.some((e) => e.arrows.some((a) => a.ix));
  if (!has) return DB.del(s.id);
  if (s.archer && !S.archers.includes(s.archer)) { S.archers.push(s.archer); save(); renderArchers(); }
  return DB.put(s).then(renderHistory);
}
function newSessionObj() {
  return { id: 's' + Date.now(), date: today(), mode: S.mode, hand: S.hand, hrArm: S.hrArm, archer: S.archer, created: Date.now(), shots: [], ends: [], hr: [], rs: [] };
}

// ---------- tandas ----------
const faceOf = (e) => FACES[e.face || S.face] || FACES.f122;
const emptyEnd = () => ({ n: S.arrows, face: S.face, arrows: Array.from({ length: S.arrows }, () => ({ shotN: null, ix: null })) });
function scoreOf(ix, F) {
  const r = Math.hypot(ix.x, ix.y), zw = 1 / F.zones;
  if (r > 1) return { s: 0, t: 'M' };
  if (r <= zw / 2) return { s: 10, t: 'X' };
  const s = 11 - Math.max(1, Math.ceil(r / zw)); return { s, t: String(s) };
}
function assign(shot) {
  let e = S.ses.ends[S.ses.ends.length - 1];
  if (!e || !e.arrows.some((a) => a.shotN === null)) { e = emptyEnd(); S.ses.ends.push(e); }
  const k = e.arrows.findIndex((a) => a.shotN === null);
  e.arrows[k].shotN = shot.n; shot.end = S.ses.ends.length - 1; shot.arrow = k;
  S.selEnd = shot.end; S.selArrow = null;
}
function setArrows(k) {
  S.arrows = Math.max(1, Math.min(12, k)); save();
  const e = S.ses.ends[S.ses.ends.length - 1];
  if (e) {
    while (e.arrows.length < S.arrows) e.arrows.push({ shotN: null, ix: null });
    while (e.arrows.length > S.arrows && !e.arrows[e.arrows.length - 1].shotN && !e.arrows[e.arrows.length - 1].ix) e.arrows.pop();
    e.n = e.arrows.length;
  }
  renderEnds(); scheduleSave();
}
function newEnd() {
  const ends = S.ses.ends, e = ends[ends.length - 1];
  if (e) {                                  // cierra la tanda actual dejando solo las flechas usadas
    let last = -1; e.arrows.forEach((a, i) => { if (a.shotN !== null || a.ix) last = i; });
    if (last < 0) ends.pop(); else { e.arrows = e.arrows.slice(0, last + 1); e.n = e.arrows.length; }
  }
  ends.push(emptyEnd()); S.selEnd = ends.length - 1; S.selArrow = null; S.ck.clear();
  renderEnds(); scheduleSave();
}

// ---------- canvas ----------
function fit(c) {
  const r = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
  const x = c.getContext('2d'); x.setTransform(r, 0, 0, r, 0, 0); x.clearRect(0, 0, w, h); return [x, w, h];
}
function drawRings(cv, trails) {
  const [x, w, h] = fit(cv);
  let ext = 3;
  trails.forEach((t) => t.pts.forEach((p) => { ext = Math.max(ext, Math.abs(p[0]) * 1.15, Math.abs(p[1]) * 1.15); }));
  const R = Math.min(10, Math.ceil(ext)), k = (Math.min(w, h) / 2 - 6) / R, cx = w / 2, cy = h / 2;
  x.strokeStyle = '#2A3441'; x.lineWidth = 1;
  for (let r = 1; r <= R; r++) { x.beginPath(); x.arc(cx, cy, r * k, 0, 7); x.stroke(); }
  x.setLineDash([4, 4]); x.beginPath(); x.moveTo(cx, 0); x.lineTo(cx, h); x.moveTo(0, cy); x.lineTo(w, cy); x.stroke(); x.setLineDash([]);
  trails.forEach((t) => {
    if (!t.pts.length) return;
    x.globalAlpha = t.alpha || 1; x.strokeStyle = t.color; x.lineWidth = t.width || 2.5; x.setLineDash(t.dash || []); x.beginPath();
    t.pts.forEach((p, i) => { const X = cx + p[0] * k, Y = cy - p[1] * k; i ? x.lineTo(X, Y) : x.moveTo(X, Y); }); x.stroke(); x.setLineDash([]);
    if (t.dot) {
      const p = t.pts[t.pts.length - 1], X = cx + p[0] * k, Y = cy - p[1] * k;
      x.fillStyle = t.dotColor || '#FF5A1F'; x.strokeStyle = '#fff'; x.lineWidth = 1.5; x.beginPath(); x.arc(X, Y, t.dot === true ? 7 : t.dot, 0, 7); x.fill(); x.stroke();
      if (t.label) { x.fillStyle = '#fff'; x.font = 'bold 10px sans-serif'; x.fillText(t.label, X + 6, Y - 6); }
    }
    x.globalAlpha = 1;
  });
}
function drawTimeline(s) {
  const [x, w, h] = fit($('timeline')); if (!s) return;
  const L = 38, B = 20, T = 6, tt = s.tt, t0 = tt[0], t1 = tt[tt.length - 1], mx = Math.max(60, ...s.w);
  const X = (t) => L + (t - t0) / (t1 - t0) * (w - L - 6), Y = (v) => h - B - v / mx * (h - B - T);
  const reg = (a, b, c) => { x.fillStyle = c + '33'; x.fillRect(X(a), T, X(b) - X(a), h - B - T); };
  const [d0, a0, fe] = s.bounds;
  reg(d0, a0 !== null ? a0 : 0, '#4DA3FF'); if (a0 !== null) reg(a0, 0, '#35D07F'); reg(0, fe, '#FF9F1C');
  x.strokeStyle = '#FF5C5C'; x.lineWidth = 2; x.beginPath(); x.moveTo(X(0), T); x.lineTo(X(0), h - B); x.stroke();
  x.strokeStyle = '#FF5A1F'; x.lineWidth = 1.5; x.beginPath(); tt.forEach((t, i) => i ? x.lineTo(X(t), Y(s.w[i])) : x.moveTo(X(t), Y(s.w[i]))); x.stroke();
  if (s.hr && s.hr.series && s.hr.series.length > 1) {
    const hs = s.hr.series, lo = Math.min(...hs.map((p) => p[1])) - 3, hi = Math.max(...hs.map((p) => p[1])) + 3;
    const Yh = (b) => h - B - (b - lo) / (hi - lo) * (h - B - T);
    x.strokeStyle = '#4DA3FF'; x.lineWidth = 2; x.beginPath();
    hs.forEach((p, i) => { const X0 = X(Math.max(t0, Math.min(t1, p[0]))); i ? x.lineTo(X0, Yh(p[1])) : x.moveTo(X0, Yh(p[1])); }); x.stroke();
    x.fillStyle = '#4DA3FF'; x.font = '10px sans-serif'; x.fillText('♥ ' + lo.toFixed(0) + '–' + hi.toFixed(0) + ' lpm', w - 105, 12);
  }
  x.fillStyle = '#8193A5'; x.font = '10px sans-serif'; x.fillText('°/s', 4, 12); x.fillText('t respecto a la suelta (s)', w / 2 - 50, h - 4);
  for (let t = Math.ceil(t0); t <= t1; t++) x.fillText(t, X(t) - 3, h - 10);
}
function drawBars() {
  const [x, w, h] = fit($('bars')), sh = S.ses.shots, n = sh.length; if (!n) return;
  const bw = Math.min(30, (w - 20) / n); x.font = '10px sans-serif';
  sh.forEach((s, i) => { const bh = s.score / 100 * (h - 20), X = 10 + i * (w - 20) / n; x.fillStyle = sc(s.score); x.fillRect(X, h - 16 - bh, bw * 0.8, bh); x.fillStyle = '#8193A5'; x.fillText(s.n, X, h - 4); });
}
function drawOverlay() {
  const sh = S.ses.shots.filter((s) => S.ck.has(s.n)), trails = [];
  sh.forEach((s, i) => {
    const o = S.align === 'release' ? s.pre[s.pre.length - 1] : [0, 0], col = `hsl(${(i * 53) % 360} 85% 62%)`;
    const mv = (arr) => arr.map((p) => [p[0] - o[0], p[1] - o[1]]);
    trails.push({ pts: mv(s.post), color: col, width: 1.2, dash: [3, 3], alpha: 0.6 });
    trails.push({ pts: mv(s.pre), color: col, width: 2, dot: 4, dotColor: col, label: String(s.n), alpha: 0.9 });
  });
  drawRings($('overlay'), trails);
}
function drawFace() {
  const cv = $('face'), [x, w, h] = fit(cv), e = S.ses.ends[S.selEnd];
  const R = Math.min(w, h) / 2 * 0.88, cx = w / 2, cy = h / 2, F = e ? faceOf(e) : (FACES[S.face] || FACES.f122);
  for (let i = F.zones; i >= 1; i--) {
    x.fillStyle = RING_COL[10 - i]; x.beginPath(); x.arc(cx, cy, R * i / F.zones, 0, 7); x.fill(); x.strokeStyle = '#888'; x.lineWidth = 1; x.stroke();
  }
  x.beginPath(); x.arc(cx, cy, R / (2 * F.zones), 0, 7); x.stroke();
  const mark = (arrs, bright, target) => arrs.forEach((a, i) => {
    if (!a.ix) return;
    const X = cx + a.ix.x * R, Y = cy - a.ix.y * R;
    x.fillStyle = bright ? '#FF5A1F' : 'rgba(255,255,255,.45)'; x.strokeStyle = (bright && i === target) ? '#fff' : '#000'; x.lineWidth = (bright && i === target) ? 3 : 1;
    x.beginPath(); x.arc(X, Y, 9, 0, 7); x.fill(); x.stroke();
    x.fillStyle = '#000'; x.font = 'bold 11px sans-serif'; x.textAlign = 'center'; x.fillText(i + 1, X, Y + 4); x.textAlign = 'left';
  });
  if ($('faceAll').checked) S.ses.ends.forEach((en, j) => { if (j !== S.selEnd) mark(en.arrows, false, -1); });
  if (e) mark(e.arrows, true, selTarget(e));
}
const selTarget = (e) => (S.selArrow !== null && S.selArrow < e.arrows.length) ? S.selArrow : e.arrows.findIndex((a) => !a.ix);

// ---------- UI: tarjetas ----------
const card = (t, id) => `<div class="card"><div class="t">${t}</div><div class="v" id="${id}">--</div><div class="s" id="${id}_s"></div></div>`;
$('cards').innerHTML = card('ESTABILIDAD', 'c_stab') + card('TIEMPO DE APUNTADO', 'c_aim') + card('CONTROL DE SUELTA', 'c_rel') + card('SEGUIMIENTO', 'c_fol') +
  card('TIEMPO DE TENSADO', 'c_draw') + card('VELOCIDAD EN MIRA', 'c_spd') + card('INCLINACIÓN DEL ARCO', 'c_cant') + card('BRAZO AL SOLTAR', 'c_arm') + card('IMPACTO', 'c_imp');
$('sess').innerHTML = card('DISPAROS', 's_n') + card('PUNTUACIÓN MEDIA', 's_avg') + card('MEJOR', 's_best') + card('CONSISTENCIA (σ)', 's_sd') + card('INCLINACIÓN MEDIA', 's_cant') + card('RECOGE EL BRAZO', 's_arm');
const setC = (id, txt, col, sub) => { const e = $(id); e.textContent = txt; e.style.color = col || '#fff'; const q = $(id + '_s'); if (q) q.textContent = sub || ''; };
const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;

function hrHTML(s) {
  const h = s && s.hr;
  if (!h) return '<div class="s">Conecta el pulsómetro (botón "Pulsómetro") para ver pulsaciones y respiración en cada fase del tiro.</div>';
  const f = (v, u) => (v === null || v === undefined) ? '--' : v + u;
  return kv('FC al tensar', f(h.draw, ' lpm')) + kv('FC al apuntar', f(h.aim, ' lpm')) + kv('FC en la suelta', f(h.rel, ' lpm')) +
    kv('FC en el seguimiento', f(h.follow, ' lpm')) + kv('Cambio de FC al apuntar', h.aimDelta === null ? '--' : (h.aimDelta > 0 ? '+' : '') + h.aimDelta + ' lpm') +
    kv('Latido en la suelta', h.cardiac === null ? '--' : Math.round(h.cardiac * 100) + '% del ciclo') +
    kv('Respiración', h.resp === null ? 'sin datos' : h.resp + ' resp/min') + kv('Fase respiratoria al empezar a apuntar', h.phaseAim || '--') +
    kv('Fase respiratoria al soltar', h.phaseRel || '--') + kv('Variabilidad (RMSSD)', h.rmssd === null ? '--' : h.rmssd + ' ms') +
    (h.src === 'bpm' ? '<div class="s">Este sensor no envía los intervalos entre latidos: la respiración es poco fiable.</div>' : '');
}
function impactOf(s) {
  const e = S.ses.ends[s.end], a = e && e.arrows[s.arrow];
  return a && a.ix ? { r: scoreOf(a.ix, faceOf(e)), ix: a.ix, F: faceOf(e) } : null;
}
function showShot(s) {
  S.sel = s;
  if (!s) {
    $('score').textContent = '--'; $('score').style.borderColor = '#2A3441'; $('score').style.color = '#fff';
    ['c_stab', 'c_aim', 'c_rel', 'c_fol', 'c_draw', 'c_spd', 'c_cant', 'c_arm', 'c_imp'].forEach((i) => setC(i, '--'));
    $('arm').innerHTML = ''; $('hrPanel').innerHTML = hrHTML(null); drawRings($('target'), []); drawTimeline(null); return;
  }
  const c = sc(s.score); $('score').textContent = s.score; $('score').style.borderColor = c; $('score').style.color = c;
  setC('c_stab', s.stability.toFixed(0) + '%', sc(s.stability)); setC('c_aim', s.aimTime.toFixed(1) + ' s');
  setC('c_rel', s.release.toFixed(0) + '%', sc(s.release)); setC('c_fol', s.follow.toFixed(0) + '%', sc(s.follow));
  setC('c_draw', s.drawTime.toFixed(1) + ' s'); setC('c_spd', s.speed.toFixed(1) + ' °/s');
  setC('c_cant', cantTxt(s.cant), cantCol(s.cant), Math.abs(s.cant || 0) >= 1 ? inward(s.cant, H()) : ''); setC('c_arm', s.arm.verdict, ARMC[s.arm.verdict], Math.abs(s.arm.side) >= 0.5 ? 'lateral ' + inward(s.arm.side, H()) : '');
  const im = impactOf(s); setC('c_imp', im ? im.r.t : '--', im ? '#fff' : '#8193A5');
  const a = s.arm;
  $('arm').innerHTML = kv('Veredicto', `<span style="color:${ARMC[a.verdict]}">${a.verdict}</span>`) + kv('Velocidad pico', `${a.speed.toFixed(0)} °/s`) +
    kv('Tiempo hasta el pico', `${a.tPeak.toFixed(2)} s`) + kv('Caída vertical', `${a.drop.toFixed(1)}°`) +
    kv('Desvío lateral', `${Math.abs(a.side).toFixed(1)}° ${a.side > 0 ? 'dcha' : 'izq'} (${inward(a.side, H())})`) + kv('Ángulo del movimiento', `${a.angle.toFixed(0)}°`) +
    (s.cantStd !== null && s.cantStd !== undefined ? kv('Variación de inclinación al apuntar', `±${s.cantStd.toFixed(1)}°`) : '');
  $('hrPanel').innerHTML = hrHTML(s);
  drawRings($('target'), [{ pts: s.pre, color: '#35D07F', width: 3, dot: true }, { pts: s.post, color: '#FF9F1C', dash: [5, 4] }]);
  drawTimeline(s);
}

function renderSession() {
  const sh = S.ses.shots, n = sh.length, sco = sh.map((s) => s.score);
  const m = n ? sco.reduce((a, b) => a + b, 0) / n : 0, sd = n > 1 ? Math.sqrt(sco.reduce((a, b) => a + (b - m) ** 2, 0) / n) : 0;
  setC('s_n', n || '--'); setC('s_avg', n ? m.toFixed(0) : '--', sc(m)); setC('s_best', n ? Math.max(...sco) : '--', n ? sc(Math.max(...sco)) : '#fff'); setC('s_sd', n > 1 ? sd.toFixed(1) : '--');
  const cs = sh.filter((s) => s.cant !== null && s.cant !== undefined).map((s) => s.cant);
  const cm = cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : null; setC('s_cant', cantTxt(cm), cantCol(cm), cm !== null && Math.abs(cm) >= 1 ? inward(cm, H()) : '');
  setC('s_arm', n ? `${sh.filter((s) => s.arm.verdict === 'Recoge el brazo').length} de ${n}` : '--');
  $('archer').value = S.ses.archer || ''; $('sdate').value = S.ses.date; $('smode').textContent = A.MODES[S.ses.mode].name + ' · ' + (S.ses.hand === 'zurdo' ? 'Zurdo' : 'Diestro'); $('hrArm').value = S.ses.hrArm || 'arco';
  $('list').innerHTML = '';
  sh.forEach((s) => {
    const d = document.createElement('div'); d.className = 'li';
    d.innerHTML = `<input type="checkbox" ${S.ck.has(s.n) ? 'checked' : ''}><button><span>#${s.n} · T${(s.end ?? 0) + 1}/F${(s.arrow ?? 0) + 1} · ${s.when}</span><span>${cantTxt(s.cant)} · <b style="color:${sc(s.score)}">${s.score}</b></span></button>`;
    d.querySelector('input').onchange = (e) => { e.target.checked ? S.ck.add(s.n) : S.ck.delete(s.n); drawOverlay(); };
    d.querySelector('button').onclick = () => { showShot(s); tab('shot'); };
    $('list').appendChild(d);
  });
  drawBars(); drawOverlay(); renderHrSession();
}
function renderHrSession() {
  const sh = S.ses.shots.filter((s) => s.hr);
  if (!$('sessHr').children.length) $('sessHr').innerHTML = card('FC MEDIA', 'h_avg') + card('FC MÁXIMA', 'h_max') + card('FC EN LA SUELTA', 'h_rel') + card('RESPIRACIÓN MEDIA', 'h_resp') + card('VARIABILIDAD (RMSSD)', 'h_hrv') + card('FASE AL SOLTAR', 'h_ph') + card('FC ↔ ESTABILIDAD', 'h_cor') + card('RESPIRACIÓN ↔ ESTABILIDAD', 'h_cor2');
  const bp = (S.ses.hr || []).map((p) => p[1]);
  setC('h_avg', bp.length ? Math.round(avg(bp)) + ' lpm' : '--'); setC('h_max', bp.length ? Math.max(...bp) + ' lpm' : '--');
  const rel = sh.map((s) => s.hr.rel).filter((v) => v !== null); setC('h_rel', rel.length ? Math.round(avg(rel)) + ' lpm' : '--');
  const rs = (S.ses.rs || []).map((p) => p[1]); setC('h_resp', rs.length ? avg(rs).toFixed(1) + ' /min' : '--');
  const hv = sh.map((s) => s.hr.rmssd).filter((v) => v !== null); setC('h_hrv', hv.length ? Math.round(avg(hv)) + ' ms' : '--');
  const cnt = {}; sh.forEach((s) => { if (s.hr.phaseRel) cnt[s.hr.phaseRel] = (cnt[s.hr.phaseRel] || 0) + 1; });
  const top = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  setC('h_ph', top ? top[0] : '--', '#fff', top ? `${top[1]} de ${sh.length} disparos` : '');
  const corr = (k) => { const pr = sh.filter((s) => s.hr[k] !== null && s.hr[k] !== undefined); return pr.length < 6 ? null : pearson(pr.map((s) => s.hr[k]), pr.map((s) => s.stability)); };
  const txt = (c, neg, pos) => c === null ? ['--', 'hacen falta 6 disparos con datos'] : [c.toFixed(2), Math.abs(c) < 0.3 ? 'relación débil' : c < 0 ? neg : pos];
  const c1 = txt(corr('aim'), 'más pulsaciones, menos estabilidad', 'más pulsaciones, más estabilidad');
  const c2 = txt(corr('resp'), 'respirar más rápido, menos estabilidad', 'respirar más rápido, más estabilidad');
  setC('h_cor', c1[0], '#fff', c1[1]); setC('h_cor2', c2[0], '#fff', c2[1]);
  drawHrChart();
}
function drawHrChart() {
  const [x, w, h] = fit($('hrchart')), hr = S.ses.hr || [], rs = S.ses.rs || [];
  if (hr.length < 2) { x.fillStyle = '#8193A5'; x.font = '12px sans-serif'; x.fillText('Sin datos del pulsómetro en esta sesión', 12, h / 2); return; }
  const t0 = hr[0][0], t1 = hr[hr.length - 1][0], lo = Math.min(...hr.map((p) => p[1])) - 5, hi = Math.max(...hr.map((p) => p[1])) + 5, L = 34, B = 16;
  const X = (t) => L + (t - t0) / ((t1 - t0) || 1) * (w - L - 6), Y = (v) => h - B - (v - lo) / (hi - lo) * (h - B - 8);
  x.strokeStyle = '#FF5C5C'; x.lineWidth = 1.5; x.beginPath(); hr.forEach((p, i) => (i ? x.lineTo(X(p[0]), Y(p[1])) : x.moveTo(X(p[0]), Y(p[1])))); x.stroke();
  if (rs.length > 1) { x.strokeStyle = '#4DA3FF'; x.beginPath(); rs.forEach((p, i) => { const yy = h - B - (p[1] - 5) / 30 * (h - B - 8); i ? x.lineTo(X(p[0]), yy) : x.moveTo(X(p[0]), yy); }); x.stroke(); }
  S.ses.shots.forEach((s) => { if (s.tw === undefined) return; x.strokeStyle = sc(s.score); x.lineWidth = 2; x.beginPath(); x.moveTo(X(s.tw), 6); x.lineTo(X(s.tw), h - B); x.stroke(); });
  x.fillStyle = '#8193A5'; x.font = '10px sans-serif'; x.fillText(Math.round(hi) + '', 2, 12); x.fillText(Math.round(lo) + '', 2, h - B);
  x.fillText('rojo: pulsaciones · azul: respiración (5-35/min) · barras: disparos', L, h - 3);
}
function renderEnds() {
  const ends = S.ses.ends;
  $('arrN').textContent = S.arrows;
  if (S.selEnd === null || S.selEnd >= ends.length) S.selEnd = ends.length - 1;
  const e = ends[S.selEnd];
  $('faceSel').value = e ? (e.face || S.face) : S.face;
  $('endChips').innerHTML = ends.length ? ends.map((en, i) => `<button class="chip ${i === S.selEnd ? 'on' : ''}" data-e="${i}">T${i + 1}</button>`).join('') : '<span class="hint">Aún no hay tandas: pulsa "Nueva tanda" o empieza a disparar.</span>';
  let sum = '';
  if (e) {
    const F = faceOf(e), tg = selTarget(e);
    $('arrChips').innerHTML = e.arrows.map((a, i) => {
      const r = a.ix ? scoreOf(a.ix, F) : null;
      return `<button class="chip ${i === tg ? 'on' : ''}" data-a="${i}">F${i + 1} · ${r ? r.t : '—'}${a.shotN !== null ? ' ●' : ''}</button>`;
    }).join('');
    const mk = e.arrows.filter((a) => a.ix), pts = mk.map((a) => scoreOf(a.ix, F)), tot = pts.reduce((a, r) => a + r.s, 0);
    sum += card('TOTAL DE LA TANDA', 'e_tot');
    let ctr = '--', disp = '--';
    if (mk.length) {
      const mx = mk.reduce((a, b) => a + b.ix.x, 0) / mk.length, my = mk.reduce((a, b) => a + b.ix.y, 0) / mk.length;
      ctr = `${Math.abs(mx * F.rad).toFixed(1)} cm ${mx >= 0 ? 'dcha' : 'izq'} · ${Math.abs(my * F.rad).toFixed(1)} cm ${my >= 0 ? 'arriba' : 'abajo'}`;
      if (mk.length > 1) disp = Math.sqrt(mk.reduce((a, b) => a + (b.ix.x - mx) ** 2 + (b.ix.y - my) ** 2, 0) / mk.length) * F.rad;
    }
    sum += card('CENTRO DEL GRUPO', 'e_ctr') + card('DISPERSIÓN DEL GRUPO', 'e_disp');
    let all = 0, cnt = 0; ends.forEach((en) => en.arrows.forEach((a) => { if (a.ix) { all += scoreOf(a.ix, faceOf(en)).s; cnt++; } }));
    sum += card('TOTAL SESIÓN', 'e_all');
    $('endSum').innerHTML = sum;
    setC('e_tot', `${tot} (${mk.length}/${e.arrows.length})`); setC('e_ctr', ctr); $('e_ctr').style.fontSize = '15px';
    setC('e_disp', typeof disp === 'number' ? disp.toFixed(1) + ' cm' : '--'); setC('e_all', `${all} (${cnt} flechas)`);
  } else { $('arrChips').innerHTML = ''; $('endSum').innerHTML = ''; }
  drawFace();
}
function renderArchers() { $('archers').innerHTML = S.archers.map((a) => `<option value="${esc(a)}">`).join(''); }
function renderAll() { renderSession(); renderEnds(); showShot(S.sel); }

// ---------- historial ----------
function fillFilters(all) {
  const fa = $('fArcher').value, names = [...new Set(all.map((s) => s.archer || ''))].filter(Boolean);
  $('fArcher').innerHTML = '<option value="">Todos los arqueros</option>' + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  $('fArcher').value = names.includes(fa) ? fa : '';
}
async function renderHistory() {
  const every = (await DB.all()).sort((a, b) => (b.date + b.created).toString().localeCompare((a.date + a.created).toString()));
  fillFilters(every);
  const fa = $('fArcher').value, fm = $('fMode').value;
  const all = every.filter((s) => (!fa || (s.archer || '') === fa) && (!fm || s.mode === fm));
  const el = $('hist'); el.innerHTML = all.length ? '' : '<div class="hint">Todavía no hay sesiones guardadas.</div>';
  all.forEach((s) => {
    const avg = s.shots.length ? Math.round(s.shots.reduce((a, b) => a + b.score, 0) / s.shots.length) : '--';
    const d = document.createElement('div'); d.className = 'li';
    d.innerHTML = `<button><span>${s.date} · ${A.MODES[s.mode].name} · ${esc(s.archer || 'Sin nombre')} · ${s.hand === 'zurdo' ? 'Zurdo' : 'Diestro'}</span><span>${s.shots.length} tiros · <b style="color:${sc(avg)}">${avg}</b></span></button><button class="b" style="flex:0 0 auto;padding:6px 10px">✕</button>`;
    const [open, del] = d.querySelectorAll('button');
    open.onclick = () => openSession(s);
    del.onclick = async () => { if (confirm('¿Borrar esta sesión guardada?')) { await DB.del(s.id); if (S.ses.id === s.id) startSession(); renderHistory(); } };
    el.appendChild(d);
  });
}
function openSession(s) {
  saveNow();
  S.ses = JSON.parse(JSON.stringify(s)); S.ses.hr = S.ses.hr || []; S.ses.rs = S.ses.rs || []; S.mode = S.ses.mode; S.hand = S.ses.hand || 'diestro'; S.hrArm = S.ses.hrArm || 'arco'; save(); S.ck = new Set(); S.sel = S.ses.shots[S.ses.shots.length - 1] || null;
  S.selEnd = S.ses.ends.length - 1; S.selArrow = null; S.archer = S.ses.archer || S.archer; renderSettings(); newDet(S.det ? S.det.gRef : 9.81); renderAll(); tab('session');
  setStatus(`● Sesión del ${S.ses.date} abierta · los nuevos disparos se añaden a ella`, '#4DA3FF');
}
function startSession() {
  S.ses = newSessionObj(); S.lastRs = null; S.ck = new Set(); S.sel = null; S.selEnd = null; S.selArrow = null; S.raw = []; S.rawT0 = null;
  newDet(S.det ? S.det.gRef : 9.81); renderAll();
}
function newSession() { saveNow(); startSession(); }

function tab(n) {
  ['shot', 'end', 'session', 'hist', 'settings'].forEach((t) => { $('tab-' + t).hidden = t !== n; });
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === n));
  requestAnimationFrame(() => { if (n === 'shot') showShot(S.sel); if (n === 'end') renderEnds(); if (n === 'session') renderSession(); if (n === 'hist') renderHistory(); });
}
document.querySelectorAll('nav button').forEach((b) => { b.onclick = () => tab(b.dataset.tab); });

// ---------- disparos ----------
function addShot(raw) {
  const hrs = (S.hr.hasData() && raw.abs) ? S.hr.shotStats(raw.abs, raw.bounds[2]) : null;
  const s = A.compactShot(raw); s.ts = Date.now(); s.hr = hrs; s.tw = +(((Date.now() - S.ses.created) / 1000) - raw.bounds[2]).toFixed(1); assign(s);
  if (s.arrow === 0) S.ck.clear();
  S.ses.shots.push(s); S.ck.add(s.n);
  showShot(s); renderSession(); renderEnds(); scheduleSave();
}
$('bDiscard').onclick = () => {
  const s = S.sel; if (!s || !S.ses.shots.includes(s)) return;
  const e = S.ses.ends[s.end], a = e && e.arrows[s.arrow]; if (a && a.shotN === s.n) a.shotN = null;
  S.ses.shots = S.ses.shots.filter((x) => x !== s); S.ck.delete(s.n); S.sel = S.ses.shots[S.ses.shots.length - 1] || null;
  renderAll(); scheduleSave();
};

// ---------- tanda: eventos ----------
$('arrM').onclick = () => setArrows(S.arrows - 1);
$('arrP').onclick = () => setArrows(S.arrows + 1);
$('bEnd').onclick = newEnd;
$('faceSel').innerHTML = Object.keys(FACES).map((k) => `<option value="${k}">${FACES[k].name}</option>`).join('');
$('faceSel').onchange = () => {
  S.face = $('faceSel').value; save(); const e = S.ses.ends[S.selEnd]; if (e) e.face = S.face; renderEnds(); scheduleSave();
};
$('faceAll').onchange = drawFace;
$('endChips').onclick = (ev) => { const b = ev.target.closest('[data-e]'); if (b) { S.selEnd = +b.dataset.e; S.selArrow = null; renderEnds(); } };
$('arrChips').onclick = (ev) => { const b = ev.target.closest('[data-a]'); if (b) { S.selArrow = +b.dataset.a; renderEnds(); } };
$('bClear').onclick = () => {
  const e = S.ses.ends[S.selEnd]; if (!e) return;
  const i = S.selArrow !== null ? S.selArrow : (() => { let l = -1; e.arrows.forEach((a, j) => { if (a.ix) l = j; }); return l; })();
  if (i >= 0 && e.arrows[i]) { e.arrows[i].ix = null; S.selArrow = i; renderEnds(); renderShotIfSel(); scheduleSave(); }
};
const renderShotIfSel = () => { if (S.sel) showShot(S.sel); };
$('face').addEventListener('pointerdown', (ev) => {
  const e = S.ses.ends[S.selEnd];
  if (!e) { setStatus('● Pulsa "Nueva tanda" antes de marcar', '#FF9F1C'); return; }
  const cv = $('face'), r = cv.getBoundingClientRect(), R = Math.min(r.width, r.height) / 2 * 0.88;
  const x = (ev.clientX - r.left - r.width / 2) / R, y = -(ev.clientY - r.top - r.height / 2) / R;
  const a = selTarget(e);
  if (a < 0) { setStatus('● Todas marcadas: elige una flecha para mover su marca', '#FF9F1C'); return; }
  e.arrows[a].ix = { x: +x.toFixed(3), y: +y.toFixed(3) };
  const nxt = e.arrows.findIndex((q, i) => i > a && !q.ix); S.selArrow = nxt >= 0 ? nxt : null;
  renderEnds(); renderShotIfSel(); scheduleSave();
});

// ---------- sesión: eventos ----------
$('archer').onchange = () => {
  const name = $('archer').value.trim(); S.ses.archer = name; S.archer = name;
  const p = S.profiles[name];
  if (p) {        // el arquero ya existe: recupera su mano y el montaje de su sensor
    S.hand = p.hand || 'diestro'; S.ses.hand = S.hand; Object.assign(S.axes, p.axes || {});
    if (p.hrArm) { S.hrArm = p.hrArm; S.ses.hrArm = p.hrArm; }
    Object.assign(S.det.cfg, cfg());
  } else if (name) S.profiles[name] = { hand: S.hand, axes: { ...S.axes }, hrArm: S.hrArm };
  save(); renderSettings(); renderAll(); scheduleSave();
};
$('hrArm').onchange = () => {
  S.hrArm = $('hrArm').value; S.ses.hrArm = S.hrArm;
  if (S.archer && S.profiles[S.archer]) S.profiles[S.archer].hrArm = S.hrArm;
  save(); scheduleSave();
};
$('sdate').onchange = () => { if ($('sdate').value) { S.ses.date = $('sdate').value; scheduleSave(); } };
$('align').onchange = () => { S.align = $('align').value; drawOverlay(); };
$('ckAll').onclick = () => { S.ck = new Set(S.ses.shots.map((s) => s.n)); renderSession(); };
$('ckNone').onclick = () => { S.ck.clear(); renderSession(); };
$('ckEnd').onclick = () => { const l = S.ses.ends.length - 1; S.ck = new Set(S.ses.shots.filter((s) => s.end === l).map((s) => s.n)); renderSession(); };
$('bNew').onclick = newSession;

// ---------- modo / ajustes ----------
function renderSettings() {
  $('modeSel').value = S.mode; document.querySelectorAll('#hand button').forEach((b) => b.classList.toggle('on', b.dataset.hand === S.hand));
  $('thTitle').textContent = 'UMBRALES · ' + A.MODES[S.mode].name.toUpperCase();
  const c = cfg();
  $('th').innerHTML = TH.map(([k, l, st]) => `<div class="row"><span>${l}</span><input type="number" step="${st}" data-k="${k}" value="${c[k]}"></div>`).join('');
  $('th').querySelectorAll('input').forEach((i) => { i.onchange = () => { S.over[S.mode] = S.over[S.mode] || {}; S.over[S.mode][i.dataset.k] = parseFloat(i.value); save(); Object.assign(S.det.cfg, cfg()); }; });
  $('axisH').value = S.axes.axisH; $('axisV').value = S.axes.axisV; $('invH').checked = S.axes.invH; $('invV').checked = S.axes.invV; $('invCant').checked = S.axes.invCant;
}
const applyCfg = () => { if (S.archer && S.profiles[S.archer]) S.profiles[S.archer].axes = { ...S.axes }; save(); Object.assign(S.det.cfg, cfg()); };
$('modeSel').innerHTML = MODE_KEYS.map((k) => `<option value="${k}">${A.MODES[k].name}</option>`).join('');
$('fMode').innerHTML = '<option value="">Todas las modalidades</option>' + MODE_KEYS.map((k) => `<option value="${k}">${A.MODES[k].name}</option>`).join('');
$('fArcher').onchange = renderHistory; $('fMode').onchange = renderHistory;
$('modeSel').onchange = () => {
  S.mode = $('modeSel').value; save();
  if (S.ses.shots.length && S.ses.mode !== S.mode) { newSession(); setStatus('● Nueva sesión para la modalidad ' + A.MODES[S.mode].name, '#4DA3FF'); }
  else { S.ses.mode = S.mode; scheduleSave(); setStatus('● Modalidad ' + A.MODES[S.mode].name, '#4DA3FF'); }
  renderSettings(); newDet(S.det.gRef); renderSession();
};
document.querySelectorAll('#hand button').forEach((b) => {
  b.onclick = () => {
    S.hand = b.dataset.hand; S.ses.hand = S.hand;
    if (S.archer) { S.profiles[S.archer] = S.profiles[S.archer] || { axes: { ...S.axes }, hrArm: S.hrArm }; S.profiles[S.archer].hand = S.hand; }
    save(); renderSettings(); renderAll(); scheduleSave();
  };
});
['axisH', 'axisV'].forEach((i) => { $(i).onchange = () => { S.axes[i] = parseInt($(i).value, 10); applyCfg(); }; });
['invH', 'invV', 'invCant'].forEach((i) => { $(i).onchange = () => { S.axes[i] = $(i).checked; applyCfg(); }; });
$('bReset').onclick = () => { S.over[S.mode] = {}; save(); renderSettings(); Object.assign(S.det.cfg, cfg()); };
const rawCant = () => Math.atan2(S.acc[S.axes.axisV], S.acc[S.axes.axisH]) * DEG;
$('bCantZero').onclick = () => { S.axes.cantZero = rawCant(); applyCfg(); };
const liveCant = () => wrap180(rawCant() - S.axes.cantZero) * (S.axes.invCant ? -1 : 1);

// ---------- procesamiento en tiempo real ----------
function onPacket(real, v) {
  const t = S.tb.stamp(real);
  S.acc = S.acc.map((q, i) => q + 0.05 * (v[i] - q));
  if (!S.calibrated) {
    if (S.calT0 === null) S.calT0 = t;
    S.cal.push(v); const el = t - S.calT0;
    setStatus(`● CALIBRANDO ${el.toFixed(1)}/5.0 s · deja el arco quieto`, '#FF9F1C');
    if (el >= 5) {
      const sd = (k) => { const m = S.cal.reduce((a, r) => a + r[k], 0) / S.cal.length; return Math.sqrt(S.cal.reduce((a, r) => a + (r[k] - m) ** 2, 0) / S.cal.length); };
      if (S.cal.length < 10 || Math.max(sd(0), sd(1), sd(2)) > 0.35 || Math.max(sd(3), sd(4), sd(5)) > 0.10) { S.cal = []; S.calT0 = t; return; }
      S.gyroOff = [3, 4, 5].map((k) => S.cal.reduce((a, r) => a + r[k], 0) / S.cal.length);
      newDet(S.cal.reduce((a, r) => a + Math.hypot(r[0], r[1], r[2]), 0) / S.cal.length);
      S.calibrated = true; setStatus('● LISTO · puedes disparar', '#35D07F');
    }
    return;
  }
  const acc = v.slice(0, 3), gyr = [v[3] - S.gyroOff[0], v[4] - S.gyroOff[1], v[5] - S.gyroOff[2]];
  if (S.rawT0 === null) { S.rawT0 = t; S.t0wall = Date.now(); }
  S.raw.push([t - S.rawT0, ...acc, ...gyr]);
  const shot = S.det.push(t, acc, gyr), st = S.det.state;
  if (st !== S.prev) {
    if (st === 'DRAW' || st === 'AIM') { S.ang = [0, 0]; S.trail = []; }
    S.prev = st;
  }
  if (st === 'DRAW' || st === 'AIM') {
    const h = A.hv(gyr, S.det.cfg); S.ang[0] += h[0] * S.det.dt * DEG; S.ang[1] += h[1] * S.det.dt * DEG;
    S.trail.push([S.ang[0], S.ang[1]]); if (S.trail.length > 200) S.trail.shift();
  }
  if (shot) { S.trail = []; addShot(shot); }
}
setInterval(() => {
  const d = S.det, st = d.state; let key = st;
  if (st === 'RELEASE') key = (d.lastT - d.tRel) < 0.25 ? 'RELEASE' : 'FOLLOW';
  let extra = '';
  if (st === 'AIM' && d.tAim !== null) extra = '  ' + (d.lastT - d.tAim).toFixed(1) + ' s';
  else if (st === 'DRAW' && d.tDraw !== null) extra = '  ' + (d.lastT - d.tDraw).toFixed(1) + ' s';
  const [name, col] = PH[key]; $('phase').textContent = name + extra; $('phase').style.color = col; $('phase').style.borderColor = col;
  const live = S.calibrated || S.demo;
  const c = live ? liveCant() : null;
  $('liveCant').textContent = 'Inclinación: ' + cantTxt(c); $('cantNow').textContent = cantTxt(c); $('liveHr').textContent = liveHrText();
  if ((st === 'DRAW' || st === 'AIM') && S.trail.length && !$('tab-shot').hidden) drawRings($('target'), [{ pts: S.trail, color: '#4DA3FF', dot: true }]);
}, 60);

// ---------- Bluetooth ----------
async function connect() {
  if (!navigator.bluetooth) { setStatus('● Este navegador no soporta Bluetooth web (iPhone: usa Bluefy)', '#FF5C5C'); return; }
  try {
    stopDemo();
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: 'ARCO_IMU' }], optionalServices: [A.SERVICE_UUID] });
    S.dev = dev; dev.addEventListener('gattserverdisconnected', onDisc); await attach();
  } catch (e) { setStatus('● ' + (e.message || e), '#FF5C5C'); }
}
async function attach() {
  setStatus('● Conectando...', '#FF9F1C');
  const srv = await S.dev.gatt.connect();
  const ch = await (await srv.getPrimaryService(A.SERVICE_UUID)).getCharacteristic(A.CHAR_UUID);
  const dec = new TextDecoder();
  ch.addEventListener('characteristicvaluechanged', (ev) => {
    const p = dec.decode(ev.target.value).trim().split(',').map(Number);
    if (p.length === 6 && p.every(Number.isFinite)) onPacket(performance.now() / 1000, p);
  });
  await ch.startNotifications();
  S.tb = new A.TimeBase(); S.calibrated = false; S.cal = []; S.calT0 = null;
  $('bConn').textContent = 'Desconectar'; $('bCal').disabled = false;
}
function onDisc() {
  $('bConn').textContent = 'Conectar'; $('bCal').disabled = true; setStatus('● Desconectado · reintentando...', '#FF9F1C');
  let n = 0; const retry = async () => { if (S.dev && !S.dev.gatt.connected && n++ < 5) { try { await attach(); } catch (e) { setTimeout(retry, 2000); } } };
  setTimeout(retry, 1500);
}
$('bConn').onclick = () => {
  if (S.dev && S.dev.gatt.connected) { S.dev.removeEventListener('gattserverdisconnected', onDisc); S.dev.gatt.disconnect(); S.dev = null; $('bConn').textContent = 'Conectar'; $('bCal').disabled = true; setStatus('● Desconectado'); }
  else connect();
};
$('bCal').onclick = () => { S.calibrated = false; S.cal = []; S.calT0 = null; };

// ---------- pulsómetro (perfil Bluetooth estándar de frecuencia cardíaca) ----------
const setHrBtn = (t) => { $('bHr').textContent = t; };
async function connectHr() {
  if (S.hrDev && S.hrDev.gatt.connected) { S.hrDev.removeEventListener('gattserverdisconnected', onHrDisc); S.hrDev.gatt.disconnect(); S.hrDev = null; setHrBtn('Pulsómetro'); return; }
  if (!navigator.bluetooth) { setStatus('● Este navegador no soporta Bluetooth web (iPhone: usa Bluefy)', '#FF5C5C'); return; }
  try {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    S.hrDev = dev; dev.addEventListener('gattserverdisconnected', onHrDisc); S.hr = new HRL.HRStream(); await attachHr();
  } catch (e) { if (!/cancel/i.test(String(e.message || e))) setStatus('● Pulsómetro: ' + (e.message || e), '#FF5C5C'); }
}
async function attachHr() {
  setHrBtn('♥ conectando…');
  const srv = await S.hrDev.gatt.connect();
  const ch = await (await srv.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
  S.hrCh = ch;
  ch.addEventListener('characteristicvaluechanged', (ev) => { const m = HRL.parseHRM(ev.target.value); if (m) onHr(performance.now() / 1000, m); });
  await ch.startNotifications(); setHrBtn('♥ conectado');
}
function onHrDisc() {
  setHrBtn('♥ reconectando…'); let n = 0;
  const retry = async () => { if (S.hrDev && !S.hrDev.gatt.connected && n++ < 8) { try { await attachHr(); } catch (e) { setTimeout(retry, 2500); } } };
  setTimeout(retry, 1500);
}
function onHr(t, m) {
  if (m.contact === false) { S.hrLive = { at: Date.now(), noContact: true }; return; }
  S.hr.add(t, m.bpm, m.rr, m.contact);
  const sec = +((Date.now() - S.ses.created) / 1000).toFixed(1);
  S.ses.hr.push([sec, m.bpm]);
  if (S.lastRs === null || sec - S.lastRs >= 5) { S.lastRs = sec; const r = S.hr.estimateResp(t); if (r) S.ses.rs.push([sec, +r.rate.toFixed(1)]); }
  S.hrLive = { at: Date.now(), bpm: m.bpm };
}
$('bHr').onclick = connectHr;
function liveHrText() {
  const l = S.hrLive; if (!l || Date.now() - l.at > 5000) return '';
  if (l.noContact) return '♥ sin contacto: ajusta la banda al brazo';
  let t = `♥ ${l.bpm} lpm`; const r = S.hr.resp;
  if (r && S.hr.lastT - r.tNow < 15) t += ` · ${r.rate.toFixed(0)} resp/min · ${HRL.phaseLabel(r.phase(S.hr.lastT)).toLowerCase()}`;
  return t;
}
// Selector de pulsómetro (solo en la app de escritorio: Electron no trae ventana propia)
if (window.arcoBle) {
  window.arcoBle.onDevices((list) => {
    $('picker').hidden = false; $('pickList').innerHTML = list.length ? '' : '<div class="hint">Buscando…</div>';
    list.forEach((d) => { const b = document.createElement('button'); b.className = 'b'; b.style.cssText = 'display:block;width:100%;margin:6px 0;text-align:left'; b.textContent = d.name; b.onclick = () => { $('picker').hidden = true; window.arcoBle.choose(d.id); }; $('pickList').appendChild(b); });
  });
  $('pickCancel').onclick = () => { $('picker').hidden = true; window.arcoBle.choose(''); };
}

// ---------- demo (sin sensor) ----------
function stopDemo() { if (S.demo) { clearInterval(S.demo); S.demo = null; $('bDemo').textContent = 'Demo'; } }
$('bDemo').onclick = () => {
  if (S.demo) { stopDemo(); setStatus('● Demo detenida'); return; }
  const g = () => { let u = 0; for (let i = 0; i < 6; i++) u += Math.random(); return (u - 3) * 1.4; };
  let i = 0, noise = 0.1, cant = 0, armAmp = 0.5, tb = performance.now() / 1000; S.calibrated = true; S.gyroOff = [0, 0, 0]; newDet(9.81);
  $('bDemo').textContent = 'Parar demo'; setStatus('● DEMO · datos simulados', '#4DA3FF');
  S.hr = new HRL.HRStream(); setHrBtn('♥ demo'); const hb = { tb: tb, rrs: [], next: tb + 1 };
  S.demo = setInterval(() => {
    const tc = (i++ % 800) / 50;
    if (tc === 0) { noise = 0.03 + Math.random() * 0.2; cant = (Math.random() - 0.5) * 12; armAmp = 0.2 + Math.random() * 1.8; }
    const gy = [g() * 0.02, g() * 0.02, g() * 0.02], c = cant / DEG, a = [g() * 0.03, g() * 0.03, g() * 0.03];
    a[S.axes.axisH] += 9.81 * Math.cos(c); a[S.axes.axisV] += 9.81 * Math.sin(c);
    if (tc >= 2 && tc < 5) { gy[0] += 0.9 * Math.sin((tc - 2) * 2); gy[1] += 0.7; }
    else if (tc >= 5 && tc < 9) { gy[0] += g() * noise; gy[1] += g() * noise; gy[2] += g() * noise; }
    else if (tc >= 9 && tc < 9.06) { gy[0] += 3.5; a[2] += 15; }
    else if (tc >= 9.1 && tc < 10.4) { gy[1] -= armAmp * Math.exp(-(tc - 9.1) * 3); }
    tb += 0.02; onPacket(tb, [...a, ...gy]);
    while (hb.tb <= tb) { const rr = 830 + 45 * Math.sin(2 * Math.PI * 0.2 * hb.tb + 0.5) - 25 * (tc > 5 && tc < 9 ? 1 : 0) + (Math.random() - 0.5) * 8; hb.rrs.push(rr); hb.tb += rr / 1000; }
    if (tb >= hb.next) { hb.next += 1; const m = hb.rrs.reduce((p, q2) => p + q2, 0) / hb.rrs.length; onHr(tb, { bpm: Math.round(60000 / m), rr: hb.rrs.splice(0), contact: true }); }
  }, 20);
};

// ---------- CSV y copias ----------
$('file').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const r = A.analyseCSV(await f.text(), cfg());
  if (r.error) { setStatus('● ' + r.error, '#FF5C5C'); return; }
  newSession(); r.shots.forEach(addShot);
  setStatus(`● ${f.name}: ${r.shots.length} disparos detectados`, r.shots.length ? '#35D07F' : '#FF9F1C'); tab('shot');
};
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
const hrCols = (s) => { const h = s && s.hr; return h ? [h.draw, h.aim, h.rel, h.follow, h.aimDelta, h.cardiac === null ? '' : Math.round(h.cardiac * 100), h.resp, q(h.phaseAim), q(h.phaseRel), h.rmssd].map((v) => v ?? '') : Array(10).fill(''); };
$('bExpHr').onclick = () => {
  const hr = S.ses.hr || [], rs = S.ses.rs || []; let k = -1;
  download(`arco_pulsaciones_${stamp()}.csv`, 'segundos_desde_inicio,fc_lpm,respiracion_rpm\n' + hr.map((p) => { while (k + 1 < rs.length && rs[k + 1][0] <= p[0]) k++; return [p[0], p[1], k >= 0 ? rs[k][1] : ''].join(','); }).join('\n'));
};
$('bExpSum').onclick = () => {
  const head = 'fecha,arquero,modalidad,tanda,flecha,n,hora,puntuacion,estabilidad,apuntado_s,tensado_s,suelta,seguimiento,velocidad_deg_s,dispersion_deg,inclinacion_deg,inclinacion_var_deg,brazo,brazo_caida_deg,brazo_lateral_deg,brazo_angulo_deg,brazo_vel_pico_deg_s,impacto,impacto_x_cm,impacto_y_cm,mano,pulsometro_en,fc_tensado,fc_apuntado,fc_suelta,fc_seguimiento,fc_cambio_apuntado,latido_suelta_pct,resp_rpm,fase_resp_apuntar,fase_resp_soltar,rmssd_ms,brazo_lateral_hacia';
  const rows = [];
  S.ses.ends.forEach((e, ei) => e.arrows.forEach((a, ai) => {
    const s = S.ses.shots.find((x) => x.n === a.shotN), F = faceOf(e), r = a.ix ? scoreOf(a.ix, F) : null, ar = s ? s.arm : null;
    rows.push([S.ses.date, q(S.ses.archer), S.ses.mode, ei + 1, ai + 1, s ? s.n : '', s ? s.when : '', s ? s.score : '', s ? s.stability : '', s ? s.aimTime : '', s ? s.drawTime : '', s ? s.release : '', s ? s.follow : '', s ? s.speed : '', s ? s.spread : '',
      s && s.cant !== null ? s.cant : '', s && s.cantStd !== null ? s.cantStd : '', ar ? q(ar.verdict) : '', ar ? ar.drop : '', ar ? ar.side : '', ar ? ar.angle : '', ar ? ar.speed : '',
      r ? r.t : '', a.ix ? (a.ix.x * F.rad).toFixed(1) : '', a.ix ? (a.ix.y * F.rad).toFixed(1) : '', S.ses.hand || 'diestro', S.ses.hrArm || '', ...hrCols(s), ar ? inward(ar.side, H()) : ''].join(','));
  }));
  download(`arco_resumen_${stamp()}.csv`, head + '\n' + rows.join('\n'));
};
$('bExpRaw').onclick = () => download(`sesion_${stamp()}.csv`, 'tiempo_s,fecha_hora,ax_m_s2,ay_m_s2,az_m_s2,gx_rad_s,gy_rad_s,gz_rad_s\n' +
  S.raw.map((r) => [r[0].toFixed(6), new Date((S.t0wall || Date.now()) + r[0] * 1000).toISOString(), ...r.slice(1)].join(',')).join('\n'));
$('bExpAll').onclick = async () => { await saveNow(); download(`arco_sesiones_${stamp()}.json`, JSON.stringify(await DB.all()), 'application/json'); };
$('impFile').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { const arr = JSON.parse(await f.text()); for (const s of arr) if (s && s.id && Array.isArray(s.shots)) await DB.put(s); setStatus(`● ${arr.length} sesiones restauradas`, '#35D07F'); renderHistory(); }
  catch (err) { setStatus('● La copia no es válida', '#FF5C5C'); }
};

// ---------- inicio ----------
S.ses = newSessionObj(); newDet();
renderSettings(); renderArchers(); renderAll(); renderHistory(); tab('shot');
addEventListener('resize', () => { if (!$('tab-shot').hidden) showShot(S.sel); if (!$('tab-end').hidden) renderEnds(); if (!$('tab-session').hidden) renderSession(); });
addEventListener('beforeunload', () => { saveNow(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
