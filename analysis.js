/* Trading View Clone – technical analysis engine (Phase 2).
 * Pure functions on candle arrays [{time, open, high, low, close, volume}], oldest first.
 * Works in the browser (window.TVAnalysis) and in Node (require('./analysis.js')).
 * Everything here is rule-based heuristics, not predictions. */
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m; else root.TVAnalysis = m;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const VERSION = '2.0';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const round = (v, d = 2) => { const f = 10 ** d; return Math.round(v * f) / f; };
const gauss = (x, mu, s) => Math.exp(-((x - mu) ** 2) / (2 * s * s));

// ---------- basics ----------
function atrSeries(c, n = 14) {
  const out = new Array(c.length).fill(0); let a = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = i === 0 ? c[i].high - c[i].low : Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    a = i < n ? (a * i + tr) / (i + 1) : (a * (n - 1) + tr) / n; out[i] = a;
  }
  return out;
}
function barSeconds(c) { const d = []; for (let i = Math.max(1, c.length - 200); i < c.length; i++) d.push(c[i].time - c[i - 1].time); d.sort((a, b) => a - b); return d.length ? d[d.length >> 1] : 60; }
function timeAt(c, i, bs) { const n = c.length; if (i <= n - 1 && i >= 0) { const f = Math.floor(i); return f === i ? c[i].time : Math.round(c[f].time + (i - f) * (c[f + 1].time - c[f].time)); } return i < 0 ? Math.round(c[0].time + i * bs) : Math.round(c[n - 1].time + (i - (n - 1)) * bs); }
const pt = (c, i, p, bs) => ({ i: round(i, 3), t: timeAt(c, i, bs), p: +p.toPrecision(10) });
function priceDigits(v) { v = Math.abs(v); return v >= 1000 ? 2 : v >= 10 ? 3 : v >= 1 ? 4 : v >= 0.01 ? 5 : 8; }
const fmt = v => Number(v).toLocaleString('en-US', { minimumFractionDigits: priceDigits(v), maximumFractionDigits: priceDigits(v) });
function validateCandles(c) {
  if (!Array.isArray(c) || c.length < 50) throw new Error('Need at least 50 candles');
  for (const x of c) if (!(isFinite(x.time) && isFinite(x.open) && isFinite(x.high) && isFinite(x.low) && isFinite(x.close) && x.high >= x.low)) throw new Error('Bad candle data');
}

// ---------- ZigZag pivots with ATR threshold ----------
// Returns alternating pivots {i, t, p, type:'H'|'L', tentative}. The last pivot is the running extreme (tentative).
function zigzag(c, mult = 3, atr = atrSeries(c)) {
  const n = c.length, piv = []; if (n < 3) return piv;
  let dir = 0, ext = 0, hiI = 0, loI = 0;
  const push = (i, type, tentative = false) => piv.push({ i, t: c[i].time, p: type === 'H' ? c[i].high : c[i].low, type, tentative });
  for (let i = 1; i < n; i++) {
    const th = mult * atr[i];
    if (dir === 0) {
      if (c[i].high > c[hiI].high) hiI = i;
      if (c[i].low < c[loI].low) loI = i;
      if (hiI === i && c[i].high - c[loI].low >= th) { push(loI, 'L'); dir = 1; ext = i; }
      else if (loI === i && c[hiI].high - c[i].low >= th) { push(hiI, 'H'); dir = -1; ext = i; }
      continue;
    }
    if (dir === 1) {
      if (c[i].high >= c[ext].high) ext = i;
      else if (c[ext].high - c[i].low >= mult * atr[ext]) { push(ext, 'H'); dir = -1; ext = i; }
    } else {
      if (c[i].low <= c[ext].low) ext = i;
      else if (c[i].high - c[ext].low >= mult * atr[ext]) { push(ext, 'L'); dir = 1; ext = i; }
    }
  }
  if (dir !== 0) push(ext, dir === 1 ? 'H' : 'L', true);
  return piv;
}
const SCALES = [['minor', 1.5, 1], ['intermediate', 3, 2], ['major', 6, 3.5]];
function multiScalePivots(c, atr = atrSeries(c)) { const out = {}; for (const [name, m] of SCALES) out[name] = zigzag(c, m, atr); return out; }

// ---------- Support / resistance zones ----------
function supportResistance(c, opts = {}) {
  validateCandles(c);
  const n = c.length, atr = atrSeries(c), A = atr[n - 1], price = c[n - 1].close;
  const lookback = Math.min(n, opts.lookback || n), start = n - lookback, maxLevels = opts.maxLevels || 6;
  const tol = opts.tolerance || 0.6 * A;
  const avgVol = c.slice(start).reduce((s, x) => s + x.volume, 0) / lookback || 1;
  const byIdx = new Map();
  for (const [scale, m, w] of SCALES) for (const p of zigzag(c, m, atr)) {
    if (p.i < start) continue;
    const key = p.i + p.type, old = byIdx.get(key);
    if (!old || old.w < w) byIdx.set(key, { i: p.i, t: p.t, p: p.p, type: p.type, w, scale, vol: Math.min(3, c[p.i].volume / avgVol) });
  }
  const pts = [...byIdx.values()].sort((a, b) => a.p - b.p);
  const clusters = [];
  for (const q of pts) {
    const cl = clusters[clusters.length - 1];
    if (cl && q.p - cl.last <= tol && q.p - cl.min <= 2.2 * tol) { cl.m.push(q); cl.last = q.p; }
    else clusters.push({ m: [q], min: q.p, last: q.p });
  }
  let levels = [];
  for (const cl of clusters) {
    const m = cl.m, idx = new Set(m.map(x => x.i));
    if (idx.size < 2) continue;
    let low = Math.min(...m.map(x => x.p)), high = Math.max(...m.map(x => x.p));
    if (high - low < 0.3 * A) { const mid = (low + high) / 2; low = mid - 0.15 * A; high = mid + 0.15 * A; }
    const lastI = Math.max(...m.map(x => x.i)), firstI = Math.min(...m.map(x => x.i));
    const recency = Math.exp(-(n - 1 - lastI) / (lookback * 0.35));
    const volF = m.reduce((s, x) => s + x.vol, 0) / m.length;
    const raw = m.reduce((s, x) => s + x.w, 0) * (0.5 + recency) * (0.8 + 0.2 * Math.min(2, volF));
    const mid = (low + high) / 2;
    // closes that went through the zone after its last touch (a broken level loses weight)
    let crosses = 0; for (let k = lastI + 1; k < n; k++) if ((c[k - 1].close - mid) * (c[k].close - mid) < 0) crosses++;
    levels.push({ type: price > high ? 'support' : price < low ? 'resistance' : 'pivot', low: +low.toPrecision(10), high: +high.toPrecision(10), mid: +mid.toPrecision(10),
      touches: idx.size, firstTime: c[firstI].time, lastTime: c[lastI].time, firstIndex: firstI, lastIndex: lastI, highs: m.filter(x => x.type === 'H').length, lows: m.filter(x => x.type === 'L').length,
      crossesSinceLastTouch: crosses, raw: raw / (1 + 0.25 * crosses), distanceATR: round(Math.abs(mid - price) / A, 2) });
  }
  const maxRaw = Math.max(1e-9, ...levels.map(l => l.raw));
  for (const l of levels) { l.strength = Math.round(clamp(100 * l.raw / maxRaw, 1, 100)); l.score = l.strength / (1 + l.distanceATR / 12); delete l.raw; }
  const pick = arr => arr.sort((a, b) => b.score - a.score);
  const above = pick(levels.filter(l => l.mid >= price)), below = pick(levels.filter(l => l.mid < price));
  const half = Math.ceil(maxLevels / 2);
  let chosen = above.slice(0, half).concat(below.slice(0, half));
  if (chosen.length < maxLevels) chosen = chosen.concat(pick(levels.filter(l => !chosen.includes(l))).slice(0, maxLevels - chosen.length));
  chosen.sort((a, b) => b.mid - a.mid);
  chosen.forEach(l => delete l.score);
  const res = chosen.filter(l => l.mid >= price).sort((a, b) => a.mid - b.mid)[0], sup = chosen.filter(l => l.mid < price).sort((a, b) => b.mid - a.mid)[0];
  return { kind: 'supportResistance', price, atr: A, levels: chosen, nearestResistance: res || null, nearestSupport: sup || null };
}

// ---------- Trendlines ----------
function lineAt(a, b, i) { return a.p + (b.p - a.p) * (i - a.i) / (b.i - a.i); }
function trendlines(c, opts = {}) {
  validateCandles(c);
  const n = c.length, atr = atrSeries(c), A = atr[n - 1], bs = barSeconds(c);
  const piv = zigzag(c, opts.mult || 2.5, atr).filter(p => !p.tentative).slice(-(opts.pivots || 36));
  const tol = 0.35 * A, out = [];
  for (const type of ['support', 'resistance']) {
    const P = piv.filter(p => p.type === (type === 'support' ? 'L' : 'H')), sgn = type === 'support' ? 1 : -1, cand = [];
    for (let x = 0; x < P.length; x++) for (let y = x + 1; y < P.length; y++) {
      const a = P[x], b = P[y]; if (b.i - a.i < 5) continue;
      let ok = true, broken = -1;
      for (let k = a.i; k < n && ok; k++) {
        const L = lineAt(a, b, k), ext = type === 'support' ? c[k].low : c[k].high;
        if (k <= b.i) { if (sgn * (ext - L) < -tol) ok = false; }
        else if (broken < 0 && sgn * (c[k].close - L) < -tol) broken = k;
      }
      if (!ok) continue;
      if (broken >= 0 && !opts.includeBroken) continue;
      const touchPts = P.filter(p => p.i >= a.i && (broken < 0 || p.i < broken) && Math.abs(p.p - lineAt(a, b, p.i)) <= tol);
      const touches = touchPts.length; if (touches < 2) continue;
      const span = (broken < 0 ? n - 1 : broken) - a.i, lastTouch = Math.max(...touchPts.map(p => p.i));
      const distNow = Math.abs(lineAt(a, b, n - 1) - c[n - 1].close) / A;
      if (distNow > (opts.maxDistATR != null ? opts.maxDistATR : 6) || lastTouch < n * 0.5) continue; // only lines still relevant to current price
      const recency = Math.exp(-(n - 1 - lastTouch) / (n * 0.3));
      const score = clamp(Math.round(touches * 20 + Math.min(25, 50 * span / n) + 20 * recency + 10 * (1 - distNow / 6) - (broken >= 0 ? 35 : 0) - (touches === 2 ? 10 : 0)), 0, 100);
      cand.push({ type, a, b, touches, score, broken, slope: (b.p - a.p) / (b.i - a.i), lastTouch });
    }
    cand.sort((p, q) => q.score - p.score || q.touches - p.touches || q.lastTouch - p.lastTouch);
    const keep = [];
    for (const l of cand) {
      if (keep.some(k => Math.abs(lineAt(k.a, k.b, n - 1) - lineAt(l.a, l.b, n - 1)) < 0.8 * A || (k.a.i === l.a.i && Math.abs(k.slope - l.slope) * (n - l.a.i) < 1.5 * A))) continue;
      keep.push(l); if (keep.length >= (opts.maxPerSide || 2)) break;
    }
    for (const l of keep) out.push({ type: l.type, from: pt(c, l.a.i, l.a.p, bs), through: pt(c, l.b.i, l.b.p, bs), to: pt(c, n - 1, lineAt(l.a, l.b, n - 1), bs),
      touches: l.touches, score: l.score, slopePerBar: +l.slope.toPrecision(6), priceNow: +lineAt(l.a, l.b, n - 1).toPrecision(10), broken: l.broken >= 0, breakTime: l.broken >= 0 ? c[l.broken].time : null });
  }
  return { kind: 'trendlines', atr: A, lines: out };
}

// ---------- Parallel channels ----------
function channels(c, opts = {}) {
  validateCandles(c);
  const n = c.length, atr = atrSeries(c), A = atr[n - 1], bs = barSeconds(c);
  const piv = zigzag(c, opts.mult || 2.5, atr).filter(p => !p.tentative);
  const base = trendlines(c, { maxPerSide: 6, mult: opts.mult, maxDistATR: 10 }).lines, res = [];
  for (const l of base) {
    const a = { i: l.from.i, p: l.from.p }, b = { i: l.through.i, p: l.through.p }, sup = l.type === 'support';
    let off = sup ? -Infinity : Infinity, at = a.i;
    for (let k = a.i; k < n; k++) { const d = (sup ? c[k].high : c[k].low) - lineAt(a, b, k); if (sup ? d > off : d < off) { off = d; at = k; } }
    const width = Math.abs(off); if (width < 1.5 * A || width > 14 * A) continue;
    const opp = piv.filter(p => p.i >= a.i && p.type === (sup ? 'H' : 'L') && Math.abs(p.p - lineAt(a, b, p.i) - off) <= 0.7 * A).length;
    if (opp < 2) continue;
    let inside = 0, tot = 0; for (let k = a.i; k < n; k++) { const lo = lineAt(a, b, k) + Math.min(0, off), hi = lineAt(a, b, k) + Math.max(0, off); tot++; if (c[k].close >= lo - 0.3 * A && c[k].close <= hi + 0.3 * A) inside++; }
    const contain = inside / tot; if (contain < 0.88) continue;
    const slopeATR = l.slopePerBar * (n - a.i) / A;
    const score = clamp(Math.round(l.score * 0.45 + opp * 14 + contain * 25 - Math.max(0, width / A - 8) * 3), 0, 100);
    res.push({ direction: slopeATR > 1 ? 'ascending' : slopeATR < -1 ? 'descending' : 'horizontal', baseType: l.type, from: l.from, to: l.through, through: pt(c, at, sup ? c[at].high : c[at].low, bs),
      offset: +off.toPrecision(8), widthATR: round(width / A, 2), touches: { base: l.touches, opposite: opp }, containment: round(contain, 3), score,
      upperNow: +(l.priceNow + Math.max(0, off)).toPrecision(10), lowerNow: +(l.priceNow + Math.min(0, off)).toPrecision(10) });
  }
  res.sort((p, q) => q.score - p.score);
  const keep = [];
  for (const ch of res) { if (keep.some(k => Math.abs(k.upperNow - ch.upperNow) < A && Math.abs(k.lowerNow - ch.lowerNow) < A)) continue; keep.push(ch); if (keep.length >= (opts.max || 2)) break; }
  return { kind: 'channels', atr: A, channels: keep };
}

// ---------- Chart patterns ----------
const PNAMES = {
  doubleTop: ['Double top', 'טופ כפול', 'bearish'], doubleBottom: ['Double bottom', 'תחתית כפולה', 'bullish'],
  headShoulders: ['Head & shoulders', 'ראש וכתפיים', 'bearish'], inverseHeadShoulders: ['Inverse head & shoulders', 'ראש וכתפיים הפוך', 'bullish'],
  ascendingTriangle: ['Ascending triangle', 'משולש עולה', 'bullish'], descendingTriangle: ['Descending triangle', 'משולש יורד', 'bearish'],
  symmetricalTriangle: ['Symmetrical triangle', 'משולש סימטרי', 'neutral'], risingWedge: ['Rising wedge', 'טריז עולה', 'bearish'],
  fallingWedge: ['Falling wedge', 'טריז יורד', 'bullish'], bullFlag: ['Bull flag', 'דגל שורי', 'bullish'], bearFlag: ['Bear flag', 'דגל דובי', 'bearish'],
  rectangle: ['Rectangle range', 'מלבן / טווח דשדוש', 'neutral']
};
function mkPattern(type, o) { const [en, he, bias] = PNAMES[type]; return Object.assign({ type, name: { en, he }, bias }, o, { confidence: Math.round(clamp(o.confidence, 0, 100)) }); }
function linreg(points) { const m = points.length, sx = points.reduce((s, q) => s + q.i, 0), sy = points.reduce((s, q) => s + q.p, 0), sxx = points.reduce((s, q) => s + q.i * q.i, 0), sxy = points.reduce((s, q) => s + q.i * q.p, 0); const d = m * sxx - sx * sx; const slope = d ? (m * sxy - sx * sy) / d : 0; return { slope, icpt: (sy - slope * sx) / m, at(i) { return this.icpt + this.slope * i; } }; }

function doubles(c, piv, atr, bs, recentFrom) {
  const out = [], n = c.length, A = atr[n - 1];
  for (let k = 0; k + 2 < piv.length; k++) {
    const [p1, m, p2] = [piv[k], piv[k + 1], piv[k + 2]];
    if (p2.i < recentFrom || p2.i - p1.i < 6) continue;
    const top = p1.type === 'H', sgn = top ? 1 : -1;
    const height = sgn * (Math.min(sgn * p1.p, sgn * p2.p) * sgn - m.p);
    if (height < 2.5 * A) continue;
    const diff = Math.abs(p1.p - p2.p); if (diff > Math.max(0.6 * A, 0.18 * height)) continue;
    const ext = top ? Math.max(p1.p, p2.p) : Math.min(p1.p, p2.p);
    let confirmed = false, invalid = false;
    for (let j = p2.i + 1; j < n; j++) { if (sgn * (c[j].close - m.p) < 0) confirmed = true; if (sgn * (c[j].close - ext) > 0.5 * A) invalid = true; }
    if (invalid) continue;
    const target = m.p - sgn * height;
    if (confirmed && c.slice(p2.i + 1).some(x => sgn * (x.close - target) <= 0)) continue; // already played out
    if (confirmed && sgn * (c[n - 1].close - m.p) > 0.5 * A) continue; // broke the neckline but came back: failed
    if (!confirmed && sgn * (c[n - 1].close - m.p) < -0.5 * A) continue;
    const v1 = c[p1.i].volume, v2 = c[p2.i].volume;
    const conf = 42 + 22 * (1 - diff / Math.max(0.6 * A, 0.18 * height)) + 14 * Math.min(1, height / (8 * A)) + (v2 < v1 ? 8 : 0) + (confirmed ? 14 : 0);
    out.push(mkPattern(top ? 'doubleTop' : 'doubleBottom', { confidence: conf, status: confirmed ? 'confirmed' : 'forming',
      points: [pt(c, p1.i, p1.p, bs), pt(c, m.i, m.p, bs), pt(c, p2.i, p2.p, bs)], labels: top ? ['Top 1', 'Neckline', 'Top 2'] : ['Bottom 1', 'Neckline', 'Bottom 2'],
      neckline: [pt(c, m.i, m.p, bs), pt(c, n - 1, m.p, bs)], target: +target.toPrecision(10), invalidation: +ext.toPrecision(10), startIndex: p1.i, endIndex: p2.i }));
  }
  return out;
}
function headShoulders(c, piv, atr, bs, recentFrom) {
  const out = [], n = c.length, A = atr[n - 1];
  for (let k = 0; k + 4 < piv.length; k++) {
    const [ls, n1, hd, n2, rs] = piv.slice(k, k + 5);
    if (rs.i < recentFrom) continue;
    const inv = ls.type === 'L', sgn = inv ? -1 : 1;
    const u = x => sgn * x; // transform so the pattern is always "head up"
    if (!(u(hd.p) > Math.max(u(ls.p), u(rs.p)) + 0.4 * A)) continue;
    const neckAt = i => n1.p + (n2.p - n1.p) * (i - n1.i) / (n2.i - n1.i);
    const height = u(hd.p) - u(neckAt(hd.i)); if (height < 3 * A) continue;
    const shDiff = Math.abs(ls.p - rs.p); if (shDiff > 0.4 * height) continue;
    if (u(ls.p) - u(neckAt(ls.i)) < 0.25 * height || u(rs.p) - u(neckAt(rs.i)) < 0.25 * height) continue;
    if (Math.abs(n1.p - n2.p) > 0.6 * height) continue;
    const symT = Math.abs((hd.i - ls.i) - (rs.i - hd.i)) / (rs.i - ls.i);
    let confirmed = false, invalid = false;
    for (let j = rs.i + 1; j < n; j++) { if (u(c[j].close) < u(neckAt(j))) confirmed = true; if (u(c[j].close) > u(hd.p)) invalid = true; }
    if (invalid) continue;
    const target = neckAt(Math.min(n - 1, rs.i + 1)) - sgn * height;
    if (confirmed && c.slice(rs.i + 1).some(x => u(x.close) <= u(target))) continue;
    if (confirmed && u(c[n - 1].close) > u(neckAt(n - 1)) + 0.5 * A) continue; // failed breakdown
    const conf = 45 + 20 * (1 - shDiff / (0.4 * height)) + 10 * (1 - symT) + 10 * Math.min(1, height / (8 * A)) + (confirmed ? 12 : 0) - 8 * Math.abs(n1.p - n2.p) / (0.6 * height);
    out.push(mkPattern(inv ? 'inverseHeadShoulders' : 'headShoulders', { confidence: conf, status: confirmed ? 'confirmed' : 'forming',
      points: [ls, n1, hd, n2, rs].map(p => pt(c, p.i, p.p, bs)), labels: ['LS', 'N1', 'Head', 'N2', 'RS'],
      neckline: [pt(c, n1.i, n1.p, bs), pt(c, n - 1, neckAt(n - 1), bs)], target: +target.toPrecision(10), invalidation: +hd.p.toPrecision(10), startIndex: ls.i, endIndex: rs.i }));
  }
  return out;
}
function converging(c, piv, atr, bs, recentFrom) {
  const out = [], n = c.length, A = atr[n - 1];
  const conf = piv.filter(p => !p.tentative);
  for (const k of [5, 6, 7]) {
    for (let endOff = 0; endOff <= 2; endOff++) {
      const seg = conf.slice(Math.max(0, conf.length - k - endOff), conf.length - endOff); if (seg.length < k) continue;
      const last = seg[seg.length - 1]; if (last.i < recentFrom) continue;
      const H = seg.filter(p => p.type === 'H'), L = seg.filter(p => p.type === 'L'); if (H.length < 2 || L.length < 2) continue;
      const up = linreg(H), lo = linreg(L), i0 = seg[0].i, i1 = last.i, span = i1 - i0; if (span < 10) continue;
      const resH = Math.max(...H.map(p => Math.abs(p.p - up.at(p.i)))), resL = Math.max(...L.map(p => Math.abs(p.p - lo.at(p.i))));
      if (resH > 0.8 * A || resL > 0.8 * A) continue;
      const nu = up.slope * span / A, nl = lo.slope * span / A, w0 = up.at(i0) - lo.at(i0), w1 = up.at(i1) - lo.at(i1);
      if (w0 < 2 * A || w1 <= 0) continue;
      let inside = 0; for (let j = i0; j <= i1; j++) if (c[j].close <= up.at(j) + 0.4 * A && c[j].close >= lo.at(j) - 0.4 * A) inside++;
      const contain = inside / (i1 - i0 + 1); if (contain < 0.9) continue;
      const flat = 1.2, ratio = w1 / w0; let type = null;
      if (Math.abs(nu) <= flat && Math.abs(nl) <= flat && ratio > 0.7 && ratio < 1.3) type = 'rectangle';
      else if (ratio < 0.8) {
        if (Math.abs(nu) <= flat && nl > flat) type = 'ascendingTriangle';
        else if (Math.abs(nl) <= flat && nu < -flat) type = 'descendingTriangle';
        else if (nu < -flat && nl > flat) type = 'symmetricalTriangle';
        else if (nu > flat && nl > flat && lo.slope > up.slope) type = 'risingWedge';
        else if (nu < -flat && nl < -flat && up.slope < lo.slope) type = 'fallingWedge';
      }
      if (!type) continue;
      const apex = up.slope !== lo.slope ? (lo.icpt - up.icpt) / (up.slope - lo.slope) : Infinity;
      if (type !== 'rectangle' && apex < i1) continue;
      let status = 'forming', brk = 0;
      for (let j = i1 + 1; j < n; j++) { if (c[j].close > up.at(j) + 0.3 * A) { status = 'breakout up'; brk = 1; break; } if (c[j].close < lo.at(j) - 0.3 * A) { status = 'breakdown'; brk = -1; break; } }
      if (brk === 0 && type !== 'rectangle' && apex <= n - 1) continue; // ran into its apex without a break → no longer a valid pattern
      const endI = type === 'rectangle' ? n - 1 : Math.min(n - 1, Math.floor(apex) - 1), upNow = up.at(endI), loNow = lo.at(endI);
      if (upNow - loNow <= 0) continue;
      if (brk === 0 && (c[n - 1].close > upNow + 1.5 * A || c[n - 1].close < loNow - 1.5 * A)) continue;
      if (brk === 1 && c[n - 1].close < upNow - 0.5 * A) continue; // failed breakout, back inside
      if (brk === -1 && c[n - 1].close > loNow + 0.5 * A) continue;
      let target, invalidation;
      const bias = PNAMES[type][2];
      if (type === 'risingWedge') { target = lo.at(i0); invalidation = upNow; }
      else if (type === 'fallingWedge') { target = up.at(i0); invalidation = loNow; }
      else if (bias === 'bullish' || brk === 1) { target = upNow + w0; invalidation = loNow; }
      else if (bias === 'bearish' || brk === -1) { target = loNow - w0; invalidation = upNow; }
      else { target = null; invalidation = null; }
      if (brk !== 0 && target != null && c.slice(i1 + 1).some(x => (brk === 1 ? x.high >= target : x.low <= target))) continue;
      const touches = seg.filter(p => Math.abs(p.p - (p.type === 'H' ? up.at(p.i) : lo.at(p.i))) <= 0.5 * A).length;
      const biasMatch = (brk === 1 && bias === 'bullish') || (brk === -1 && bias === 'bearish') ? 8 : brk !== 0 && bias !== 'neutral' ? -10 : 0;
      const confV = 34 + 16 * (1 - (resH + resL) / (1.6 * A)) + Math.min(20, touches * 4) + 18 * (contain - 0.9) / 0.1 + biasMatch + (k >= 6 ? 4 : 0);
      out.push(mkPattern(type, { confidence: confV, status, upper: [pt(c, i0, up.at(i0), bs), pt(c, endI, upNow, bs)], lower: [pt(c, i0, lo.at(i0), bs), pt(c, endI, loNow, bs)],
        points: seg.map(p => pt(c, p.i, p.p, bs)), target: target == null ? null : +target.toPrecision(10), targets: target == null ? { up: +(upNow + w0).toPrecision(10), down: +(loNow - w0).toPrecision(10) } : undefined,
        invalidation: invalidation == null ? null : +invalidation.toPrecision(10), upperNow: +upNow.toPrecision(10), lowerNow: +loNow.toPrecision(10), touches, startIndex: i0, endIndex: i1,
        slopes: { upperATRperSpan: round(nu, 2), lowerATRperSpan: round(nl, 2) } }));
    }
  }
  return out;
}
function flags(c, piv, atr, bs) {
  const out = [], n = c.length, A = atr[n - 1];
  for (let k = 0; k + 1 < piv.length; k++) {
    const a = piv[k], b = piv[k + 1]; if (b.tentative && b.i === n - 1) continue;
    const bull = a.type === 'L', move = Math.abs(b.p - a.p), bars = b.i - a.i;
    if (bars < 2 || bars > 18 || move < 5 * A || move / bars < 0.45 * A) continue;
    const len = n - 1 - b.i; if (len < 4 || len > 35) continue;
    const cons = c.slice(b.i + 1);
    const hi = Math.max(...cons.map(x => x.high)), lo = Math.min(...cons.map(x => x.low));
    const retrace = bull ? (b.p - lo) / move : (hi - b.p) / move;
    if (retrace > 0.5 || (bull ? hi > b.p + 0.3 * A : lo < b.p - 0.3 * A)) continue;
    const ptsC = cons.map((x, j) => ({ i: b.i + 1 + j, p: x.close })), reg = linreg(ptsC);
    const slopeATR = reg.slope * len / A;
    if (bull ? slopeATR > 0.8 : slopeATR < -0.8) continue; // flag should drift against (or sideways to) the pole
    const upR = linreg(cons.map((x, j) => ({ i: b.i + 1 + j, p: x.high }))), loR = linreg(cons.map((x, j) => ({ i: b.i + 1 + j, p: x.low })));
    const s0 = b.i + 1, e0 = n - 1;
    const conf = 40 + 15 * Math.min(1, move / (10 * A)) + 15 * (1 - retrace / 0.5) + 10 * Math.min(1, (move / bars) / A) + (len >= 6 && len <= 25 ? 8 : 0);
    out.push(mkPattern(bull ? 'bullFlag' : 'bearFlag', { confidence: conf, status: 'forming', pole: [pt(c, a.i, a.p, bs), pt(c, b.i, b.p, bs)],
      upper: [pt(c, s0, upR.at(s0), bs), pt(c, e0, upR.at(e0), bs)], lower: [pt(c, s0, loR.at(s0), bs), pt(c, e0, loR.at(e0), bs)],
      target: +(bull ? upR.at(e0) + move : loR.at(e0) - move).toPrecision(10), invalidation: +(bull ? lo : hi).toPrecision(10), retracement: round(retrace, 3), startIndex: a.i, endIndex: n - 1,
      points: [pt(c, a.i, a.p, bs), pt(c, b.i, b.p, bs)] }));
  }
  return out;
}
function patterns(c, opts = {}) {
  validateCandles(c);
  const n = c.length, atr = atrSeries(c), bs = barSeconds(c), recentFrom = n - Math.max(50, Math.round(n * (opts.recentFraction || 0.2)));
  let all = [];
  for (const m of opts.mults || [1.5, 2.5, 4]) {
    const piv = zigzag(c, m, atr);
    const tag = arr => arr.map(p => Object.assign(p, { scaleATR: m }));
    all = all.concat(tag(doubles(c, piv, atr, bs, recentFrom)), tag(headShoulders(c, piv, atr, bs, recentFrom)), tag(converging(c, piv, atr, bs, recentFrom)), m <= 2.5 ? tag(flags(c, piv, atr, bs)) : []);
  }
  all.sort((a, b) => b.confidence - a.confidence || b.endIndex - a.endIndex);
  const keep = [];
  for (const p of all) {
    const overl = keep.some(k => k.type === p.type && Math.min(k.endIndex, p.endIndex) - Math.max(k.startIndex, p.startIndex) > 0.4 * (p.endIndex - p.startIndex));
    const clash = keep.some(k => ['bullFlag', 'bearFlag'].includes(p.type) === ['bullFlag', 'bearFlag'].includes(k.type) && Math.min(k.endIndex, p.endIndex) - Math.max(k.startIndex, p.startIndex) > 0.7 * (p.endIndex - p.startIndex) && k.bias !== p.bias && k.bias !== 'neutral' && p.bias !== 'neutral' && k.confidence - p.confidence > 0);
    if (overl || clash) continue;
    if (p.confidence < (opts.minConfidence != null ? opts.minConfidence : 45)) continue;
    keep.push(p);
  }
  return { kind: 'patterns', atr: atr[n - 1], patterns: keep.slice(0, opts.max || 4) };
}

// ---------- Elliott wave proposals ----------
// Hard rules (impulse, transformed so it always points up):
//  R1 wave 2 never retraces more than 100% of wave 1 (p2 > p0)
//  R2 wave 3 is never the shortest of waves 1, 3, 5
//  R3 wave 4 never enters wave 1 territory (p4 > p1)
//  plus structural: wave 3 ends beyond wave 1 (p3 > p1)
function impulseRules(v) {
  const w1 = v[1] - v[0], w2 = v[1] - v[2], w3 = v[3] - v[2], w4 = v.length > 4 ? v[3] - v[4] : null, w5 = v.length > 5 ? v[5] - v[4] : null;
  const r = { wave1Up: w1 > 0, wave2Under100: v[2] > v[0] && w2 > 0, wave3BeyondWave1: v[3] > v[1], wave3NotShortest: w5 == null ? true : !(w3 < w1 && w3 < w5), wave4NoOverlap: w4 == null ? true : v[4] > v[1] && w4 > 0, wave5Positive: w5 == null ? true : w5 > 0 };
  // with wave 5 unfinished, rule R2 can only be checked once wave 5 exists
  return r;
}
function scoreImpulse(v, idx) {
  const w1 = v[1] - v[0], w2 = v[1] - v[2], w3 = v[3] - v[2], w4 = v[3] - v[4];
  const r2 = w2 / w1, r3 = w3 / w1, r4 = w4 / w3;
  let s = 0.25 * Math.max(gauss(r2, 0.56, 0.14), 0.6 * gauss(r2, 0.786, 0.1)) + 0.25 * Math.max(gauss(r3, 1.618, 0.45), 0.7 * gauss(r3, 2.618, 0.5)) + 0.2 * Math.max(gauss(r4, 0.382, 0.12), 0.6 * gauss(r4, 0.236, 0.08));
  const ratios = { wave2Retrace: round(r2, 3), wave3ToWave1: round(r3, 3), wave4Retrace: round(r4, 3) };
  if (v.length > 5) { const w5 = v[5] - v[4], r5 = w5 / w1; ratios.wave5ToWave1 = round(r5, 3); s += 0.15 * Math.max(gauss(r5, 1, 0.25), gauss(r5, 0.618, 0.15), 0.6 * gauss(r5, 1.618, 0.3)); if (v[5] <= v[3]) s -= 0.1; }
  else s += 0.08;
  s += 0.1 * Math.min(1, Math.abs(r2 - r4) / 0.25); // alternation of corrections
  const t1 = idx[1] - idx[0], t3 = idx[3] - idx[2], t5 = idx.length > 5 ? idx[5] - idx[4] : Infinity;
  s += 0.05 * (t3 >= Math.min(t1, t5) ? 1 : 0);
  return { score: Math.round(clamp(s, 0, 1) * 100), ratios };
}
function correctionRules(u) { const A = u[1] - u[0], B = u[1] - u[2], C = u[3] - u[2]; return { waveAPositive: A > 0, waveBUnder100: B > 0 && u[2] > u[0], waveCBeyondA: u[3] > u[1] && C > 0 }; }
function scoreCorrection(u) { const A = u[1] - u[0], B = u[1] - u[2], C = u[3] - u[2], rb = B / A, rc = C / A; const s = 0.45 * Math.max(gauss(rb, 0.56, 0.15), 0.7 * gauss(rb, 0.786, 0.08)) + 0.45 * Math.max(gauss(rc, 1, 0.2), 0.7 * gauss(rc, 1.618, 0.3), 0.6 * gauss(rc, 0.618, 0.1)) + 0.1; return { score: Math.round(clamp(s, 0, 1) * 100), ratios: { waveBRetrace: round(rb, 3), waveCToWaveA: round(rc, 3) } }; }
function elliott(c, opts = {}) {
  validateCandles(c);
  const n = c.length, atr = atrSeries(c), A = atr[n - 1], bs = barSeconds(c), price = c[n - 1].close, cands = [];
  const recentFrom = n - Math.max(40, Math.round(n * 0.15));
  for (const m of opts.mults || [2, 3, 4.5, 6.5]) {
    const P = zigzag(c, m, atr), conf = P.filter(p => !p.tentative);
    // complete impulses (6 pivots) and impulses with wave 5 in progress (5 confirmed pivots, price beyond wave 4)
    for (const len of [6, 5]) for (let s = Math.max(0, conf.length - len - 4); s + len <= conf.length; s++) {
      const seq = conf.slice(s, s + len), last = seq[len - 1];
      if (last.i < recentFrom - (len === 5 ? 0 : n * 0.1)) continue;
      const dir = seq[0].type === 'L' ? 1 : -1, v = seq.map(p => p.p * dir);
      const rules = impulseRules(v); if (!Object.values(rules).every(Boolean)) continue;
      if (len === 5) { const cur = price * dir; if (!(cur > v[4])) continue; // wave 5 must be under way
        const w1 = v[1] - v[0], w3 = v[3] - v[2], ext5 = Math.max(...c.slice(last.i).map(x => (dir > 0 ? x.high : x.low) * dir)); if (w3 < w1 && w3 < ext5 - v[4]) continue; } // R2 already violated by the running wave 5
      else if (c.slice(last.i + 1).some(x => (dir > 0 ? x.high : x.low) * dir > v[5])) continue; // price went beyond wave 5 → count invalidated
      const { score, ratios } = scoreImpulse(v, seq.map(p => p.i));
      const rec = 1 - Math.min(1, (n - 1 - last.i) / (n * 0.25));
      const sc = score * (0.75 + 0.25 * rec) - (len === 5 ? 4 : 0);
      const waves = seq.map((p, j) => Object.assign(pt(c, p.i, p.p, bs), { label: j === 0 ? '0' : String(j) }));
      let invalidation, next;
      if (len === 6) { invalidation = { price: seq[5].p, reason: { en: `Count wrong if price goes ${dir > 0 ? 'above' : 'below'} the wave-5 extreme (wave 5 still extending)`, he: `הספירה שגויה אם המחיר ${dir > 0 ? 'עולה מעל' : 'יורד מתחת ל'}קצה גל 5 (גל 5 עדיין מתארך)` } };
        const tot = Math.abs(seq[5].p - seq[0].p), z1 = seq[5].p - dir * 0.382 * tot, z2 = seq[5].p - dir * 0.618 * tot;
        next = { en: `Impulse looks complete – an A-B-C correction is typical, often toward ${fmt(Math.min(z1, z2))}–${fmt(Math.max(z1, z2))} (38.2–61.8% retracement).`, he: `נראה שהגל האימפולסיבי הושלם – בדרך כלל מגיע תיקון A-B-C, לעיתים קרובות לאזור ${fmt(Math.min(z1, z2))}–${fmt(Math.max(z1, z2))} (תיקון 38.2–61.8%).`, zone: [+Math.min(z1, z2).toPrecision(10), +Math.max(z1, z2).toPrecision(10)] };
      } else { invalidation = { price: seq[1].p, reason: { en: `Count invalid if price goes ${dir > 0 ? 'below' : 'above'} the wave-1 extreme (wave 4 may not overlap wave 1)`, he: `הספירה מתבטלת אם המחיר ${dir > 0 ? 'יורד מתחת ל' : 'עולה מעל '}קצה גל 1 (גל 4 לא חופף לגל 1)` } };
        const w1 = Math.abs(seq[1].p - seq[0].p), t1 = seq[4].p + dir * 0.618 * w1, t2 = seq[4].p + dir * w1;
        waves.push(Object.assign(pt(c, n - 1, c[n - 1][dir > 0 ? 'high' : 'low'], bs), { label: '5?' }));
        next = { en: `Wave 5 may be in progress; common targets ${fmt(Math.min(t1, t2))}–${fmt(Math.max(t1, t2))} (0.618–1.0 × wave 1).`, he: `ייתכן שגל 5 בתהליך; יעדים נפוצים ${fmt(Math.min(t1, t2))}–${fmt(Math.max(t1, t2))} (0.618–1.0 מגל 1).`, zone: [+Math.min(t1, t2).toPrecision(10), +Math.max(t1, t2).toPrecision(10)] };
      }
      cands.push({ kind: 'impulse', direction: dir > 0 ? 'bullish' : 'bearish', complete: len === 6, scaleATR: m, score: Math.round(sc), rawScore: score, rules, ratios, waves, invalidation: Object.assign({ price: +invalidation.price.toPrecision(10) }, { reason: invalidation.reason }), next, key: seq.map(p => p.i).join(',') });
    }
    // A-B-C corrections (4 pivots)
    for (let s = Math.max(0, conf.length - 8); s + 4 <= conf.length; s++) {
      const seq = conf.slice(s, s + 4), last = seq[3]; if (last.i < recentFrom) continue;
      const d = seq[0].type === 'H' ? -1 : 1, u = seq.map(p => p.p * d);
      const rules = correctionRules(u); if (!Object.values(rules).every(Boolean)) continue;
      if (c.slice(last.i + 1).some(x => (d > 0 ? x.high : x.low) * d > u[3])) continue; // already exceeded C
      if (d * (price - seq[3].p) > 0 && Math.abs(price - seq[3].p) > Math.abs(seq[3].p - seq[0].p)) continue; // price already far beyond C → stale
      const { score, ratios } = scoreCorrection(u);
      const rec = 1 - Math.min(1, (n - 1 - last.i) / (n * 0.25));
      const waves = seq.map((p, j) => Object.assign(pt(c, p.i, p.p, bs), { label: ['0', 'A', 'B', 'C'][j] }));
      cands.push({ kind: 'correction', direction: d > 0 ? 'up' : 'down', complete: true, scaleATR: m, score: Math.round(score * (0.75 + 0.25 * rec) - 6), rawScore: score, rules, ratios, waves,
        invalidation: { price: +seq[3].p.toPrecision(10), reason: { en: `Correction view fails if price extends ${d > 0 ? 'above' : 'below'} the C extreme`, he: `תרחיש התיקון נכשל אם המחיר ממשיך ${d > 0 ? 'מעל' : 'מתחת ל'}קצה גל C` } },
        next: { en: `A-B-C ${d > 0 ? 'up' : 'down'} looks complete; the prior trend may resume while price stays ${d > 0 ? 'below' : 'above'} ${fmt(seq[3].p)}.`, he: `תיקון A-B-C ${d > 0 ? 'עולה' : 'יורד'} נראה מושלם; המגמה הקודמת עשויה להתחדש כל עוד המחיר ${d > 0 ? 'מתחת ל' : 'מעל '}${fmt(seq[3].p)}.` }, key: seq.map(p => p.i).join(',') });
    }
  }
  cands.sort((a, b) => b.score - a.score || b.waves[b.waves.length - 1].i - a.waves[a.waves.length - 1].i);
  const uniq = []; for (const x of cands) if (!uniq.some(u => u.key === x.key && u.kind === x.kind)) uniq.push(x);
  const primary = uniq[0] || null;
  const alternate = primary ? uniq.find(x => x !== primary && (x.kind !== primary.kind || x.direction !== primary.direction || x.key.split(',').filter(k => primary.key.split(',').includes(k)).length < 3)) || null : null;
  const strip = x => { if (!x) return null; const o = Object.assign({}, x); delete o.key; return o; };
  return { kind: 'elliott', label: 'proposal', atr: A, primary: strip(primary), alternate: strip(alternate), candidatesConsidered: cands.length,
    note: { en: 'Elliott counts are subjective; this is an automated proposal that only satisfies the hard rules and scores Fibonacci guidelines.', he: 'ספירות אליוט סובייקטיביות; זו הצעה אוטומטית שעומדת בכללים הנוקשים ומדורגת לפי יחסי פיבונאצ׳י.' } };
}

// ---------- Summary + all-in-one ----------
function summarize(r, ctx = {}) {
  const sym = ctx.symbol || '', tf = ctx.timeframe || '', en = [], he = [];
  const head = [sym, tf].filter(Boolean).join(' ');
  if (r.sr) {
    const R = r.sr.nearestResistance, S = r.sr.nearestSupport;
    if (R) { en.push(`Nearest resistance ${fmt(R.low)}–${fmt(R.high)} (strength ${R.strength}, ${R.touches} touches).`); he.push(`התנגדות קרובה ${fmt(R.low)}–${fmt(R.high)} (חוזק ${R.strength}, ${R.touches} נגיעות).`); }
    if (S) { en.push(`Nearest support ${fmt(S.low)}–${fmt(S.high)} (strength ${S.strength}, ${S.touches} touches).`); he.push(`תמיכה קרובה ${fmt(S.low)}–${fmt(S.high)} (חוזק ${S.strength}, ${S.touches} נגיעות).`); }
  }
  if (r.trendlines && r.trendlines.lines.length) { const t = r.trendlines.lines[0]; en.push(`Main trendline: ${t.type} at ${fmt(t.priceNow)} now (${t.touches} touches).`); he.push(`קו מגמה עיקרי: ${t.type === 'support' ? 'תמיכה' : 'התנגדות'} באזור ${fmt(t.priceNow)} כעת (${t.touches} נגיעות).`); }
  if (r.channels && r.channels.channels.length) { const ch = r.channels.channels[0]; const heDir = { ascending: 'עולה', descending: 'יורד', horizontal: 'אופקי' }[ch.direction]; en.push(`${ch.direction[0].toUpperCase() + ch.direction.slice(1)} channel ${fmt(ch.lowerNow)}–${fmt(ch.upperNow)}.`); he.push(`תעלה ${heDir} ${fmt(ch.lowerNow)}–${fmt(ch.upperNow)}.`); }
  if (r.patterns) {
    if (!r.patterns.patterns.length) { en.push('No clear chart pattern right now.'); he.push('אין כרגע תבנית גרף ברורה.'); }
    for (const p of r.patterns.patterns.slice(0, 3)) {
      const tg = p.target != null ? `, target ${fmt(p.target)}` : '', iv = p.invalidation != null ? `, invalid beyond ${fmt(p.invalidation)}` : '';
      const tgH = p.target != null ? `, יעד ${fmt(p.target)}` : '', ivH = p.invalidation != null ? `, מתבטל מעבר ל-${fmt(p.invalidation)}` : '';
      const stH = { forming: 'בהתהוות', confirmed: 'מאושר', 'breakout up': 'פריצה למעלה', breakdown: 'שבירה למטה' }[p.status] || p.status;
      en.push(`${p.name.en} (${p.status}, ${p.confidence}%)${tg}${iv}.`); he.push(`${p.name.he} (${stH}, ${p.confidence}%)${tgH}${ivH}.`);
    }
  }
  if (r.elliott && r.elliott.primary) {
    const e = r.elliott.primary;
    const k = e.kind === 'impulse' ? `${e.direction} impulse ${e.complete ? '1-5 (complete)' : '1-4, wave 5 in progress'}` : `A-B-C correction ${e.direction}`;
    const kH = e.kind === 'impulse' ? `גל אימפולסיבי ${e.direction === 'bullish' ? 'שורי' : 'דובי'} ${e.complete ? '1-5 (הושלם)' : '1-4, גל 5 בתהליך'}` : `תיקון A-B-C ${e.direction === 'up' ? 'עולה' : 'יורד'}`;
    en.push(`Elliott proposal: ${k}, score ${e.score}. Invalidation ${fmt(e.invalidation.price)}.`); he.push(`הצעת אליוט: ${kH}, ציון ${e.score}. ביטול ב-${fmt(e.invalidation.price)}.`);
  } else if (r.elliott) { en.push('Elliott: no count satisfies the rules on recent swings.'); he.push('אליוט: אין ספירה שעומדת בכללים על התנודות האחרונות.'); }
  return { en: (head ? head + ': ' : '') + en.join(' '), he: (head ? head + ': ' : '') + he.join(' ') };
}
function analyzeAll(c, opts = {}) {
  const t0 = Date.now();
  const r = { sr: supportResistance(c, opts.sr), trendlines: trendlines(c, opts.trendlines), channels: channels(c, opts.channels), patterns: patterns(c, opts.patterns), elliott: elliott(c, opts.elliott) };
  r.summary = summarize(r, opts);
  r.ms = Date.now() - t0; r.version = VERSION; r.candles = c.length; r.lastTime = c[c.length - 1].time; r.price = c[c.length - 1].close;
  return r;
}
return { VERSION, atrSeries, zigzag, multiScalePivots, supportResistance, trendlines, channels, patterns, elliott, analyzeAll, summarize, impulseRules, correctionRules, barSeconds, PATTERN_NAMES: PNAMES };
});
