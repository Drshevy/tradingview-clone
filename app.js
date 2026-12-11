/* Trading View Clone – main chart with persistent drawings.
   Real market data only: Binance public REST + WebSocket. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const LWC = window.LightweightCharts;
const TZ = 'Asia/Jerusalem';
const REST = ['https://api.binance.com', 'https://data-api.binance.vision'];
const WSS = ['wss://stream.binance.com/ws/', 'wss://data-stream.binance.vision/ws/', 'wss://stream.binance.com:9443/ws/'];
const TFS = [['1m','1m',60],['5m','5m',300],['15m','15m',900],['30m','30m',1800],['1h','1h',3600],['4h','4h',14400],['1D','1d',86400],['1W','1w',604800]];
const RANGES = [['1D','5m',86400],['5D','15m',5*86400],['1M','1h',30*86400],['3M','4h',90*86400],['6M','1D',182*86400],['YTD','1D','ytd'],['1Y','1D',365*86400],['All','1W','all']];
const UP = '#089981', DOWN = '#f23645', BLUE = '#2962ff';
const COLORS = ['#2962ff','#f23645','#089981','#ff9800','#ffeb3b','#9c27b0','#00bcd4','#ffffff'];
const LS = { sym:'tvc3_sym', tf:'tvc3_tf', type:'tvc3_type', ind:'tvc3_ind', magnet:'tvc3_magnet', watch:'tvc3_watch', panel:'tvc3_panel', style:'tvc3_style', draw:'tvc3_drawings_' };
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { flash('Could not save (browser storage full or blocked)'); } };

const S = {
  sym: (new URLSearchParams(location.search).get('symbol') || lsGet(LS.sym, 'BTCUSDT')).toUpperCase().replace(/^BINANCE:/, '').replace(/[^A-Z0-9]/g, ''),
  tf: lsGet(LS.tf, '1h'), type: lsGet(LS.type, 'candles'),
  ind: new Set(lsGet(LS.ind, ['vol'])), magnet: lsGet(LS.magnet, false),
  locked: false, hidden: false, stay: false,
  candles: [], idx: new Map(), gen: 0, ws: null, wsTry: 0, ready: false, loadingMore: false, noMore: false, lock: 0,
  tool: 'cursor', drawings: [], sel: null, draft: null, drag: null, undo: [], redo: [],
  style: Object.assign({ color: BLUE, width: 2, dash: 0 }, lsGet(LS.style, {})),
  pendingRange: null
};
if (!S.sym) S.sym = 'BTCUSDT';
if (!TFS.find(t => t[0] === S.tf)) S.tf = '1h';
// layout mode: normal | display (TV) | remote (phone). ?mode=… overrides and is remembered.
const MODE = (() => { const q = new URLSearchParams(location.search).get('mode'); if (q && /^(normal|display|remote)$/.test(q)) lsSet('tvc3_mode', q); const m = q || lsGet('tvc3_mode', 'normal'); return /^(display|remote)$/.test(m) ? m : 'normal'; })();
document.body.classList.add('mode-' + MODE);
// change notifications for the sync layer (sync.js)
const bus = new EventTarget(); let quiet = 0;
const emit = k => { if (!quiet) bus.dispatchEvent(new CustomEvent(k)); };
const tfSec = () => TFS.find(t => t[0] === S.tf)[2];
const tfApi = () => TFS.find(t => t[0] === S.tf)[1];

// ---------- formatting ----------
const dtf = o => new Intl.DateTimeFormat('en-GB', Object.assign({ timeZone: TZ, hour12: false }, o));
const fT = dtf({ hour: '2-digit', minute: '2-digit' }), fD = dtf({ day: 'numeric' }), fM = dtf({ month: 'short' }), fY = dtf({ year: 'numeric' });
const fFull = dtf({ weekday: 'short', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const fDate = dtf({ weekday: 'short', day: '2-digit', month: 'short', year: '2-digit' });
const fClock = dtf({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
function digits(v) { v = Math.abs(v); return v >= 1000 ? 2 : v >= 10 ? 3 : v >= 1 ? 4 : v >= 0.01 ? 5 : 8; }
const fp = (v, d) => v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d != null ? d : digits(v), maximumFractionDigits: d != null ? d : digits(v) });
const fvol = v => v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(2) + 'K' : (+v).toFixed(2);
const timeLabel = t => (tfSec() >= 86400 ? fDate : fFull).format(new Date(t * 1000));

// ---------- charts ----------
const baseOpts = () => ({
  autoSize: true,
  layout: { background: { type: 'solid', color: '#131722' }, textColor: '#b2b5be', fontSize: 12, fontFamily: '-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif' },
  grid: { vertLines: { color: 'rgba(42,46,57,.6)' }, horzLines: { color: 'rgba(42,46,57,.6)' } },
  crosshair: { mode: LWC.CrosshairMode.Normal, vertLine: { color: '#9598a1', width: 1, style: 3, labelBackgroundColor: '#363a45' }, horzLine: { color: '#9598a1', width: 1, style: 3, labelBackgroundColor: '#363a45' } },
  rightPriceScale: { borderColor: '#2a2e39', minimumWidth: 72 },
  timeScale: { borderColor: '#2a2e39', timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 7, tickMarkFormatter: (t, type) => { const d = new Date(t * 1000); return type === 0 ? fY.format(d) : type === 1 ? fM.format(d) : type === 2 ? fD.format(d) : fT.format(d); } },
  localization: { timeFormatter: t => timeLabel(t), priceFormatter: p => fp(p) }
});
const main = LWC.createChart($('mainChart'), baseOpts());
const subOpts = () => Object.assign(baseOpts(), { localization: { timeFormatter: t => timeLabel(t), priceFormatter: p => p.toFixed(2) } });
const rsiC = LWC.createChart($('rsiChart'), subOpts());
const macdC = LWC.createChart($('macdChart'), subOpts());
const charts = [main, rsiC, macdC];
const ts = () => main.timeScale();
let series = null; // main price series
const vol = main.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
main.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

const lineOpt = (color, w = 1, extra = {}) => Object.assign({ color, lineWidth: w, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, extra);
const IND = {
  vol:    { name: 'Volume', desc: 'Volume histogram' },
  sma20:  { name: 'SMA 20', desc: 'Simple moving average (20)', color: '#ff9800', n: 20, kind: 'sma' },
  sma50:  { name: 'SMA 50', desc: 'Simple moving average (50)', color: '#2196f3', n: 50, kind: 'sma' },
  sma200: { name: 'SMA 200', desc: 'Simple moving average (200)', color: '#e040fb', n: 200, kind: 'sma', w: 2 },
  ema20:  { name: 'EMA 20', desc: 'Exponential moving average (20)', color: '#ffeb3b', n: 20, kind: 'ema' },
  ema50:  { name: 'EMA 50', desc: 'Exponential moving average (50)', color: '#4caf50', n: 50, kind: 'ema' },
  ema200: { name: 'EMA 200', desc: 'Exponential moving average (200)', color: '#ff5722', n: 200, kind: 'ema', w: 2 },
  bb:     { name: 'Bollinger Bands', desc: 'BB (20, 2)', color: '#2962ff' },
  vwap:   { name: 'VWAP', desc: 'Volume-weighted average price (resets daily; monthly on 1D, yearly on 1W)', color: '#e91e63' },
  rsi:    { name: 'Relative Strength Index', desc: 'RSI (14) – separate pane', color: '#7e57c2' },
  macd:   { name: 'MACD', desc: 'MACD (12, 26, 9) – separate pane', color: '#2962ff' }
};
const SER = {};
for (const k of ['sma20','sma50','sma200','ema20','ema50','ema200']) SER[k] = [main.addLineSeries(lineOpt(IND[k].color, IND[k].w || 1))];
SER.vwap = [main.addLineSeries(lineOpt('#e91e63', 2))];
SER.bb = [main.addLineSeries(lineOpt('#2962ff')), main.addLineSeries(lineOpt('#ff6d00', 1, { lineStyle: 2 })), main.addLineSeries(lineOpt('#2962ff'))];
const rsiS = rsiC.addLineSeries({ color: '#7e57c2', lineWidth: 2, priceLineVisible: false });
// invisible whitespace series give the sub-panes one time point per candle, so logical ranges line up with the main chart
const PAD = [rsiC, macdC].map(c => c.addLineSeries({ visible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }));
for (const p of [70, 30]) rsiS.createPriceLine({ price: p, color: '#787b86', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
const macdH = macdC.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
const macdL = macdC.addLineSeries({ color: '#2962ff', lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
const macdSg = macdC.addLineSeries({ color: '#ff6d00', lineWidth: 2, priceLineVisible: false, lastValueVisible: false });

function makeMainSeries() {
  if (series) main.removeSeries(series);
  const t = S.type;
  if (t === 'bars') series = main.addBarSeries({ upColor: UP, downColor: DOWN, thinBars: false });
  else if (t === 'line') series = main.addLineSeries({ color: BLUE, lineWidth: 2 });
  else if (t === 'area') series = main.addAreaSeries({ lineColor: BLUE, topColor: 'rgba(41,98,255,.28)', bottomColor: 'rgba(41,98,255,0)', lineWidth: 2 });
  else if (t === 'hollow') series = main.addCandlestickSeries({ upColor: 'rgba(0,0,0,0)', downColor: DOWN, borderVisible: true, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN });
  else series = main.addCandlestickSeries({ upColor: UP, downColor: DOWN, borderVisible: false, wickUpColor: UP, wickDownColor: DOWN });
  series.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
  if (S.candles.length) series.setData(mainData());
}
function heikin(d) { const o = []; let po, pc; for (const c of d) { const cl = (c.open + c.high + c.low + c.close) / 4; const op = po == null ? (c.open + c.close) / 2 : (po + pc) / 2; o.push({ time: c.time, open: op, high: Math.max(c.high, op, cl), low: Math.min(c.low, op, cl), close: cl }); po = op; pc = cl; } return o; }
function mainData() { const d = S.candles; if (S.type === 'line' || S.type === 'area') return d.map(c => ({ time: c.time, value: c.close })); if (S.type === 'ha') return heikin(d); return d.map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })); }
function mainLast() { const d = S.candles, c = d[d.length - 1]; if (S.type === 'line' || S.type === 'area') return { time: c.time, value: c.close }; if (S.type === 'ha') { const h = heikin(d); return h[h.length - 1]; } return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }

// ---------- indicator math ----------
function sma(d, n) { const o = []; let s = 0; for (let i = 0; i < d.length; i++) { s += d[i].close; if (i >= n) s -= d[i - n].close; if (i >= n - 1) o.push({ time: d[i].time, value: s / n }); } return o; }
function ema(d, n, key = 'close') { const o = []; const k = 2 / (n + 1); let e = null, s = 0; for (let i = 0; i < d.length; i++) { const v = d[i][key]; if (i < n - 1) { s += v; continue; } if (e === null) { s += v; e = s / n; } else e = v * k + e * (1 - k); o.push({ time: d[i].time, value: e }); } return o; }
function bb(d, n = 20, m = 2) { const U = [], M = [], L = []; for (let i = n - 1; i < d.length; i++) { let s = 0, q = 0; for (let j = i - n + 1; j <= i; j++) s += d[j].close; const mean = s / n; for (let j = i - n + 1; j <= i; j++) q += (d[j].close - mean) ** 2; const sd = Math.sqrt(q / n), t = d[i].time; U.push({ time: t, value: mean + m * sd }); M.push({ time: t, value: mean }); L.push({ time: t, value: mean - m * sd }); } return { U, M, L }; }
function rsi(d, n = 14) { const o = []; if (d.length <= n) return o; let g = 0, l = 0; for (let i = 1; i <= n; i++) { const c = d[i].close - d[i - 1].close; if (c >= 0) g += c; else l -= c; } g /= n; l /= n; const v = () => l === 0 ? 100 : 100 - 100 / (1 + g / l); o.push({ time: d[n].time, value: v() }); for (let i = n + 1; i < d.length; i++) { const c = d[i].close - d[i - 1].close; g = (g * (n - 1) + Math.max(c, 0)) / n; l = (l * (n - 1) + Math.max(-c, 0)) / n; o.push({ time: d[i].time, value: v() }); } return o; }
function macd(d) { const ef = ema(d, 12), es = ema(d, 26); const fm = new Map(ef.map(x => [x.time, x.value])); const line = es.map(x => ({ time: x.time, close: fm.get(x.time) - x.value })); const sig = ema(line, 9); const lm = new Map(line.map(x => [x.time, x.close])); return { L: line.map(x => ({ time: x.time, value: x.close })), S: sig, H: sig.map(x => { const h = lm.get(x.time) - x.value; return { time: x.time, value: h, color: h >= 0 ? 'rgba(8,153,129,.75)' : 'rgba(242,54,69,.75)' }; }) }; }
function vwapKey(t) { const s = tfSec(), d = new Date(t * 1000); return s < 86400 ? Math.floor(t / 86400) : s < 604800 ? d.getUTCFullYear() * 12 + d.getUTCMonth() : d.getUTCFullYear(); }
function vwap(d) { const o = []; let pv = 0, v = 0, key = null; for (const c of d) { const k = vwapKey(c.time); if (k !== key) { key = k; pv = 0; v = 0; } const tp = (c.high + c.low + c.close) / 3; pv += tp * c.volume; v += c.volume; o.push({ time: c.time, value: v ? pv / v : tp }); } return o; }
const volPt = c => ({ time: c.time, value: c.volume, color: c.close >= c.open ? 'rgba(8,153,129,.5)' : 'rgba(242,54,69,.5)' });

let calc = {}; // time -> value maps of the latest indicator values (legend)
function applyIndicators(full = true) { equalizeScales();
  const d = S.candles; if (!d.length) return;
  const on = k => S.ind.has(k);
  const put = (s, arr) => { if (full) s.setData(arr); else if (arr.length) s.update(arr[arr.length - 1]); };
  const clear = ss => { if (full) ss.forEach(s => s.setData([])); };
  const nc = {};
  const tail = full ? d : d.slice(-260);
  if (full) PAD.forEach(s => s.setData(d.map(c => ({ time: c.time })))); else PAD.forEach(s => s.update({ time: d[d.length - 1].time }));
  if (on('vol')) { if (full) vol.setData(d.map(volPt)); else vol.update(volPt(d[d.length - 1])); } else if (full) vol.setData([]);
  for (const k of ['sma20','sma50','sma200','ema20','ema50','ema200']) { if (on(k)) { const a = IND[k].kind === 'sma' ? sma(tail, IND[k].n) : ema(d, IND[k].n); nc[k] = full ? a : a.slice(-2); put(SER[k][0], a); } else clear(SER[k]); }
  if (on('vwap')) { const a = vwap(d); nc.vwap = full ? a : a.slice(-2); put(SER.vwap[0], a); } else clear(SER.vwap);
  if (on('bb')) { const b = bb(tail); nc.bbU = b.U; nc.bbM = b.M; nc.bbL = b.L; put(SER.bb[0], b.U); put(SER.bb[1], b.M); put(SER.bb[2], b.L); } else clear(SER.bb);
  if (on('rsi')) { const a = rsi(d); nc.rsi = full ? a : a.slice(-2); put(rsiS, a); } else if (full) rsiS.setData([]);
  if (on('macd')) { const m = macd(d); nc.macdL = m.L; nc.macdS = m.S; nc.macdH = m.H; put(macdL, m.L); put(macdSg, m.S); put(macdH, m.H); } else if (full) { macdL.setData([]); macdSg.setData([]); macdH.setData([]); }
  if (full) { calc = {}; for (const k in nc) calc[k] = new Map(nc[k].map(x => [x.time, x.value])); }
  else for (const k in nc) { const m = calc[k] || (calc[k] = new Map()); const a = nc[k]; for (let i = Math.max(0, a.length - 2); i < a.length; i++) m.set(a[i].time, a[i].value); }
}
let syncing = false;
// sub-panes must share the main chart's price-scale width, otherwise the same logical range lands on different x pixels
let eqT = null;
function equalizeScales() { clearTimeout(eqT); eqT = setTimeout(() => { try { const w = Math.max(72, ...charts.map(c => c.priceScale('right').width())); charts.forEach(c => { if (c.options().rightPriceScale.minimumWidth !== w) c.applyOptions({ rightPriceScale: { minimumWidth: w } }); }); } catch (_e) { } }, 60); }
function setAllRanges(r) { equalizeScales(); syncing = true; charts.forEach(c => c.timeScale().setVisibleLogicalRange(r)); syncing = false; }
function layoutPanes() {
  $('rsiPane').classList.toggle('on', S.ind.has('rsi'));
  $('macdPane').classList.toggle('on', S.ind.has('macd'));
  S.lock = Date.now() + 600;
  const r0 = ts().getVisibleLogicalRange();
  setTimeout(() => { if (r0) setAllRanges(r0); }, 120);
}
function toggleInd(k, on) {
  if (on === undefined) on = !S.ind.has(k);
  on ? S.ind.add(k) : S.ind.delete(k);
  lsSet(LS.ind, [...S.ind]); emit('view');
  layoutPanes(); applyIndicators(true); renderLegend(); renderIndList();
}
// keep panes' time scales in sync
charts.forEach(c => c.timeScale().subscribeVisibleLogicalRangeChange(r => {
  if (!r || syncing || (c !== main && Date.now() < S.lock)) return;
  syncing = true; charts.forEach(o => { if (o !== c) o.timeScale().setVisibleLogicalRange(r); }); syncing = false;
  if (c === main && S.ready && r.from < 15) loadMore();
}));

// ---------- data (Binance public API) ----------
async function rest(path) {
  let last;
  for (const h of REST) {
    try {
      const r = await fetch(h + path);
      if (r.ok) return await r.json();
      last = new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 160));
      if (r.status === 400) throw last;
    } catch (e) { last = e; if (/HTTP 400/.test(e.message)) throw e; }
  }
  throw last || new Error('network error');
}
const row = k => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] });
function reindex() { S.idx = new Map(S.candles.map((c, i) => [c.time, i])); }
function setStatus(c, t) { $('dot').className = c; $('stxt').textContent = t; const lb = $('liveBanner'); if (lb) lb.style.display = (c === 'err' && /^Live updates/.test(t)) ? 'block' : 'none'; }
function showErr(t, m) { $('errTitle').textContent = t; $('errMsg').textContent = m; $('errWidget').href = 'widget.html?symbol=' + encodeURIComponent(S.sym); $('err').style.display = 'flex'; setStatus('err', 'no data'); }

async function load() {
  const gen = ++S.gen;
  $('err').style.display = 'none'; $('loading').style.display = 'flex';
  closeWs(); S.ready = false; S.noMore = false; S.draft = null; hoverT = null;
  setStatus('', 'loading…');
  try {
    const data = await rest(`/api/v3/klines?symbol=${S.sym}&interval=${tfApi()}&limit=1000`);
    if (gen !== S.gen) return;
    if (!Array.isArray(data) || !data.length) throw new Error('No candles returned for ' + S.sym);
    S.candles = data.map(row); reindex();
    series.setData(mainData()); applyIndicators(true);
    const n = S.candles.length;
    let r = { from: n - 150, to: n + 8 };
    if (S.pendingRange) {
      const last = S.candles[n - 1].time;
      const from = S.pendingRange === 'ytd' ? Date.UTC(new Date().getUTCFullYear(), 0, 1) / 1000 : S.pendingRange === 'all' ? 0 : last - S.pendingRange;
      r = { from: Math.max(-2, timeToLogical(from)), to: n + 3 };
      S.pendingRange = null;
    }
    setAllRanges(r);
    $('loading').style.display = 'none';
    setTimeout(() => { if (gen === S.gen) S.ready = true; }, 800);
    updateHeader(); renderLegend(); connectWs(); refresh24h();
  } catch (e) {
    if (gen !== S.gen) return;
    $('loading').style.display = 'none';
    S.candles = []; reindex(); series.setData([]); vol.setData([]);
    showErr('Could not load live data for ' + S.sym, String(e.message || e) + '. This chart uses Binance spot data only; for stocks, forex or indices open the TradingView widget view. No placeholder data is shown.');
  }
}
async function loadMore() {
  if (S.loadingMore || S.noMore || !S.candles.length) return;
  S.loadingMore = true; const gen = S.gen;
  try {
    const data = await rest(`/api/v3/klines?symbol=${S.sym}&interval=${tfApi()}&limit=1000&endTime=${S.candles[0].time * 1000 - 1}`);
    if (gen !== S.gen) return;
    if (!data.length) { S.noMore = true; return; }
    const older = data.map(row), r = ts().getVisibleLogicalRange();
    S.candles = older.concat(S.candles); reindex();
    series.setData(mainData()); applyIndicators(true);
    setAllRanges({ from: r.from + older.length, to: r.to + older.length });
  } catch (_e) { /* keep the data we have */ } finally { S.loadingMore = false; }
}
function closeWs() { clearTimeout(S.wsDog); if (S.ws) { S.ws.onclose = S.ws.onerror = S.ws.onmessage = null; try { S.ws.close(); } catch (_e) {} S.ws = null; } clearTimeout(S.wsTimer); }
function connectWs() {
  const gen = S.gen, ws = new WebSocket(WSS[S.wsTry % WSS.length] + S.sym.toLowerCase() + '@kline_' + tfApi());
  S.ws = ws; setStatus('', 'connecting…');
  // watchdog: a socket that goes silent (mobile background, dropped network) is recycled so it never sits "live" while stale
  const dog = () => { clearTimeout(S.wsDog); S.wsDog = setTimeout(() => { if (gen === S.gen && S.ws === ws) { try { ws.close(); } catch (_e) {} } }, 45000); };
  dog();
  ws.onopen = () => { S.wsTry = 0; setStatus('live', 'Live · Binance'); dog(); };
  ws.onmessage = ev => {
    if (gen !== S.gen) return; dog();
    const k = JSON.parse(ev.data).k; if (!k) return;
    const c = { time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v };
    const d = S.candles, last = d[d.length - 1];
    if (last && c.time === last.time) d[d.length - 1] = c; else if (!last || c.time > last.time) { d.push(c); S.idx.set(c.time, d.length - 1); } else return;
    series.update(mainLast()); applyIndicators(false); updateHeader(); if (hoverT == null) renderLegend();
  };
  ws.onclose = () => { if (gen !== S.gen) return; setStatus('err', 'Live updates disconnected · retrying…'); S.wsTry++; S.wsTimer = setTimeout(() => { if (gen === S.gen) resync().then(connectWs); }, Math.min(1000 * S.wsTry, 8000)); };
  ws.onerror = () => { try { ws.close(); } catch (_e) {} };
}
async function resync() {
  try {
    const rows = (await rest(`/api/v3/klines?symbol=${S.sym}&interval=${tfApi()}&limit=300`)).map(row);
    const d = S.candles; let lastT = d.length ? d[d.length - 1].time : 0;
    for (const c of rows) { if (c.time === lastT) d[d.length - 1] = c; else if (c.time > lastT) { d.push(c); lastT = c.time; } }
    reindex(); series.setData(mainData()); applyIndicators(true);
  } catch (_e) {}
}
let t24 = null;
async function refresh24h() { try { const s = S.sym, j = await rest('/api/v3/ticker/24hr?symbol=' + s); if (s === S.sym) { t24 = j; updateHeader(); } } catch (_e) {} }
setInterval(refresh24h, 30000);
function updateHeader() {
  const l = S.candles[S.candles.length - 1]; if (!l) return;
  const pc = t24 ? +t24.priceChangePercent : null;
  document.title = fp(l.close) + ' ' + S.sym + (pc != null ? ' ' + (pc >= 0 ? '▲ +' : '▼ ') + pc.toFixed(2) + '%' : '') + ' · Trading View Clone';
}

// ---------- legend ----------
let hoverT = null;
function renderLegend() {
  const d = S.candles; if (!d.length) { $('legend').innerHTML = ''; return; }
  const i = hoverT != null && S.idx.has(hoverT) ? S.idx.get(hoverT) : d.length - 1;
  const c = d[i], prev = i > 0 ? d[i - 1].close : c.open, ch = c.close - prev, pc = ch / prev * 100, cls = c.close >= c.open ? 'up' : 'down';
  let h = `<div class="r"><span class="t">${S.sym} · ${S.tf} · Binance</span><span class="l">O</span><span class="${cls}">${fp(c.open)}</span><span class="l">H</span><span class="${cls}">${fp(c.high)}</span><span class="l">L</span><span class="${cls}">${fp(c.low)}</span><span class="l">C</span><span class="${cls}">${fp(c.close)}</span><span class="${cls}">${ch >= 0 ? '+' : ''}${fp(ch)} (${pc >= 0 ? '+' : ''}${pc.toFixed(2)}%)</span></div>`;
  const rowH = (k, lab, vals) => `<div class="r"><span>${lab}</span>${vals}<button class="x" data-rm="${k}" title="Remove indicator">×</button></div>`;
  const g = (k, t) => calc[k] && calc[k].get(t);
  if (S.ind.has('vol')) h += rowH('vol', 'Vol', `<span class="${cls}">${fvol(c.volume)}</span>`);
  for (const k of ['sma20','sma50','sma200','ema20','ema50','ema200','vwap']) if (S.ind.has(k)) h += rowH(k, IND[k].name, `<span style="color:${IND[k].color}">${fp(g(k, c.time))}</span>`);
  if (S.ind.has('bb')) h += rowH('bb', 'BB 20 2', `<span style="color:#ff6d00">${fp(g('bbM', c.time))}</span><span style="color:#2962ff">${fp(g('bbU', c.time))}</span><span style="color:#2962ff">${fp(g('bbL', c.time))}</span>`);
  $('legend').innerHTML = h;
  const f2 = v => v != null ? v.toFixed(2) : '—';
  if (S.ind.has('rsi')) $('rsiLegend').innerHTML = `<div class="r"><span>RSI 14</span><span style="color:#7e57c2">${f2(g('rsi', c.time))}</span><button class="x" data-rm="rsi" title="Remove indicator">×</button></div>`;
  if (S.ind.has('macd')) { const x = g('macdH', c.time); $('macdLegend').innerHTML = `<div class="r"><span>MACD 12 26 9</span><span style="color:#2962ff">${f2(g('macdL', c.time))}</span><span style="color:#ff6d00">${f2(g('macdS', c.time))}</span><span class="${x >= 0 ? 'up' : 'down'}">${f2(x)}</span><button class="x" data-rm="macd" title="Remove indicator">×</button></div>`; }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) toggleInd(b.dataset.rm, false); });
function onCross(p) { const t = p && p.time != null && p.point ? p.time : null; if (t !== hoverT) { hoverT = t; renderLegend(); } }
main.subscribeCrosshairMove(onCross);
function mirror(src, targets) { src.subscribeCrosshairMove(p => { for (const [ch, s] of targets) { try { if (p.time != null && p.point) ch.setCrosshairPosition(NaN, p.time, s()); else ch.clearCrosshairPosition(); } catch (_e) {} } if (src !== main) onCross(p); }); }
mirror(main, [[rsiC, () => rsiS], [macdC, () => macdL]]);
mirror(rsiC, [[main, () => series], [macdC, () => macdL]]);
mirror(macdC, [[main, () => series], [rsiC, () => rsiS]]);

// ======================================================================
//                              DRAWINGS
// ======================================================================
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="2" fill="#131722" stroke="currentColor"/>`;
const TOOLS = [
  ['cursor', 'Cursor (Esc)', '<path d="M6 3l12 9-5.5 1 3 6-2.5 1-3-6L6 18z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>'],
  '|',
  ['trend', 'Trend line (Alt+T)', '<path d="M4 20 20 4" stroke="currentColor" stroke-width="1.5"/>' + dot(5, 19) + dot(19, 5)],
  ['ray', 'Ray', '<path d="M5 19 22 2" stroke="currentColor" stroke-width="1.5"/>' + dot(6, 18) + dot(12, 12)],
  ['extended', 'Extended line', '<path d="M2 22 22 2" stroke="currentColor" stroke-width="1.5"/>' + dot(8, 16) + dot(16, 8)],
  ['hline', 'Horizontal line (Alt+H)', '<path d="M2 12h20" stroke="currentColor" stroke-width="1.5"/>' + dot(12, 12)],
  ['hray', 'Horizontal ray (Alt+J)', '<path d="M7 12h15" stroke="currentColor" stroke-width="1.5"/>' + dot(6, 12)],
  ['vline', 'Vertical line (Alt+V)', '<path d="M12 2v20" stroke="currentColor" stroke-width="1.5"/>' + dot(12, 12)],
  ['channel', 'Parallel channel', '<path d="M3 15 15 4M9 21 21 10" stroke="currentColor" stroke-width="1.5"/>' + dot(4, 14) + dot(14, 5) + dot(15, 15)],
  '|',
  ['fib', 'Fib retracement (Alt+F)', '<path d="M3 5h18M3 9.5h18M3 14h18M3 19h18" stroke="currentColor" stroke-width="1.3"/><path d="M5 19 19 5" stroke="currentColor" stroke-width="1" stroke-dasharray="2 2"/>'],
  ['rect', 'Rectangle', '<rect x="4" y="6" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.5"/>' + dot(4, 6) + dot(20, 18)],
  ['arrow', 'Arrow', '<path d="M4 20 19 5M11 5h8v8" fill="none" stroke="currentColor" stroke-width="1.5"/>'],
  ['text', 'Text', '<path d="M5 5h14M12 5v15M9 20h6" stroke="currentColor" stroke-width="1.6" fill="none"/>'],
  ['measure', 'Price range / measure', '<path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 3h18M3 21h18" stroke="currentColor" stroke-width="1"/>'],
  '|',
  ['magnet', 'Magnet mode – snap to OHLC', '<path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 8h4M14 8h4" stroke="currentColor" stroke-width="1.5"/>', 'toggle'],
  ['stay', 'Stay in drawing mode', '<path d="M5 19 17 7l2 2L7 21H5z" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M14 4l6 6" stroke="currentColor" stroke-width="1.5"/>', 'toggle'],
  ['lock', 'Lock all drawings', '<rect x="5" y="11" width="14" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="1.5"/>', 'toggle'],
  ['hide', 'Hide all drawings', '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/>', 'toggle'],
  ['clear', 'Remove all drawings', '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" fill="none" stroke="currentColor" stroke-width="1.5"/>', 'action']
];
const NEED = { trend: 2, ray: 2, extended: 2, hline: 1, hray: 1, vline: 1, channel: 3, fib: 2, rect: 2, arrow: 2, text: 1, measure: 2 };
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIBC = ['#787b86', '#f23645', '#ff9800', '#4caf50', '#089981', '#00bcd4', '#787b86'];

$('tools').innerHTML = TOOLS.map(t => t === '|' ? '<div class="tsep"></div>' : `<button class="tool" data-tool="${t[0]}" data-kind="${t[3] || 'tool'}" data-tip="${t[1]}" aria-label="${t[1]}"><svg viewBox="0 0 24 24">${t[2]}</svg></button>`).join('');
function syncTools() {
  document.querySelectorAll('.tool').forEach(b => {
    const k = b.dataset.tool;
    b.classList.toggle('on', b.dataset.kind === 'tool' ? S.tool === k : k === 'magnet' ? S.magnet : k === 'lock' ? S.locked : k === 'hide' ? S.hidden : k === 'stay' ? S.stay : false);
  });
  const w = $('mainWrap'); w.style.cursor = S.tool === 'cursor' ? '' : 'crosshair';
  w.style.touchAction = S.tool === 'cursor' ? '' : 'none';
  const h = $('hint');
  if (S.tool !== 'cursor') { const n = NEED[S.tool]; h.textContent = (n === 1 ? 'Click on the chart to place it' : n === 3 ? 'Click 3 points: start, end, channel width' : 'Click the start point, then the end point (or drag)') + ' · Esc to cancel'; h.style.display = 'block'; }
  else h.style.display = 'none';
}
function setTool(t) { S.tool = t; S.draft = null; if (t !== 'cursor') select(null); syncTools(); }
$('tools').addEventListener('click', e => {
  const b = e.target.closest('.tool'); if (!b) return;
  const k = b.dataset.tool;
  if (b.dataset.kind === 'tool') setTool(S.tool === k && k !== 'cursor' ? 'cursor' : k);
  else if (k === 'magnet') { S.magnet = !S.magnet; lsSet(LS.magnet, S.magnet); }
  else if (k === 'stay') S.stay = !S.stay;
  else if (k === 'lock') { S.locked = !S.locked; }
  else if (k === 'hide') { S.hidden = !S.hidden; if (S.hidden) select(null); }
  else if (k === 'clear') { if (S.drawings.length) { mutate(() => { S.drawings = []; }); select(null); syncTools(); flash('All drawings removed · Ctrl+Z to undo'); return; } }
  syncTools();
  if (k === 'lock') flash(S.locked ? 'Drawings locked' : 'Drawings unlocked');
});
const tip = $('tip');
document.addEventListener('mouseover', e => { const b = e.target.closest && e.target.closest('[data-tip]'); if (!b) { tip.style.display = 'none'; return; } const r = b.getBoundingClientRect(); tip.textContent = b.dataset.tip; tip.style.display = 'block'; tip.style.left = (r.right + 8) + 'px'; tip.style.top = (r.top + r.height / 2 - tip.offsetHeight / 2) + 'px'; });

// ---------- coordinates: drawings are anchored to (unix time, price) ----------
function timeToLogical(t) {
  const d = S.candles, n = d.length, iv = tfSec(); if (!n) return null;
  if (t <= d[0].time) return (t - d[0].time) / iv;
  if (t >= d[n - 1].time) return n - 1 + (t - d[n - 1].time) / iv;
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (d[m].time <= t) lo = m; else hi = m; }
  return lo + (t - d[lo].time) / (d[hi].time - d[lo].time);
}
function logicalToTime(l) {
  const d = S.candles, n = d.length, iv = tfSec();
  if (l <= 0) return d[0].time + l * iv;
  if (l >= n - 1) return d[n - 1].time + (l - (n - 1)) * iv;
  const i = Math.floor(l); return d[i].time + (l - i) * (d[i + 1].time - d[i].time);
}
function spacing() { const a = ts().logicalToCoordinate(0), b = ts().logicalToCoordinate(1); return a == null || b == null ? 6 : b - a; }
function lToX(l) { const i = Math.floor(l), x = ts().logicalToCoordinate(i); return x == null ? null : x + (l - i) * spacing(); }
function xToL(x) { const l0 = ts().coordinateToLogical(x); if (l0 == null) return null; const i = Math.round(l0), xi = ts().logicalToCoordinate(i); return xi == null ? l0 : i + (x - xi) / spacing(); }
function toXY(pt) { if (!S.candles.length || !series) return null; const x = lToX(timeToLogical(pt.t)), y = series.priceToCoordinate(pt.p); return x == null || y == null ? null : { x, y }; }
function fromXY(x, y, snap) {
  if (!S.candles.length) return null;
  let l = xToL(x), p = series.coordinateToPrice(y); if (l == null || p == null) return null;
  if (snap && S.magnet) {
    const i = Math.round(l);
    if (i >= 0 && i < S.candles.length) { const c = S.candles[i]; l = i; let best = p, bd = Infinity; for (const v of [c.open, c.high, c.low, c.close]) { const yy = series.priceToCoordinate(v); const dd = yy == null ? Infinity : Math.abs(yy - y); if (dd < bd) { bd = dd; best = v; } } p = best; }
  }
  return { t: Math.round(logicalToTime(l)), p: +p.toPrecision(10) };
}
const paneW = () => ts().width();
const paneH = () => $('mainWrap').clientHeight - ts().height();

// ---------- storage + undo history ----------
const dkey = sym => LS.draw + sym;
const validPt = p => p && isFinite(p.t) && isFinite(p.p);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function sanitize(arr) { return Array.isArray(arr) ? arr.filter(d => d && NEED[d.type] && Array.isArray(d.pts) && d.pts.length === NEED[d.type] && d.pts.every(validPt)).map(d => { const o = { id: String(d.id || uid()), type: d.type, pts: d.pts.map(p => ({ t: +p.t, p: +p.p })), color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : BLUE, width: Math.min(4, Math.max(1, +d.width || 2)), dash: d.dash ? 1 : 0 }; if (typeof d.text === 'string') o.text = d.text.slice(0, 200); o.source = d.source === 'ai' ? 'ai' : 'user'; if (typeof d.group === 'string' && d.group) o.group = d.group.slice(0, 40); if (d.box) o.box = 1; if (d.dy) o.dy = Math.max(-80, Math.min(80, Math.round(+d.dy) || 0)); return o; }) : []; }
function loadDrawings() { S.drawings = sanitize(lsGet(dkey(S.sym), [])); S.undo = []; S.redo = []; S.sel = null; S.draft = null; S.drag = null; updateSelbar(); }
function save() { lsSet(dkey(S.sym), S.drawings); markFindings(); emit('drawings'); }
const snap = () => JSON.stringify(S.drawings);
function mutate(fn) { const before = snap(); fn(); if (snap() !== before) { S.undo.push(before); if (S.undo.length > 200) S.undo.shift(); S.redo = []; save(); } updateSelbar(); }
function undo() { if (!S.undo.length) return; S.redo.push(snap()); S.drawings = JSON.parse(S.undo.pop()); if (!getSel()) S.sel = null; save(); updateSelbar(); }
function redo() { if (!S.redo.length) return; S.undo.push(snap()); S.drawings = JSON.parse(S.redo.pop()); if (!getSel()) S.sel = null; save(); updateSelbar(); }
const getSel = () => S.drawings.find(d => d.id === S.sel);
function select(id) { S.sel = id; updateSelbar(); }
function deleteSel() { const id = S.sel; if (!id) return; mutate(() => { S.drawings = S.drawings.filter(d => d.id !== id); }); S.sel = null; updateSelbar(); }
$('undoBtn').onclick = undo; $('redoBtn').onclick = redo;

// ---------- floating toolbar for the selected drawing ----------
function updateSelbar() {
  const d = getSel(), bar = $('selbar');
  if (!d) { bar.classList.remove('on'); bar.innerHTML = ''; return; }
  bar.innerHTML = COLORS.map(c => `<button class="sw${d.color.toLowerCase() === c ? ' on' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('') +
    `<input type="color" data-colorpick value="${d.color}" title="Custom color">` +
    [1, 2, 3, 4].map(w => `<button class="w${d.width === w ? ' on' : ''}" data-width="${w}" title="Line width ${w}px"><span style="display:block;width:16px;height:${w}px;background:currentColor"></span></button>`).join('') +
    `<button class="w${d.dash ? ' on' : ''}" data-dash title="Dashed line">┄</button>` +
    (d.type === 'text' ? `<button class="w" data-edit title="Edit text">Aa</button>` : '') +
    `<button class="w" data-del title="Delete (Del)"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></button>`;
  bar.classList.add('on');
}
function setStyle(patch) { const d = getSel(); if (!d) return; mutate(() => Object.assign(d, patch)); S.style = { color: d.color, width: d.type === 'fib' || d.type === 'measure' ? S.style.width : d.width, dash: d.dash }; lsSet(LS.style, S.style); }
$('selbar').addEventListener('click', e => {
  const t = e.target.closest('button'); if (!t) return;
  if (t.dataset.color) setStyle({ color: t.dataset.color });
  else if (t.dataset.width) setStyle({ width: +t.dataset.width });
  else if (t.hasAttribute('data-dash')) setStyle({ dash: getSel().dash ? 0 : 1 });
  else if (t.hasAttribute('data-edit')) editText(getSel());
  else if (t.hasAttribute('data-del')) deleteSel();
});
$('selbar').addEventListener('change', e => { if (e.target.matches('[data-colorpick]')) setStyle({ color: e.target.value }); });
function editText(d) { if (!d) return; const v = prompt('Text', d.text || ''); if (v != null && v.trim()) mutate(() => { d.text = v.trim().slice(0, 200); }); }

// ---------- geometry ----------
function extendPts(a, b, back, fwd) { const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, k = 4 * (paneW() + paneH()) / len; return [back ? { x: a.x - dx * k, y: a.y - dy * k } : a, fwd ? { x: b.x + dx * k, y: b.y + dy * k } : b]; }
function distSeg(p, a, b) { const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy; let t = l2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)); }
function channelPts(d) {
  const [A, B, C] = d.pts; if (!C) return null; const a = toXY(A), b = toXY(B); if (!a || !b) return null;
  const la = timeToLogical(A.t), lb = timeToLogical(B.t), lc = timeToLogical(C.t);
  const pOn = lb === la ? A.p : A.p + (B.p - A.p) * (lc - la) / (lb - la);
  const off = C.p - pOn, a2 = toXY({ t: A.t, p: A.p + off }), b2 = toXY({ t: B.t, p: B.p + off });
  return a2 && b2 ? [a, b, a2, b2] : null;
}
function rgba(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
const textFont = d => d.box ? `${d.width > 1 ? 600 : 500} ${10 + d.width}px -apple-system,BlinkMacSystemFont,Roboto,sans-serif` : `${12 + d.width * 2}px -apple-system,BlinkMacSystemFont,Roboto,sans-serif`;
const barsBetween = (t1, t2) => Math.round(timeToLogical(t2) - timeToLogical(t1));
function durLabel(sec) { sec = Math.abs(sec); const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`; }

// ---------- hit testing ----------
function hitTest(p, touch) {
  const tol = touch ? 14 : 6, htol = touch ? 20 : 8;
  const sel = getSel();
  if (sel) { const hs = sel.pts.map(toXY); for (let i = 0; i < hs.length; i++) if (hs[i] && Math.hypot(hs[i].x - p.x, hs[i].y - p.y) <= htol) return { d: sel, handle: i }; }
  for (let k = S.drawings.length - 1; k >= 0; k--) { const d = S.drawings[k]; if (hitBody(d, p, tol)) return { d, handle: -1 }; }
  return null;
}
function hitBody(d, p, tol) {
  const P = d.pts.map(toXY); if (P.some(x => !x)) return false;
  const [a, b] = P;
  switch (d.type) {
    case 'trend': case 'arrow': return distSeg(p, a, b) <= tol;
    case 'ray': { const [, e] = extendPts(a, b, false, true); return distSeg(p, a, e) <= tol; }
    case 'extended': { const [s, e] = extendPts(a, b, true, true); return distSeg(p, s, e) <= tol; }
    case 'hline': return Math.abs(p.y - a.y) <= tol;
    case 'hray': return p.x >= a.x - tol && Math.abs(p.y - a.y) <= tol;
    case 'vline': return Math.abs(p.x - a.x) <= tol;
    case 'rect': case 'measure': { const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y); return p.x >= x1 - tol && p.x <= x2 + tol && p.y >= y1 - tol && p.y <= y2 + tol; }
    case 'fib': { const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x); if (p.x < x1 - tol || p.x > x2 + tol) return false; if (distSeg(p, a, b) <= tol) return true; return FIB.some(l => { const y = series.priceToCoordinate(d.pts[1].p + (d.pts[0].p - d.pts[1].p) * l); return y != null && Math.abs(p.y - y) <= tol; }); }
    case 'channel': { const c = channelPts(d); if (!c) return false; if (distSeg(p, c[0], c[1]) <= tol || distSeg(p, c[2], c[3]) <= tol) return true; if (c[1].x === c[0].x) return false; const x1 = Math.min(c[0].x, c[1].x), x2 = Math.max(c[0].x, c[1].x); if (p.x < x1 || p.x > x2) return false; const t = (p.x - c[0].x) / (c[1].x - c[0].x), y1 = c[0].y + t * (c[1].y - c[0].y), y2 = c[2].y + t * (c[3].y - c[2].y); return p.y >= Math.min(y1, y2) && p.y <= Math.max(y1, y2); }
    case 'text': { ctx.font = textFont(d); const w = ctx.measureText(d.text || '').width, h = d.box ? 12 + d.width : 12 + d.width * 2, y = a.y + (d.dy || 0); return p.x >= a.x - 4 && p.x <= a.x + w + 4 && p.y >= y - h - 4 && p.y <= y + 6; }
  }
  return false;
}

// ---------- rendering on an overlay canvas (redrawn every animation frame) ----------
const cv = $('overlay'), ctx = cv.getContext('2d');
function frame() { try { render(); } catch (e) { console.error(e); } requestAnimationFrame(frame); }
function render() {
  const wrapEl = $('mainWrap'), W = wrapEl.clientWidth, Ht = wrapEl.clientHeight, dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(Ht * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(Ht * dpr); cv.style.width = W + 'px'; cv.style.height = Ht + 'px'; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, Ht);
  if (!S.candles.length || !series) return;
  const pw = paneW(), ph = paneH();
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, pw, ph); ctx.clip();
  if (!S.hidden) for (const d of S.drawings) {
    if (!S.hl) { drawOne(d, d.id === S.sel); continue; }
    const on = d.group === S.hl; ctx.save();
    if (on) { ctx.shadowColor = d.color; ctx.shadowBlur = 10; } else if (d.source === 'ai') ctx.globalAlpha = 0.18;
    drawOne(on && d.type !== 'text' ? Object.assign({}, d, { width: Math.min(4, d.width + 1) }) : d, d.id === S.sel); ctx.restore();
  }
  if (S.draft) drawOne(Object.assign({ color: S.style.color, width: S.style.width, dash: S.style.dash }, S.draft), true);
  ctx.restore();
  if (!S.hidden) for (const h of S.drawings) if ((h.type === 'hline' || h.type === 'hray') && h.id !== S.sel) { const y = series.priceToCoordinate(h.pts[0].p); if (y != null && y >= 0 && y <= ph) label(fp(h.pts[0].p), pw + 1, y, h.color); }
  const d = S.draft || (!S.hidden && getSel());
  if (d) axisLabels(d, pw, ph);
}
function seg(a, b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
function label(txt, x, y, bg, align) { ctx.font = '11px -apple-system,Roboto,sans-serif'; const w = ctx.measureText(txt).width + 8; const lx = align === 'center' ? x - w / 2 : x; ctx.fillStyle = bg; ctx.fillRect(lx, y - 9, w, 18); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(txt, lx + 4, y); }
function handle(p, color) { ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fillStyle = '#131722'; ctx.fill(); ctx.lineWidth = 1.5; ctx.setLineDash([]); ctx.strokeStyle = color; ctx.stroke(); }
function drawOne(d, selected) {
  const P = d.pts.map(toXY); if (P.some(x => !x)) return;
  let [a, b] = P; const pw = paneW(), ph = paneH();
  ctx.strokeStyle = d.color; ctx.lineWidth = d.width; ctx.setLineDash(d.dash ? [6, 4] : []); ctx.lineCap = 'round';
  switch (d.type) {
    case 'trend': seg(a, b); break;
    case 'ray': { const [, e] = extendPts(a, b, false, true); seg(a, e); break; }
    case 'extended': { const [s, e] = extendPts(a, b, true, true); seg(s, e); break; }
    case 'hline': seg({ x: 0, y: a.y }, { x: pw, y: a.y }); break;
    case 'hray': seg(a, { x: pw, y: a.y }); break;
    case 'vline': seg({ x: a.x, y: 0 }, { x: a.x, y: ph }); break;
    case 'arrow': { seg(a, b); const ang = Math.atan2(b.y - a.y, b.x - a.x), L = 10 + d.width * 2; ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - L * Math.cos(ang - 0.45), b.y - L * Math.sin(ang - 0.45)); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - L * Math.cos(ang + 0.45), b.y - L * Math.sin(ang + 0.45)); ctx.stroke(); break; }
    case 'rect': { const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y); ctx.fillStyle = rgba(d.color, 0.15); ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h); break; }
    case 'channel': { const c = channelPts(d); if (!c) { seg(a, b); break; } ctx.fillStyle = rgba(d.color, 0.12); ctx.beginPath(); ctx.moveTo(c[0].x, c[0].y); ctx.lineTo(c[1].x, c[1].y); ctx.lineTo(c[3].x, c[3].y); ctx.lineTo(c[2].x, c[2].y); ctx.closePath(); ctx.fill(); seg(c[0], c[1]); seg(c[2], c[3]); ctx.setLineDash([4, 4]); ctx.lineWidth = 1; seg({ x: (c[0].x + c[2].x) / 2, y: (c[0].y + c[2].y) / 2 }, { x: (c[1].x + c[3].x) / 2, y: (c[1].y + c[3].y) / 2 }); break; }
    case 'fib': {
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), p0 = d.pts[1].p, p1 = d.pts[0].p;
      const ys = FIB.map(l => series.priceToCoordinate(p0 + (p1 - p0) * l));
      for (let i = 0; i < FIB.length - 1; i++) if (ys[i] != null && ys[i + 1] != null) { ctx.fillStyle = rgba(FIBC[i + 1], 0.08); ctx.fillRect(x1, Math.min(ys[i], ys[i + 1]), x2 - x1, Math.abs(ys[i + 1] - ys[i])); }
      ctx.setLineDash([]); ctx.font = '11px -apple-system,Roboto,sans-serif'; ctx.textBaseline = 'bottom';
      FIB.forEach((l, i) => { if (ys[i] == null) return; ctx.strokeStyle = FIBC[i]; ctx.lineWidth = 1; seg({ x: x1, y: ys[i] }, { x: x2, y: ys[i] }); ctx.fillStyle = FIBC[i]; ctx.fillText(`${l} (${fp(p0 + (p1 - p0) * l)})`, x1 + 3, ys[i] - 2); });
      ctx.strokeStyle = d.color; ctx.lineWidth = 1; ctx.setLineDash([4, 4]); seg(a, b);
      break;
    }
    case 'measure': {
      const upm = d.pts[1].p >= d.pts[0].p, col = upm ? '#2962ff' : '#f23645';
      const x1 = Math.min(a.x, b.x), y1 = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y), mx = x1 + w / 2;
      ctx.fillStyle = rgba(col, 0.18); ctx.fillRect(x1, y1, w, h);
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash([]);
      seg({ x: mx, y: a.y }, { x: mx, y: b.y }); seg({ x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 });
      const dir = b.y < a.y ? 1 : -1; ctx.beginPath(); ctx.moveTo(mx - 6, b.y + dir * 6); ctx.lineTo(mx, b.y); ctx.lineTo(mx + 6, b.y + dir * 6); ctx.stroke();
      const dp = d.pts[1].p - d.pts[0].p, pct = dp / d.pts[0].p * 100, bars = barsBetween(d.pts[0].t, d.pts[1].t);
      const txt = `${dp >= 0 ? '+' : ''}${fp(dp)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${bars} bars, ${durLabel(d.pts[1].t - d.pts[0].t)}`;
      const ly = Math.max(a.y, b.y) + 14; ctx.font = '12px -apple-system,Roboto,sans-serif'; const tw = ctx.measureText(txt).width + 12;
      ctx.fillStyle = col; ctx.fillRect(mx - tw / 2, ly - 10, tw, 20); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.fillText(txt, mx - tw / 2 + 6, ly);
      break;
    }
    case 'text': { if (d.dy) a = { x: a.x, y: a.y + d.dy }; ctx.font = textFont(d); if (d.box) { const w = ctx.measureText(d.text || '').width, h = 12 + d.width; ctx.fillStyle = 'rgba(19,23,34,0.82)'; ctx.fillRect(a.x - 3, a.y - h, w + 6, h + 4); ctx.lineWidth = 1; ctx.setLineDash([]); ctx.strokeStyle = rgba(d.color, 0.7); ctx.strokeRect(a.x - 3, a.y - h, w + 6, h + 4); } ctx.fillStyle = d.color; ctx.textBaseline = 'alphabetic'; ctx.fillText(d.text || '', a.x, a.y - (d.box ? 1 : 0)); if (selected) { const w = ctx.measureText(d.text || '').width; ctx.setLineDash([3, 3]); ctx.lineWidth = 1; ctx.strokeRect(a.x - 3, a.y - 14 - d.width * 2, w + 6, 18 + d.width * 2); } break; }
  }
  if (d.source === 'ai' && d.id && !d.group) { ctx.font = '10px -apple-system,Roboto,sans-serif'; ctx.fillStyle = rgba(d.color, 0.85); ctx.textBaseline = 'bottom'; const q = d.type === 'hline' ? { x: 6, y: a.y } : a; ctx.fillText('AI', q.x + 4, q.y - 3); }
  if (selected) { ctx.setLineDash([]); P.forEach(p => handle(p, d.color)); }
}
function axisLabels(d, pw, ph) {
  const col = d.color || BLUE;
  const prices = d.type === 'vline' ? [] : d.pts.map(p => p.p);
  const times = d.type === 'hline' || d.type === 'hray' ? [] : d.pts.map(p => p.t);
  prices.forEach(pr => { const y = series.priceToCoordinate(pr); if (y != null && y >= 0 && y <= ph) label(fp(pr), pw + 1, y, col); });
  times.forEach(t => { const x = lToX(timeToLogical(t)); if (x != null && x >= 0 && x <= pw) label(timeLabel(t), x, ph + 13, col, 'center'); });
}
requestAnimationFrame(frame);

// ---------- pointer interaction (mouse + touch via Pointer Events) ----------
const wrap = $('mainWrap');
let own = false, gesture = null;
const local = e => { const r = wrap.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
const inPane = p => p.x >= 0 && p.y >= 0 && p.x <= paneW() && p.y <= paneH();
const uiTarget = e => e.target.closest && e.target.closest('#selbar,.legend .x,#err');
function chartInput(on) { main.applyOptions({ handleScroll: on, handleScale: on }); }
wrap.addEventListener('pointerdown', e => {
  own = false; gesture = null;
  if (uiTarget(e)) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const p = local(e);
  if (!inPane(p) || !S.candles.length) return;
  const touch = e.pointerType !== 'mouse';
  if (S.tool !== 'cursor') { own = true; placeDown(p); }
  else if (!S.hidden) {
    const h = hitTest(p, touch);
    if (h) {
      own = true; select(h.d.id);
      if (!S.locked) { S.drag = { id: h.d.id, handle: h.handle, sx: p.x, sy: p.y, orig: h.d.pts.map(toXY), before: snap(), moved: false }; chartInput(false); }
    } else if (S.sel) select(null);
  }
  if (own) { e.preventDefault(); gesture = { x: p.x, y: p.y, touch }; try { wrap.setPointerCapture(e.pointerId); } catch (_e) {} }
}, true);
wrap.addEventListener('pointermove', e => {
  const p = local(e);
  if (S.drag) { dragMove(p); return; }
  if (S.draft) { const pt = fromXY(p.x, p.y, true); if (pt) S.draft.pts[S.draft.pts.length - 1] = pt; return; }
  if (S.tool === 'cursor' && e.pointerType === 'mouse' && !e.buttons) { const h = !S.hidden && inPane(p) ? hitTest(p, false) : null; wrap.style.cursor = h ? (h.handle >= 0 ? 'grab' : 'pointer') : ''; }
}, true);
wrap.addEventListener('pointerup', e => {
  if (!gesture) return;
  const p = local(e);
  if (S.drag) {
    if (S.drag.moved && snap() !== S.drag.before) { S.undo.push(S.drag.before); S.redo = []; save(); }
    S.drag = null; chartInput(true);
  } else if (S.draft && S.draft.creating && Math.hypot(p.x - gesture.x, p.y - gesture.y) > 8) {
    placeDown(p); // drag-to-place: the release point is the next anchor
  }
  if (S.draft) S.draft.creating = false;
  gesture = null;
}, true);
wrap.addEventListener('pointercancel', () => { if (S.drag) { S.drawings = JSON.parse(S.drag.before); S.drag = null; chartInput(true); } gesture = null; }, true);
// stop lightweight-charts from panning while a drawing owns the gesture or a drawing tool is active
['mousedown', 'mouseup', 'touchstart', 'touchmove', 'touchend', 'dblclick'].forEach(ev => wrap.addEventListener(ev, e => {
  if (uiTarget(e)) return;
  if (own || S.tool !== 'cursor') { e.stopPropagation(); if (e.cancelable && e.type.startsWith('touch')) e.preventDefault(); }
}, { capture: true, passive: false }));
wrap.addEventListener('dblclick', e => { if (S.tool !== 'cursor') return; const h = hitTest(local(e), false); if (h && h.d.type === 'text') editText(h.d); });

function placeDown(p) {
  const pt = fromXY(p.x, p.y, true); if (!pt) return;
  if (!S.draft) {
    const n = NEED[S.tool];
    if (n === 1) { commit({ type: S.tool, pts: [pt] }); return; }
    S.draft = { type: S.tool, pts: [pt, { ...pt }], need: n, creating: true };
    return;
  }
  S.draft.pts[S.draft.pts.length - 1] = pt;
  if (S.draft.pts.length >= S.draft.need) { const dft = S.draft; S.draft = null; commit({ type: dft.type, pts: dft.pts }); }
  else S.draft.pts.push({ ...pt });
}
function commit(d) {
  const nd = Object.assign({ id: uid(), color: S.style.color, width: S.style.width, dash: S.style.dash, source: 'user' }, d);
  if (nd.type === 'text') { const v = prompt('Text', 'Text'); if (v == null || !v.trim()) { if (!S.stay) setTool('cursor'); return; } nd.text = v.trim().slice(0, 200); }
  if (nd.type === 'fib' || nd.type === 'measure') nd.width = 1;
  mutate(() => S.drawings.push(sanitize([nd])[0]));
  if (!S.stay) { setTool('cursor'); select(nd.id); }
}
function dragMove(p) {
  const g = S.drag, d = S.drawings.find(x => x.id === g.id); if (!d) return;
  const dx = p.x - g.sx, dy = p.y - g.sy;
  if (!g.moved && Math.hypot(dx, dy) < 3) return;
  g.moved = true;
  if (g.handle >= 0) { const pt = fromXY(p.x, p.y, true); if (pt) d.pts[g.handle] = pt; }
  else d.pts = g.orig.map((o, i) => (o && fromXY(o.x + dx, o.y + dy, false)) || d.pts[i]);
}

// ---------- keyboard ----------
document.addEventListener('keydown', e => {
  if (e.target.matches && e.target.matches('input,textarea,select')) return;
  const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
  if (mod && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { if (S.sel) { e.preventDefault(); deleteSel(); } }
  else if (e.key === 'Escape') { closeModals(); if (S.draft || S.tool !== 'cursor') setTool('cursor'); else select(null); }
  else if (e.altKey && !mod) { const m = { KeyT: 'trend', KeyH: 'hline', KeyJ: 'hray', KeyV: 'vline', KeyF: 'fib' }[e.code]; if (m) { e.preventDefault(); setTool(m); } }
  else if (!mod && !e.altKey && /^[a-z0-9]$/i.test(e.key) && !document.querySelector('.modal.on')) { e.preventDefault(); openSymbolSearch(e.key); }
});

// ---------- export / import ----------
function exportJSON() {
  const out = { app: 'tradingview-clone', version: 1, exported: new Date().toISOString(), drawings: {} };
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(LS.draw)) { const arr = sanitize(lsGet(k, [])); if (arr.length) out.drawings[k.slice(LS.draw.length)] = arr; } }
  return JSON.stringify(out, null, 1);
}
function importJSON(txt) {
  const j = JSON.parse(txt); if (!j || typeof j.drawings !== 'object') throw new Error('not a drawings backup file');
  let n = 0;
  for (const sym of Object.keys(j.drawings)) {
    const clean = sym.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!clean) continue;
    const incoming = sanitize(j.drawings[sym]); n += incoming.length;
    if (clean === S.sym) mutate(() => { const ids = new Set(S.drawings.map(d => d.id)); S.drawings = S.drawings.concat(incoming.filter(d => !ids.has(d.id))); });
    else { const cur = sanitize(lsGet(dkey(clean), [])); const ids = new Set(cur.map(d => d.id)); lsSet(dkey(clean), cur.concat(incoming.filter(d => !ids.has(d.id)))); }
  }
  return n;
}
$('exportBtn').onclick = () => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([exportJSON()], { type: 'application/json' }));
  a.download = 'tradingview-clone-drawings-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  flash('Drawings exported');
};
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const n = importJSON(await f.text()); flash(`Imported ${n} drawing${n === 1 ? '' : 's'}`); } catch (err) { flash('Import failed: ' + err.message); }
};

// ---------- snapshot (chart + drawings) ----------
function snapshotDataURL() {
  render();
  const shot = main.takeScreenshot(), c = document.createElement('canvas'); c.width = shot.width; c.height = shot.height;
  const g = c.getContext('2d'); g.drawImage(shot, 0, 0); g.drawImage(cv, 0, 0, cv.width, cv.height, 0, 0, shot.width, shot.width * cv.height / cv.width);
  return c.toDataURL('image/png');
}
function downloadSnapshot() { const a = document.createElement('a'); a.href = snapshotDataURL(); a.download = `${S.sym}_${S.tf}.png`; document.body.appendChild(a); a.click(); a.remove(); }
$('shotBtn').onclick = downloadSnapshot;

// ---------- toast ----------
let flashT; function flash(msg) { const h = $('hint'); h.textContent = msg; h.style.display = 'block'; clearTimeout(flashT); flashT = setTimeout(syncTools, 2200); }

// ---------- symbol search ----------
let allTickers = null, symHl = 0;
async function getTickers() { if (allTickers) return allTickers; const j = await rest('/api/v3/ticker/24hr'); allTickers = j.filter(t => +t.quoteVolume > 0 && !/(UP|DOWN|BULL|BEAR)USDT$/.test(t.symbol)).sort((a, b) => (b.symbol.endsWith('USDT') - a.symbol.endsWith('USDT')) || (+b.quoteVolume - +a.quoteVolume)); return allTickers; }
function openSymbolSearch(initial = '') { $('symModal').classList.add('on'); const q = $('symQ'); q.value = initial; q.focus(); renderSymList(); getTickers().then(renderSymList).catch(() => { $('symList').insertAdjacentHTML('afterbegin', '<div class="sec">Could not reach Binance for the symbol list</div>'); }); }
function renderSymList() {
  const q = $('symQ').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); symHl = 0;
  let html = '';
  if (allTickers) {
    const list = (q ? allTickers.filter(t => t.symbol.startsWith(q)).concat(allTickers.filter(t => !t.symbol.startsWith(q) && t.symbol.includes(q))) : allTickers).slice(0, 60);
    html += list.map(t => { const c = +t.priceChangePercent; return `<div class="sr" data-sym="${t.symbol}"><span><b>${t.symbol}</b><small>Binance · spot crypto</small></span><span class="p">${fp(+t.lastPrice)}</span><span class="c ${c >= 0 ? 'up' : 'down'}">${c >= 0 ? '+' : ''}${c.toFixed(2)}%</span></div>`; }).join('');
  }
  if (q) html += `<div class="sec">Stocks, forex, indices</div><div class="sr" data-widget="${q}"><span><b>${q}</b><small>open in the TradingView widget view</small></span><span></span><span>↗</span></div>`;
  $('symList').innerHTML = html; hlSym();
}
function hlSym() { const rows = [...$('symList').querySelectorAll('.sr')]; rows.forEach((r, i) => r.classList.toggle('hl', i === symHl)); if (rows[symHl]) rows[symHl].scrollIntoView({ block: 'nearest' }); }
$('symQ').addEventListener('input', renderSymList);
$('symQ').addEventListener('keydown', e => {
  const rows = [...$('symList').querySelectorAll('.sr')];
  if (e.key === 'ArrowDown') { symHl = Math.min(rows.length - 1, symHl + 1); hlSym(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { symHl = Math.max(0, symHl - 1); hlSym(); e.preventDefault(); }
  else if (e.key === 'Enter') { if (rows[symHl]) pickRow(rows[symHl]); }
  else if (e.key === 'Escape') closeModals();
});
$('symList').addEventListener('click', e => { const r = e.target.closest('.sr'); if (r) pickRow(r); });
function pickRow(r) { closeModals(); if (r.dataset.widget) location.href = 'widget.html?symbol=' + encodeURIComponent(r.dataset.widget); else setSymbol(r.dataset.sym); }
$('symBtn').onclick = () => openSymbolSearch();
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.classList.remove('on')); }
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m || e.target.hasAttribute('data-close')) closeModals(); }));

// ---------- indicators dialog ----------
function renderIndList() {
  const q = $('indQ').value.trim().toLowerCase();
  $('indList').innerHTML = Object.keys(IND).filter(k => !q || (IND[k].name + ' ' + IND[k].desc).toLowerCase().includes(q)).map(k => `<div class="it" data-ind="${k}"><span class="ck">${S.ind.has(k) ? '✓' : ''}</span><span>${IND[k].name}<small>${IND[k].desc}</small></span><span style="width:10px;height:10px;border-radius:2px;background:${IND[k].color || '#787b86'}"></span></div>`).join('');
}
$('indBtn').onclick = () => { $('indModal').classList.add('on'); $('indQ').value = ''; renderIndList(); $('indQ').focus(); };
$('indQ').addEventListener('input', renderIndList);
$('indQ').addEventListener('keydown', e => { if (e.key === 'Escape') closeModals(); });
$('indList').addEventListener('click', e => { const r = e.target.closest('.it'); if (r) toggleInd(r.dataset.ind); });

// ---------- top bar: timeframes, chart type, date ranges ----------
$('tfs').innerHTML = TFS.map(t => `<button class="tb" data-tf="${t[0]}">${t[0]}</button>`).join('');
$('tfs').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (b) setTf(b.dataset.tf); });
function setTf(tf) { if (tf === S.tf && S.candles.length) return Promise.resolve(); S.tf = tf; lsSet(LS.tf, tf); syncTop(); return load(); }
$('ctype').value = S.type; $('ctype').onchange = e => setType(e.target.value);
function setType(t) { if (!t || t === S.type) return; S.type = t; $('ctype').value = t; lsSet(LS.type, S.type); makeMainSeries(); emit('view'); }
$('ranges').innerHTML = RANGES.map(r => `<button class="tb" data-range="${r[0]}">${r[0]}</button>`).join('');
$('ranges').addEventListener('click', e => { const b = e.target.closest('[data-range]'); if (!b) return; const r = RANGES.find(x => x[0] === b.dataset.range); S.pendingRange = r[2]; S.tf = r[1]; lsSet(LS.tf, S.tf); syncTop(); load(); });
function syncTop() {
  emit('view');
  document.querySelectorAll('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === S.tf));
  $('symTxt').textContent = S.sym; $('widgetLink').href = 'widget.html?symbol=BINANCE:' + S.sym;
  markWatch();
}
function setSymbol(s) {
  s = String(s).toUpperCase().replace(/^BINANCE:/, '').replace(/[^A-Z0-9]/g, ''); if (!s) return Promise.resolve();
  if (s === S.sym && S.candles.length) return Promise.resolve();
  S.sym = s; t24 = null; lsSet(LS.sym, s); S.hl = null; loadDrawings(); syncTop(); renderFindings();
  if (location.search) history.replaceState(null, '', location.pathname);
  return load();
}

// ---------- watchlist (real Binance prices) ----------
let watch = lsGet(LS.watch, ['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','DOGEUSDT','ADAUSDT','AVAXUSDT','LINKUSDT','TONUSDT','DOTUSDT','LTCUSDT']);
function renderWatch() {
  $('wl').innerHTML = watch.map(s => `<div class="row" data-w="${s}"><span><b>${s.replace(/USDT$/, '')}</b> <span style="color:var(--muted);font-size:11px">${/USDT$/.test(s) ? 'USDT' : ''}</span></span><span class="p" id="wp-${s}">—</span><span class="c" id="wc-${s}"></span><button class="rm" data-unwatch="${s}" title="Remove from watchlist">×</button></div>`).join('');
  markWatch(); refreshWatch();
}
function markWatch() { document.querySelectorAll('#wl .row').forEach(r => r.classList.toggle('on', r.dataset.w === S.sym)); }
$('wl').addEventListener('click', e => {
  const x = e.target.closest('[data-unwatch]'); if (x) { watch = watch.filter(s => s !== x.dataset.unwatch); lsSet(LS.watch, watch); renderWatch(); return; }
  const r = e.target.closest('.row'); if (r) setSymbol(r.dataset.w);
});
$('addWl').onclick = () => { if (!watch.includes(S.sym)) { watch.push(S.sym); lsSet(LS.watch, watch); renderWatch(); } };
async function refreshWatch() {
  if (!watch.length) return;
  try {
    const data = await rest('/api/v3/ticker/24hr?symbols=' + encodeURIComponent(JSON.stringify(watch)));
    for (const t of data) { const p = document.getElementById('wp-' + t.symbol), c = document.getElementById('wc-' + t.symbol); if (!p) continue; const ch = +t.priceChangePercent; p.textContent = fp(+t.lastPrice); c.textContent = (ch >= 0 ? '+' : '') + ch.toFixed(2) + '%'; c.className = 'c ' + (ch >= 0 ? 'up' : 'down'); }
    $('wlfoot').textContent = 'Prices: Binance public API · ' + fClock.format(new Date()) + ' Israel time';
  } catch (e) { $('wlfoot').textContent = 'Watchlist prices unavailable (Binance API not reachable).'; }
}
setInterval(refreshWatch, 5000);
$('panelBtn').onclick = () => { $('app').classList.toggle('nopanel'); lsSet(LS.panel, !$('app').classList.contains('nopanel')); };
if (lsGet(LS.panel, true) === false) $('app').classList.add('nopanel');

// ---------- clock ----------
const fOff = dtf({ timeZoneName: 'shortOffset' });
const tick = () => { const d = new Date(), off = (fOff.formatToParts(d).find(x => x.type === 'timeZoneName') || {}).value || ''; $('time').textContent = fClock.format(d) + ' (' + off.replace('GMT', 'UTC') + ')'; };
tick(); setInterval(tick, 1000);
$('retry').onclick = load;
window.addEventListener('online', load);

// ======================================================================
//        TOOL REGISTRY (window.chartTools) – used by the command box,
//        and later by the analysis / voice layers
// ======================================================================
const TF_ALIASES = { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '60': '1h', '60m': '1h', '4h': '4h', '240': '4h', '1d': '1D', 'd': '1D', 'day': '1D', '1w': '1W', 'w': '1W', 'week': '1W' };
function normTf(tf) { const k = String(tf).trim().toLowerCase(); const v = TF_ALIASES[k]; if (!v) throw new Error(`Unknown timeframe "${tf}". Use one of: ${TFS.map(t => t[0]).join(', ')}`); return v; }
function resolveIndicator(name, period) {
  const n = String(name).toLowerCase().replace(/[\s_\-()]/g, '');
  const m = n.match(/^(sma|ma|ema)(\d+)?$/); if (m) { period = period || +m[2] || 20; }
  const kind = m ? (m[1] === 'ema' ? 'ema' : 'sma') : null;
  if (kind) { if (![20, 50, 200].includes(+period)) throw new Error(`${kind.toUpperCase()} period ${period} not supported (use 20, 50 or 200)`); return kind + period; }
  const map = { rsi: 'rsi', macd: 'macd', bb: 'bb', bollinger: 'bb', bollingerbands: 'bb', vwap: 'vwap', vol: 'vol', volume: 'vol' };
  if (map[n]) return map[n];
  throw new Error(`Unknown indicator "${name}". Available: RSI, MACD, Bollinger, VWAP, Volume, SMA/EMA 20/50/200`);
}
function toSec(v) {
  if (v == null) { const d = S.candles; if (!d.length) throw new Error('No data loaded'); return d[d.length - 1].time; }
  if (typeof v === 'number') return v > 1e12 ? Math.round(v / 1000) : Math.round(v);
  const p = Date.parse(v); if (isNaN(p)) throw new Error(`Bad time "${v}"`); return Math.round(p / 1000);
}
function toPt(o, name) {
  if (!o || typeof o !== 'object') throw new Error(`Missing point "${name}" ({time, price})`);
  const p = +(o.price != null ? o.price : o.p); if (!isFinite(p)) throw new Error(`Point "${name}" needs a numeric price`);
  return { t: toSec(o.time != null ? o.time : o.t), p };
}
function addShape(type, pts, o = {}) {
  if (!S.candles.length) throw new Error('No market data loaded yet');
  const d = sanitize([{ id: uid(), type, pts, color: o.color || (o.source === 'user' ? S.style.color : '#ff9800'), width: o.width || 2, dash: o.dash ? 1 : 0, text: o.text, source: o.source === 'user' ? 'user' : 'ai' }])[0];
  if (!d) throw new Error('Invalid drawing');
  mutate(() => S.drawings.push(d));
  return d.id;
}
// most recent significant swing (from the analysis engine's zigzag pivots) – anchors for an automatic Fibonacci
function recentSwing() {
  const c = anCandles(), TA = window.TVAnalysis, atr = TA.atrSeries(c), a = atr[atr.length - 1];
  for (const mult of [3, 1.5]) {
    const piv = TA.zigzag(c, mult, atr);
    for (let k = piv.length - 1; k >= 1; k--) { const p0 = piv[k - 1], p1 = piv[k]; if (Math.abs(p1.p - p0.p) >= 4 * a) return { pts: { from: { time: p0.t, price: p0.p }, to: { time: p1.t, price: p1.p } }, from: p0, to: p1 }; }
  }
  const hi = c.reduce((m, x, i) => x.high > c[m].high ? i : m, 0), lo = c.reduce((m, x, i) => x.low < c[m].low ? i : m, 0);
  return { pts: { from: { time: c[lo].time, price: c[lo].low }, to: { time: c[hi].time, price: c[hi].high } } };
}
const chartTools = {
  version: 1,
  getState: () => ({ symbol: S.sym, timeframe: S.tf, indicators: [...S.ind], lastPrice: S.candles.length ? S.candles[S.candles.length - 1].close : null, drawings: S.drawings.length, live: $('dot').className === 'live' }),
  getCandles: (n = 300) => S.candles.slice(-Math.max(1, Math.min(5000, n))).map(c => ({ ...c })),
  async setSymbol(sym) { await setSymbol(sym); if (!S.candles.length) throw new Error(`No Binance data for ${S.sym}`); return S.sym; },
  async setTimeframe(tf) { await setTf(normTf(tf)); if (!S.candles.length) throw new Error('Data failed to load'); return S.tf; },
  addIndicator(name, opts = {}) { const k = resolveIndicator(name, opts.period); toggleInd(k, true); return k; },
  removeIndicator(name, opts = {}) { const k = resolveIndicator(name, opts.period); toggleInd(k, false); return k; },
  listIndicators: () => [...S.ind],
  drawLine: o => addShape('trend', [toPt(o.from, 'from'), toPt(o.to, 'to')], o),
  drawRay: o => addShape('ray', [toPt(o.from, 'from'), toPt(o.to, 'to')], o),
  drawExtended: o => addShape('extended', [toPt(o.from, 'from'), toPt(o.to, 'to')], o),
  drawArrow: o => addShape('arrow', [toPt(o.from, 'from'), toPt(o.to, 'to')], o),
  drawHorizontal: o => addShape('hline', [toPt({ time: o.time, price: o.price }, 'price')], o),
  drawHorizontalRay: o => addShape('hray', [toPt({ time: o.time, price: o.price }, 'price')], o),
  drawVertical: o => addShape('vline', [{ t: toSec(o.time), p: S.candles.length ? S.candles[S.candles.length - 1].close : 0 }], o),
  drawRect: o => addShape('rect', [toPt(o.from, 'from'), toPt(o.to, 'to')], o),
  drawFib: o => { o = o || {}; if (!o.from || !o.to) { const sw = recentSwing(); o = Object.assign({}, o, sw.pts); const id = addShape('fib', [toPt(o.from, 'from'), toPt(o.to, 'to')], Object.assign({}, o, { width: 1 })); return id; } return addShape('fib', [toPt(o.from, 'from'), toPt(o.to, 'to')], Object.assign({}, o, { width: 1 })); },
  drawMeasure: o => addShape('measure', [toPt(o.from, 'from'), toPt(o.to, 'to')], Object.assign({}, o, { width: 1 })),
  drawText: o => { if (!o.text) throw new Error('drawText needs text'); return addShape('text', [toPt({ time: o.time, price: o.price }, 'at')], o); },
  drawChannel: o => { const a = toPt(o.from, 'from'), b = toPt(o.to, 'to'); const c = o.through ? toPt(o.through, 'through') : { t: a.t, p: a.p + (+o.offset || 0) }; if (!o.through && !isFinite(+o.offset)) throw new Error('drawChannel needs "through" point or numeric "offset"'); return addShape('channel', [a, b, c], o); },
  listDrawings: (f = {}) => S.drawings.filter(d => !f.source || d.source === f.source).map(d => JSON.parse(JSON.stringify(d))),
  removeDrawing: id => { const n = S.drawings.length; mutate(() => { S.drawings = S.drawings.filter(d => d.id !== id); }); if (S.sel === id) select(null); return n !== S.drawings.length; },
  clearDrawings: (f = {}) => { const n = S.drawings.length; mutate(() => { S.drawings = f.source ? S.drawings.filter(d => d.source !== f.source) : []; }); if (!getSel()) select(null); return n - S.drawings.length; },
  undo: () => { undo(); return true; }, redo: () => { redo(); return true; },
  snapshot: (o = {}) => { if (o.download) { downloadSnapshot(); return true; } return snapshotDataURL(); },
  runCommand: text => runCommand(text), runActions: a => runActions(a), parseCommand: text => parseCommand(text)
};
window.chartTools = chartTools;

// ======================================================================
//        PHASE 2 – technical analysis (engine in analysis.js, pure functions)
// ======================================================================
const AN_FNS = ['findSupportResistance', 'findTrendlines', 'findChannels', 'findPatterns', 'elliottWave', 'analyzeAll'];
const AN_KIND = { findSupportResistance: 'sr', findTrendlines: 'tl', findChannels: 'ch', findPatterns: 'pat', elliottWave: 'ew' };
const AN_TITLE = { sr: ['Support / resistance', 'תמיכות והתנגדויות'], tl: ['Trendlines', 'קווי מגמה'], ch: ['Channels', 'תעלות'], pat: ['Patterns', 'תבניות'], ew: ['Elliott wave (proposal)', 'גלי אליוט (הצעה)'] };
const C_UP = '#089981', C_DN = '#f23645', C_NEU = '#ff9800', C_EW = '#e040fb', C_ALT = '#8d99ae', C_INV = '#b2b5be';
function analysisKinds(c) {
  const out = [];
  if (/(analy[sz]e|analysis|\bta\b|נתח|תנתח|לנתח|ניתוח)/.test(c)) out.push('analyzeAll');
  if (/(elliott?|eliott?|אליוט|גלים|ספירת גל|ספירה)/.test(c)) out.push('elliottWave');
  if (/(pattern|תבני|פטרן|פאטרן)/.test(c)) out.push('findPatterns');
  if (/(channels?\b|תעלה|תעלות|ערוץ|ערוצים)/.test(c)) out.push('findChannels');
  if (/(trend ?lines?|trendline|קווי מגמה|קו מגמה|קווי טרנד)/.test(c)) out.push('findTrendlines');
  if (/(support|resistance|s\/r|\bsr\b|levels|תמיכ|התנגד|רמות|רמה)/.test(c)) out.push('findSupportResistance');
  if (out.length && /(clear|remove|delete|hide|נקה|תנקה|מחק|תמחק|הסר|תסיר|הסתר)/.test(c)) return out.map(f => f === 'analyzeAll' ? 'clearAnalysis' : 'clearAnalysis:' + AN_KIND[f]);
  return out;
}
const akey = s => 'tvc3_analysis_' + s;
let F = null; // findings for the current symbol: {sym, meta:{kind:{tf,at,price}}, res:{sr,trendlines,channels,patterns,elliott}}
function loadFindings() { const f = lsGet(akey(S.sym), null); F = f && f.sym === S.sym && f.res ? f : { sym: S.sym, meta: {}, res: {} }; }
function saveFindings() { lsSet(akey(S.sym), F); emit('findings'); }
function anCandles() {
  if (!window.TVAnalysis) throw new Error('Analysis engine (analysis.js) not loaded');
  if (S.candles.length < 50) throw new Error('Not enough live market data loaded for analysis');
  return S.candles.slice(-1000).map(c => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
}
function shape(type, pts, o) { return sanitize([Object.assign({ id: uid(), type, pts, width: 2, source: 'ai' }, o)])[0]; }
const P = q => ({ t: q.t, p: q.p });
function pickIdx(kind, r, lim) {
  const all = n => [...Array(n).keys()];
  if (kind === 'sr') { const L = r.levels.map((l, i) => [l, i]), up = L.filter(([l]) => l.mid >= r.price).sort((a, b) => a[0].mid - b[0].mid), dn = L.filter(([l]) => l.mid < r.price).sort((a, b) => b[0].mid - a[0].mid); const h = Math.ceil((lim.sr || 6) / 2); return up.slice(0, h).concat(dn.slice(0, h)).map(x => x[1]); }
  if (kind === 'tl') return all(r.lines.length).slice(0, lim.tl || 4);
  if (kind === 'ch') return all(r.channels.length).slice(0, lim.ch || 2);
  if (kind === 'pat') return all(r.patterns.length).slice(0, lim.pat || 3);
  if (kind === 'ew') return [r.primary ? 'primary' : null, r.alternate && lim.ewAlt !== false ? 'alt' : null].filter(Boolean);
  return [];
}
function buildDrawings(kind, r, c, idx) {
  const n = c.length, bs = tfSec(), last = c[n - 1].time, out = [], push = (...d) => d.forEach(x => x && out.push(x));
  if (kind === 'sr') r.levels.forEach((l, k) => { if (!idx.includes(k)) return;
    const g = 'sr:' + k, col = l.type === 'support' ? C_UP : l.type === 'resistance' ? C_DN : C_NEU, t0 = Math.max(l.firstTime, c[Math.max(0, n - 300)].time);
    push(shape('rect', [{ t: t0, p: l.high }, { t: last + 25 * bs, p: l.low }], { color: col, width: 1, group: g }),
      shape('text', [{ t: last + 3 * bs, p: l.high }], { color: col, width: 1, box: 1, group: g, text: `${l.type === 'support' ? 'S' : l.type === 'resistance' ? 'R' : 'P'} ${fp(l.mid)} · ${l.strength}` }));
  });
  if (kind === 'tl') r.lines.forEach((l, k) => { if (!idx.includes(k)) return;
    const g = 'tl:' + k, col = l.type === 'support' ? C_UP : C_DN;
    push(shape('ray', [P(l.from), P(l.through)], { color: col, width: 2, group: g }), shape('text', [{ t: l.to.t + 2 * bs, p: l.to.p }], { color: col, width: 1, box: 1, group: g, text: `TL ${l.touches}×` }));
  });
  if (kind === 'ch') r.channels.forEach((ch, k) => { if (!idx.includes(k)) return;
    const g = 'ch:' + k, baseNow = ch.baseType === 'support' ? ch.lowerNow : ch.upperNow;
    push(shape('channel', [P(ch.from), { t: last, p: baseNow }, P(ch.through)], { color: '#2962ff', width: 1, group: g }),
      shape('text', [{ t: last + 2 * bs, p: ch.upperNow }], { color: '#2962ff', width: 1, box: 1, group: g, text: `${ch.direction} channel` }));
  });
  if (kind === 'pat') r.patterns.forEach((p, k) => { if (!idx.includes(k)) return;
    const g = 'pat:' + k, col = p.bias === 'bullish' ? C_UP : p.bias === 'bearish' ? C_DN : C_NEU, end = c[Math.min(n - 1, p.endIndex)].time;
    if (p.pole) push(shape('trend', [P(p.pole[0]), P(p.pole[1])], { color: col, width: 2, group: g }));
    if (p.upper) push(shape('trend', [P(p.upper[0]), P(p.upper[1])], { color: col, width: 2, group: g }), shape('trend', [P(p.lower[0]), P(p.lower[1])], { color: col, width: 2, group: g }));
    else { for (let j = 1; j < p.points.length; j++) push(shape('trend', [P(p.points[j - 1]), P(p.points[j])], { color: col, width: 2, group: g })); }
    if (p.neckline) push(shape('trend', [P(p.neckline[0]), P(p.neckline[1])], { color: col, width: 1, dash: 1, group: g }));
    if (p.target != null) push(shape('hray', [{ t: end, p: p.target }], { color: col, width: 1, dash: 1, group: g }), shape('text', [{ t: last + 2 * bs, p: p.target }], { color: col, width: 1, box: 1, group: g, text: `Target ${fp(p.target)}` }));
    if (p.invalidation != null) push(shape('hray', [{ t: end, p: p.invalidation }], { color: C_INV, width: 1, dash: 1, group: g }), shape('text', [{ t: last + 2 * bs, p: p.invalidation }], { color: C_INV, width: 1, box: 1, group: g, text: `Invalid ${fp(p.invalidation)}` }));
    const pts = (p.upper ? p.upper : []).concat(p.points || []), top = pts.reduce((a, b) => b.p > a.p ? b : a, pts[0]);
    push(shape('text', [{ t: pts.reduce((a, b) => Math.min(a, b.t), Infinity), p: top.p }], { dy: -10, color: col, width: 2, box: 1, group: g, text: `${p.name.en} · ${p.confidence}%` }));
  });
  if (kind === 'ew') [['primary', r.primary, C_EW], ['alt', r.alternate, C_ALT]].forEach(([nm, e, col]) => {
    if (!e || !idx.includes(nm)) return; const g = 'ew:' + nm, alt = nm === 'alt', W = e.waves;
    for (let j = 1; j < W.length; j++) push(shape('trend', [P(W[j - 1]), P(W[j])], { color: col, width: alt ? 1 : 2, dash: alt || W[j].label === '5?' ? 1 : 0, group: g }));
    W.forEach((w, j) => {
      if (w.label === '0') return;
      const high = j === 0 ? w.p > W[1].p : w.p > W[j - 1].p, txt = alt ? `${w.label.replace('?', '')}′` : `(${w.label})`;
      push(shape('text', [{ t: w.t, p: w.p }], { color: col, width: alt ? 1 : 2, box: 1, group: g, text: txt, dy: (high ? -8 : 22) * (alt ? 2.2 : 1) }));
    });
    push(shape('hray', [{ t: W[W.length - 1].t, p: e.invalidation.price }], { color: alt ? C_ALT : C_DN, width: 1, dash: 1, group: g }),
      shape('text', [{ t: last + 2 * bs, p: e.invalidation.price }], { color: alt ? C_ALT : C_DN, width: 1, box: 1, group: g, text: `${alt ? 'Alt' : 'EW'} invalidation ${fp(e.invalidation.price)}` }));
    if (!alt) push(shape('text', [{ t: W[0].t, p: W[0].p }], { dy: W[0].p > W[1].p ? -10 : 24, color: col, width: 1, box: 1, group: g, text: `Elliott PROPOSAL · ${e.kind === 'impulse' ? 'impulse' : 'A-B-C'} · score ${e.score}` }));
  });
  return out;
}
const RES_KEY = { sr: 'sr', tl: 'trendlines', ch: 'channels', pat: 'patterns', ew: 'elliott' };
function runAnalysis(kinds, opts = {}) {
  const c = anCandles(), TA = window.TVAnalysis, ctx = { symbol: S.sym, timeframe: S.tf };
  const eng = { sr: () => TA.supportResistance(c, opts), tl: () => TA.trendlines(c, opts), ch: () => TA.channels(c, opts), pat: () => TA.patterns(c, opts), ew: () => TA.elliott(c, opts) };
  const res = {}, draws = [];
  const lim = Object.assign(kinds.length > 1 ? { sr: 4, tl: 2, ch: 1, pat: 2, ewAlt: false } : {}, opts.limits || {}), drawn = {};
  for (const k of kinds) { const r = res[RES_KEY[k]] = eng[k](); drawn[k] = opts.draw === false ? [] : pickIdx(k, r, lim); draws.push(...buildDrawings(k, r, c, drawn[k])); }
  if (opts.draw !== false) mutate(() => { S.drawings = S.drawings.filter(d => !(d.source === 'ai' && d.group && kinds.includes(d.group.split(':')[0]))).concat(draws); });
  if (S.hl && kinds.includes(S.hl.split(':')[0])) S.hl = null;
  const at = c[c.length - 1].time, price = c[c.length - 1].close;
  for (const k of kinds) { F.res[RES_KEY[k]] = res[RES_KEY[k]]; F.meta[k] = { tf: S.tf, at, price, drawn: drawn[k] }; }
  saveFindings(); renderFindings();
  const summary = TA.summarize(res, ctx);
  const counts = [res.sr && `${res.sr.levels.length} S/R`, res.trendlines && `${res.trendlines.lines.length} trendlines`, res.channels && `${res.channels.channels.length} channels`, res.patterns && `${res.patterns.patterns.length} patterns`, res.elliott && (res.elliott.primary ? 'Elliott proposal' : 'no valid Elliott count')].filter(Boolean).join(', ');
  return Object.assign({ symbol: S.sym, timeframe: S.tf, asOf: at, price, candles: c.length, drawn: draws.length, summary, message: `${S.sym} ${S.tf}: ${counts} – see Analysis panel` }, kinds.length === 1 ? { result: res[RES_KEY[kinds[0]]] } : { result: res });
}
function clearAnalysis(kind) {
  const ks = kind ? [kind] : Object.keys(RES_KEY), n = S.drawings.length;
  mutate(() => { S.drawings = S.drawings.filter(d => !(d.source === 'ai' && d.group && ks.includes(d.group.split(':')[0]))); });
  for (const k of ks) { delete F.res[RES_KEY[k]]; delete F.meta[k]; }
  S.hl = null; saveFindings(); renderFindings(); return n - S.drawings.length;
}
// ---------- analysis panel ----------
function findingItems() {
  const R = F.res, items = [];
  const range = (a, b) => ({ t0: a, t1: b }), dr = (k, i) => !F.meta[k] || !F.meta[k].drawn || F.meta[k].drawn.includes(i);
  if (R.elliott) [['primary', R.elliott.primary], ['alt', R.elliott.alternate]].forEach(([nm, e]) => { if (!e) return; const W = e.waves;
    items.push(Object.assign({ kind: 'ew', idx: nm, group: dr('ew', nm) ? 'ew:' + nm : null, conf: e.score, title: `${nm === 'alt' ? 'Alternate: ' : ''}${e.kind === 'impulse' ? `${e.direction} impulse ${e.complete ? '1-5' : '1-4, wave 5 in progress'}` : `A-B-C correction ${e.direction}`}`,
      he: e.next.he, sub: `${e.next.en} Invalidation ${fp(e.invalidation.price)}.` }, range(W[0].t, W[W.length - 1].t))); });
  if (R.patterns) R.patterns.patterns.forEach((p, k) => items.push(Object.assign({ kind: 'pat', idx: k, group: dr('pat', k) ? 'pat:' + k : null, conf: p.confidence, title: `${p.name.en} – ${p.status}`, he: p.name.he,
    sub: [p.target != null && `target ${fp(p.target)}`, p.invalidation != null && `invalid ${fp(p.invalidation)}`].filter(Boolean).join(' · ') }, range((p.pole || p.upper || p.points)[0].t, F.meta.pat ? F.meta.pat.at : p.points[p.points.length - 1].t))));
  if (R.sr) R.sr.levels.forEach((l, k) => items.push(Object.assign({ kind: 'sr', idx: k, group: dr('sr', k) ? 'sr:' + k : null, conf: l.strength, title: `${l.type[0].toUpperCase() + l.type.slice(1)} ${fp(l.low)} – ${fp(l.high)}`, he: l.type === 'support' ? 'תמיכה' : l.type === 'resistance' ? 'התנגדות' : 'אזור ציר',
    sub: `${l.touches} touches · ${l.distanceATR} ATR away` }, range(l.firstTime, l.lastTime))));
  if (R.trendlines) R.trendlines.lines.forEach((l, k) => items.push(Object.assign({ kind: 'tl', idx: k, group: dr('tl', k) ? 'tl:' + k : null, conf: l.score, title: `${l.type === 'support' ? 'Support' : 'Resistance'} trendline, now ${fp(l.priceNow)}`, he: l.type === 'support' ? 'קו מגמה תומך' : 'קו מגמה מתנגד', sub: `${l.touches} touches` }, range(l.from.t, l.to.t))));
  if (R.channels) R.channels.channels.forEach((ch, k) => items.push(Object.assign({ kind: 'ch', idx: k, group: dr('ch', k) ? 'ch:' + k : null, conf: ch.score, title: `${ch.direction[0].toUpperCase() + ch.direction.slice(1)} channel ${fp(ch.lowerNow)} – ${fp(ch.upperNow)}`, he: { ascending: 'תעלה עולה', descending: 'תעלה יורדת', horizontal: 'תעלה אופקית' }[ch.direction], sub: `${ch.touches.base}+${ch.touches.opposite} touches` }, range(ch.from.t, F.meta.ch ? F.meta.ch.at : ch.to.t))));
  return items;
}
const escH = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
function renderFindings() {
  if (!F || F.sym !== S.sym) loadFindings();
  const box = $('anList'); if (!box) return;
  const items = findingItems(), kinds = Object.keys(F.meta);
  if (!items.length && !kinds.length) { box.innerHTML = `<div class="anEmpty">No analysis yet for ${S.sym}.<br>Press <b>Analyze</b> or type <i>analyze</i> / <i>נתח את הגרף</i> in the command box.</div>`; $('anSum').textContent = ''; return; }
  const sum = window.TVAnalysis ? window.TVAnalysis.summarize(F.res, { symbol: S.sym }) : { en: '', he: '' };
  $('anSum').innerHTML = `<div dir="rtl">${escH(sum.he)}</div><div>${escH(sum.en)}</div>`;
  let html = '';
  for (const k of ['ew', 'pat', 'sr', 'tl', 'ch']) {
    if (!F.meta[k]) continue; const m = F.meta[k], its = items.filter(x => x.kind === k);
    html += `<div class="anSec">${AN_TITLE[k][0]} <span dir="rtl">· ${AN_TITLE[k][1]}</span><small>${m.tf} · ${fDate.format(new Date(m.at * 1000))}</small></div>`;
    if (!its.length) html += `<div class="anNone">${k === 'ew' ? 'No count satisfies the hard rules' : 'Nothing clear found'}</div>`;
    for (const it of its) html += `<div class="anIt${it.group ? '' : ' nodraw'}${S.hl && S.hl === it.group ? ' on' : ''}" data-g="${it.group || ''}" data-k="${it.kind}" data-i="${it.idx}" title="${it.group ? 'Highlight on chart' : 'Not drawn – click to draw it'}" data-t0="${it.t0}" data-t1="${it.t1}"><span class="cf" style="--v:${it.conf}">${it.conf}</span><span class="tx"><b>${escH(it.title)}</b><span dir="rtl">${escH(it.he)}</span><small>${escH(it.sub)}</small></span></div>`;
  }
  box.innerHTML = html; markFindings();
}
function markFindings() { const box = $('anList'); if (!box) return; const have = new Set(S.drawings.map(d => d.group).filter(Boolean)); box.querySelectorAll('.anIt').forEach(el => { el.classList.toggle('gone', !!el.dataset.g && !have.has(el.dataset.g)); el.classList.toggle('on', !!S.hl && el.dataset.g === S.hl); }); }
function highlight(group, t0, t1) {
  S.hl = S.hl === group ? null : group; markFindings(); emit('hl');
  if (S.hl && t0 != null && S.candles.length) { const l0 = timeToLogical(t0), l1 = Math.max(timeToLogical(t1), S.candles.length - 1), pad = Math.max(8, (l1 - l0) * 0.15); setAllRanges({ from: l0 - pad, to: l1 + pad * 1.6 }); }
  return S.hl;
}
Object.assign(chartTools, {
  version: 2,
  findSupportResistance: (o = {}) => runAnalysis(['sr'], o),
  findTrendlines: (o = {}) => runAnalysis(['tl'], o),
  findChannels: (o = {}) => runAnalysis(['ch'], o),
  findPatterns: (o = {}) => runAnalysis(['pat'], o),
  elliottWave: (o = {}) => runAnalysis(['ew'], o),
  analyzeAll: (o = {}) => runAnalysis(['sr', 'tl', 'ch', 'pat', 'ew'], o),
  clearAnalysis: (o = {}) => { const k = typeof o === 'string' ? o : o.kind; if (k && !RES_KEY[k]) throw new Error('kind must be one of sr, tl, ch, pat, ew'); const n = clearAnalysis(k); return { removed: n, message: `cleared ${n} analysis drawing(s)` }; },
  getAnalysis: () => JSON.parse(JSON.stringify({ symbol: S.sym, meta: F.meta, results: F.res, items: findingItems() })),
  highlightFinding: group => highlight(group, ...(() => { const it = findingItems().find(x => x.group === group); return it ? [it.t0, it.t1] : []; })())
});
for (const k of Object.keys(RES_KEY)) chartTools['clearAnalysis:' + k] = () => chartTools.clearAnalysis({ kind: k });
// AI clear also clears the findings list
const _clear = chartTools.clearDrawings;
chartTools.clearDrawings = (f = {}) => { const r = _clear(f); if (!f.source || f.source === 'ai') { F.res = {}; F.meta = {}; S.hl = null; saveFindings(); renderFindings(); } return r; };
// panel tabs
function setTab(t) { lsSet('tvc3_tab', t); document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t)); $('wlView').style.display = t === 'wl' ? '' : 'none'; $('anView').style.display = t === 'an' ? '' : 'none'; }
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));
setTab(lsGet('tvc3_tab', 'wl'));
$('anList').addEventListener('click', e => { const it = e.target.closest('.anIt'); if (!it) return; try { const g = it.dataset.g || drawFinding(it.dataset.k, it.dataset.k === 'ew' ? it.dataset.i : +it.dataset.i); if (g) highlight(g, +it.dataset.t0, +it.dataset.t1); } catch (err) { flash(err.message); } });
// draw a listed finding that the compact analyzeAll view left off the chart
function drawFinding(kind, i) {
  const r = F.res[RES_KEY[kind]], m = F.meta[kind]; if (!r || !m) return null;
  if (m.tf !== S.tf) throw new Error(`This finding was computed on ${m.tf} – switch to ${m.tf} or re-run the analysis`);
  const c = anCandles(), d = buildDrawings(kind, r, c, [i]); if (!d.length) return null;
  mutate(() => { S.drawings = S.drawings.concat(d); });
  m.drawn = (m.drawn || []).concat([i]); saveFindings(); renderFindings();
  return kind + ':' + i;
}
$('anRun').onclick = () => { try { const r = chartTools.analyzeAll(); flash(r.message); } catch (e) { flash('Analysis failed: ' + e.message); } };
// "Alert" = a command for the box-side alert checker (tv-tools/alerts.mjs), to paste to the Grok bot. Nothing is sent anywhere.
function alertCommand() {
  const R = F.res, g = S.hl ? S.hl.split(':') : null, base = `node /workspace/tv-tools/alerts.mjs add --symbol ${S.sym} --tf ${S.tf}`, px = S.candles.length ? S.candles[S.candles.length - 1].close : null, n = v => +(+v).toPrecision(8);
  if (g && g[0] === 'sr' && R.sr && R.sr.levels[+g[1]]) { const l = R.sr.levels[+g[1]]; return { cmd: `${base} --type level --price ${n(l.mid)}`, what: `close beyond ${l.type} zone ${fp(l.low)}–${fp(l.high)}` }; }
  if (g && g[0] === 'tl' && R.trendlines && R.trendlines.lines[+g[1]]) { const l = R.trendlines.lines[+g[1]]; return { cmd: `${base} --type trendline --pick ${l.type}`, what: `${l.type} trendline break` }; }
  if (g && g[0] === 'pat' && R.patterns && R.patterns.patterns[+g[1]]) { const p = R.patterns.patterns[+g[1]]; return { cmd: `${base} --type pattern --pattern ${p.type}`, what: `${p.name.en} breakout / invalidation` }; }
  if (g && g[0] === 'ew' && R.elliott) { const e = g[1] === 'alt' ? R.elliott.alternate : R.elliott.primary; if (e && px != null) { const v = e.invalidation.price; return { cmd: `node /workspace/tv-tools/alerts.mjs add --symbol ${S.sym} --type price --${v > px ? 'above' : 'below'} ${n(v)} --note "Elliott invalidation"`, what: `Elliott count invalidation ${fp(v)}` }; } }
  if (R.sr && R.sr.nearestResistance) { const l = R.sr.nearestResistance; return { cmd: `${base} --type level --pick resistance`, what: `close above resistance ${fp(l.low)}–${fp(l.high)}` }; }
  if (px == null) throw new Error('No live data loaded yet');
  return { cmd: `node /workspace/tv-tools/alerts.mjs add --symbol ${S.sym} --type price --above ${n(px)}`, what: `price above ${fp(px)} (edit the level)` };
}
$('anAlert').onclick = async () => {
  let a; try { a = alertCommand(); } catch (e) { flash(e.message); return; }
  const text = `Set this alert: ${a.what}\n${a.cmd}`;
  try { await navigator.clipboard.writeText(text); flash('Alert command copied – paste it to your Grok bot: ' + a.what); }
  catch (_e) { window.prompt('Copy this and paste it to your Grok bot:', text); }
};
$('anClear').onclick = () => { const r = chartTools.clearAnalysis(); flash(r.message); };

// ---------- rule-based command parser (Hebrew + English) ----------
const HEB_SYMBOLS = { 'ביטקוין': 'BTC', 'ביטכוין': 'BTC', 'אתריום': 'ETH', "את'ריום": 'ETH', 'איתריום': 'ETH', 'סולנה': 'SOL', 'ריפל': 'XRP', 'דוג': 'DOGE', "דוג'": 'DOGE', 'דוגקוין': 'DOGE', 'קרדנו': 'ADA', 'ביננס': 'BNB', 'לייטקוין': 'LTC', 'פולקדוט': 'DOT', 'אבלנץ': 'AVAX', "צ'יינלינק": 'LINK', 'טון': 'TON' };
const COMMON = ['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','AVAX','LINK','TON','DOT','LTC','TRX','SHIB','PEPE','NEAR','APT','ARB','OP','SUI','MATIC','POL','UNI','ATOM','FIL','ETC','BCH','XLM','INJ','SEI','TIA','WIF','FET','RNDR','RENDER'];
const IND_WORDS = [[/^(rsi|ארסיאיי|אר\.?אס\.?איי)$/, 'rsi'], [/^(macd|מקד|מאקד)$/, 'macd'], [/^(bollinger|bb|בולינגר|בולינג'ר|bollingerbands)$/, 'bb'], [/^(vwap|ויוואפ)$/, 'vwap'], [/^(volume|vol|נפח|ווליום|וולום)$/, 'vol']];
const ADD_RE = /^(add|show|enable|put|plot|הוסף|תוסיף|להוסיף|הוסיפי|הצג|תציג|תראה|הראה|שים|תשים|הפעל|תפעיל|פתח|תפתח)$/;
const REM_RE = /^(remove|delete|hide|disable|drop|הסר|תסיר|להסיר|מחק|תמחק|הורד|תוריד|כבה|תכבה|סגור|תסגור|הסירי)$/;
function stripPrefix(t) { return /^[והלבש][\u0590-\u05FF]{2,}$/.test(t) && (HEB_SYMBOLS[t.slice(1)] || IND_WORDS.some(([r]) => r.test(t.slice(1)))) ? t.slice(1) : t; }
function tfToken(t) {
  let m;
  if ((m = t.match(/^(\d+)(m|min|mins|minute|minutes|דקה|דקות|ד)$/)) && TFS.find(x => x[0] === m[1] + 'm')) return m[1] + 'm';
  if ((m = t.match(/^(\d+)(h|hr|hrs|hour|hours|שעה|שעות|ש)$/)) && ['1', '4'].includes(m[1])) return m[1] + 'h';
  if (/^(1?d|1day|day|daily|יומי|יום|1יום)$/.test(t)) return '1D';
  if (/^(1?w|1week|week|weekly|שבועי|שבוע|1שבוע)$/.test(t)) return '1W';
  if (/^(hourly|שעתי)$/.test(t)) return '1h';
  if (/^(דקה|minute)$/.test(t)) return '1m';
  return null;
}
const STOP = new Set(['the','a','an','to','on','of','at','in','me','my','please','chart','show','and','for','with','it','is','go','switch','change','open','line','lines','indicator','indicators','timeframe','tf','symbol','all','ai']);
function symToken(t) {
  if (STOP.has(t)) return null;
  const h = HEB_SYMBOLS[t]; if (h) return h + 'USDT';
  const u = t.toUpperCase(); if (!/^[A-Z0-9]{2,15}$/.test(u)) return null;
  if (/(USDT|USDC|FDUSD|BTC|ETH)$/.test(u) && u.length > 5) return u;
  if (COMMON.includes(u)) return u + 'USDT';
  if (allTickers && allTickers.some(x => x.symbol === u + 'USDT')) return u + 'USDT';
  return null;
}
function parseNum(t) { const m = String(t).replace(/,/g, '').match(/^\$?(\d+(?:\.\d+)?)(k)?\$?$/i); return m ? +m[1] * (m[2] ? 1000 : 1) : null; }
function parseCommand(text) {
  const actions = [];
  let src = String(text || '').toLowerCase().trim();
  if (window.TVHeb) src = window.TVHeb.canon(src).replace(/(^|\s)(?:draw|plot)(?=\s|$)/g, '$1');
  if (!src) return actions;
  src = src.replace(/(\d+)\s+(m|min|mins|minutes?|h|hr|hrs|hours?|d|day|days|w|weeks?|דקה|דקות|שעה|שעות|יום|ימים|שבוע)(?=\s|$|,)/g, '$1$2')
           .replace(/(^|\s)[והל](?=[a-z])/g, '$1');
  let verb = 'add';
  for (const clause of src.split(/\s*(?:(?<!\d),|,(?!\d)|;|\band\b|\bthen\b|וגם|ואז)\s*/).filter(Boolean)) {
    const toks = clause.split(/\s+/).map(stripPrefix).filter(Boolean);
    const c = ' ' + clause + ' ';
    // clear drawings
    if (/(clear|נקה|תנקה|לנקות|מחק|תמחק|הסר|תסיר|remove|delete)/.test(c) && /(\bai\b|איי ?איי|בינה|אוטומטי)/.test(c)) { actions.push({ fn: 'clearDrawings', args: [{ source: 'ai' }] }); continue; }
    if (/(clear|נקה|תנקה|לנקות|מחק|תמחק|remove|delete)/.test(c) && /(\ball\b|הכל|הכול|כל ה?שרטוטים|שרטוטים|drawings|lines|קווים)/.test(c) && !/(mine|שלי|\buser\b)/.test(c)) { actions.push({ fn: 'clearDrawings', args: [{}] }); continue; }
    if (/(clear|נקה|תנקה|מחק|תמחק)/.test(c) && /(mine|שלי|\buser\b)/.test(c)) { actions.push({ fn: 'clearDrawings', args: [{ source: 'user' }] }); continue; }
    if (/^\s*(undo|בטל|תבטל|ביטול)\s*$/.test(clause)) { actions.push({ fn: 'undo', args: [] }); continue; }
    if (/^\s*(redo|שחזר|תשחזר)\s*$/.test(clause)) { actions.push({ fn: 'redo', args: [] }); continue; }
    if (/(snapshot|screenshot|צילום|צלם|תצלם|תמונה)/.test(c)) { actions.push({ fn: 'snapshot', args: [{ download: true }] }); continue; }
    // horizontal line at price
    if (/(horizontal|hline|level|support|resistance|אופקי|קו ב|רמה|תמיכה|התנגדות)/.test(c)) {
      const num = toks.map(parseNum).find(n => n != null && n > 0);
      if (num != null) { const lab = /(support|תמיכה)/.test(c) ? 'Support' : /(resistance|התנגדות)/.test(c) ? 'Resistance' : null; actions.push({ fn: 'drawHorizontal', args: [{ price: num, color: lab === 'Support' ? '#089981' : lab === 'Resistance' ? '#f23645' : '#ff9800', source: 'ai' }] }); continue; }
    }
    const wantFib = /(fib|phib|פיבו)/.test(c);
    if (wantFib) actions.push({ fn: 'drawFib', args: [{}] });
    const an = analysisKinds(c);
    if (an.length) { for (const fn of an) actions.push({ fn, args: [{}] }); if (!toks.some(t => tfToken(t) || symToken(t) || IND_WORDS.some(([r]) => r.test(t)))) continue; }
    let used = an.length > 0 || wantFib;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (ADD_RE.test(t)) { verb = 'add'; continue; }
      if (REM_RE.test(t)) { verb = 'remove'; continue; }
      let ind = null;
      for (const [r, k] of IND_WORDS) if (r.test(t)) ind = k;
      const ma = t.match(/^(sma|ma|ema|ממוצע)(\d+)?$/);
      if (ma) { let per = ma[2] ? +ma[2] : null; if (!ma[2]) for (let j = i + 1; j <= i + 2 && j < toks.length; j++) { const n = parseNum(toks[j]); if (n != null) { per = n; i = j; break; } } let kind = ma[1] === 'ema' ? 'ema' : 'sma'; if (ma[1] === 'ממוצע' && /(אקספוננציאלי|ema|מעריכי)/.test(c)) kind = 'ema'; ind = kind + (per || 20); }
      if (ind) { actions.push({ fn: verb === 'remove' ? 'removeIndicator' : 'addIndicator', args: [ind] }); used = true; continue; }
      const tf = tfToken(t); if (tf) { actions.push({ fn: 'setTimeframe', args: [tf] }); used = true; continue; }
      const sym = symToken(t); if (sym) { actions.push({ fn: 'setSymbol', args: [sym] }); used = true; continue; }
    }
    if (!used) actions.push({ fn: 'unknown', args: [clause] });
  }
  // symbol before timeframe so "4h ETH" also works
  const rank = a => a.fn === 'setSymbol' ? 0 : a.fn === 'setTimeframe' ? 1 : AN_FNS.includes(a.fn) ? 3 : 2;
  const sorted = actions.map((a, i) => [a, i]).sort((x, y) => rank(x[0]) - rank(y[0]) || x[1] - y[1]).map(x => x[0]);
  // drop repeated analysis requests; analyzeAll already covers the single ones
  const hasAll = sorted.some(a => a.fn === 'analyzeAll');
  const same = (a, b) => a.fn === b.fn && JSON.stringify(a.args) === JSON.stringify(b.args);
  return sorted.filter((a, i) => {
    if (hasAll && AN_FNS.includes(a.fn) && a.fn !== 'analyzeAll') return false;
    return AN_FNS.includes(a.fn) ? !sorted.slice(0, i).some(b => same(a, b)) : !(i > 0 && same(a, sorted[i - 1]));
  });
}
async function runCommand(text) { return runActions(parseCommand(text)); }
async function runActions(actions) {
  const out = [];
  if (!actions || !actions.length) return { ok: false, results: [], message: 'Empty command' };
  for (const a of actions) {
    if (a.fn === 'unknown') { out.push({ action: a, ok: false, error: `Didn't understand "${a.args[0]}"` }); continue; }
    try { const r = await chartTools[a.fn](...a.args); out.push({ action: a, ok: true, result: r }); }
    catch (e) { out.push({ action: a, ok: false, error: e.message }); }
  }
  const ok = out.every(r => r.ok);
  if (out.some(r => r.ok && (AN_FNS.includes(r.action.fn) || /^clearAnalysis/.test(r.action.fn)))) setTab('an');
  const describe = r => r.ok ? ({ addIndicator: `+ ${IND[r.result] ? IND[r.result].name : r.result}`, removeIndicator: `− ${IND[r.result] ? IND[r.result].name : r.result}`, setSymbol: r.result, setTimeframe: r.result, clearDrawings: `cleared ${r.result} drawing(s)`, ...Object.fromEntries(AN_FNS.map(f => [f, r.result && r.result.message])), ...Object.fromEntries(['clearAnalysis', ...Object.keys(RES_KEY).map(k => 'clearAnalysis:' + k)].map(f => [f, r.result && r.result.message])), drawHorizontal: `line at ${fp((r.action.args[0] || {}).price)}`, drawFib: 'Fibonacci drawn on the latest swing', undo: 'undo', redo: 'redo', snapshot: 'snapshot saved' }[r.action.fn] || r.action.fn) : '⚠ ' + r.error;
  const message = out.map(r => describe(Object.assign({}, r, { result: r.result }))).join(' · ');
  return { ok, results: out, message };
}
// command box UI
const cmd = $('cmd');
cmd.addEventListener('keydown', async e => {
  if (e.key === 'Escape') { cmd.blur(); return; }
  if (e.key !== 'Enter' || e.isComposing) return;
  const text = cmd.value.trim(); if (!text) return;
  cmd.value = ''; cmd.classList.remove('bad');
  // "? question" or "grok …" goes to the Grok voice session (needs the xAI key from Settings)
  const ask = text.match(/^(?:\?|grok\b[:,]?|גרוק\b[:,]?)\s*(.+)$/i);
  if (ask) { if (!window.TVVoice || !TVVoice.hasKey()) { flash('Add your xAI key in Settings (gear) to ask Grok'); cmd.value = text; return; } TVVoice.ask(ask[1]).catch(err => flash('Grok: ' + err.message)); return; }
  // commands run one after another, the box stays usable meanwhile
  // conversational phrases go through TVIntent (same path as voice) so a typed
  // "תראה לי איפה הביטקוין יכול לעצור" actually draws S/R, and a follow-up answers a question
  cmdChain = cmdChain.then(async () => {
    if (window.TVIntent) {
      const res = await TVIntent.handle(text);
      if (res.kind === 'ask') {
        flash('❓ ' + res.text);
        if (window.TVVoice && TVVoice._ui) TVVoice._ui.caption({ bot: '❓ ' + res.text });
        return res;
      }
      if (res.kind === 'cancel') {
        const m = res.say[res.lang]; flash(m);
        if (window.TVVoice && TVVoice._ui) TVVoice._ui.caption({ bot: m });
        return res;
      }
      if (res.kind === 'run') {
        const r = res.r || {};
        flash(r.message || (r.ok ? 'Done' : 'Could not run command'));
        if (!r.ok) { if (!cmd.value) cmd.value = text; cmd.classList.add('bad'); }
        return r;
      }
    }
    const r = await runCommand(text);
    const he = /[\u0590-\u05FF]/.test(text);
    flash(r.message || (r.ok ? 'Done' : (he ? 'לא הבנתי את הפקודה' : 'Could not run command')));
    if (!r.ok) { if (!cmd.value) cmd.value = text; cmd.classList.add('bad'); }
    return r;
  }).catch(err => flash('Command failed: ' + err.message));
});
let cmdChain = Promise.resolve();
// on phones the command box gets its own full-width row under the chart
const mq = matchMedia('(max-width: 860px)'), cmdHome = cmd.parentNode, cmdNext = cmd.nextSibling;
function placeCmd() { if (MODE === 'remote' && $('rCmd')) $('rCmd').appendChild(cmd); else if (mq.matches) $('cmdRow').insertBefore(cmd, $('cmdRow').firstChild); else cmdHome.insertBefore(cmd, cmdNext); }
placeCmd(); mq.addEventListener('change', placeCmd);
cmd.addEventListener('input', () => cmd.classList.remove('bad'));
document.addEventListener('keydown', e => { if (e.key === '/' && !e.target.matches('input,textarea,select')) { e.preventDefault(); e.stopImmediatePropagation(); cmd.focus(); } }, true);

// ---------- start ----------
makeMainSeries(); loadDrawings(); loadFindings(); renderFindings(); syncTop(); syncTools(); layoutPanes(); renderWatch(); load();

// internal API for sync.js (phone ↔ TV). Applying remote state never re-broadcasts it.
function transformStacks(fn) { const t = a => a.map(x => JSON.stringify(fn(JSON.parse(x)))); S.undo = t(S.undo); S.redo = t(S.redo); }
window.__tvcApi = {
  S, MODE, bus, akey, dkey, sanitize, lsGet, lsSet,
  // put one drawing (or delete when d is null) for any symbol, also inside the undo/redo history
  applyDrawingOps(sym, ops) {
    const edit = arr => { for (const o of ops) { const i = arr.findIndex(x => x.id === o.id); if (o.d) { const v = sanitize([o.d])[0]; if (!v) continue; if (i >= 0) arr[i] = v; else arr.push(v); } else if (i >= 0) arr.splice(i, 1); } return arr; };
    quiet++;
    try {
      if (sym === S.sym) { S.drawings = edit(S.drawings.slice()); transformStacks(edit); if (!getSel()) S.sel = null; if (S.drag && !S.drawings.some(d => d.id === S.drag.id)) S.drag = null; lsSet(dkey(S.sym), S.drawings); markFindings(); updateSelbar(); }
      else lsSet(dkey(sym), sanitize(edit(sanitize(lsGet(dkey(sym), [])))));
    } finally { quiet--; }
  },
  applyFindings(sym, f) { quiet++; try { lsSet(akey(sym), f); if (sym === S.sym) { loadFindings(); renderFindings(); } } finally { quiet--; } },
  applyHighlight(sym, g) { if (sym !== S.sym) return; quiet++; try { S.hl = g || null; markFindings(); } finally { quiet--; } },
  view: () => ({ sym: S.sym, tf: S.tf, type: S.type, ind: [...S.ind].sort() }),
  async applyView(v) {
    let p = null; quiet++;
    try {
      if (v.type && v.type !== S.type) { S.type = v.type; $('ctype').value = v.type; lsSet(LS.type, v.type); makeMainSeries(); }
      if (Array.isArray(v.ind)) { const want = new Set(v.ind.filter(k => IND[k])); for (const k of [...S.ind]) if (!want.has(k)) toggleInd(k, false); for (const k of want) if (!S.ind.has(k)) toggleInd(k, true); }
      const tfOk = v.tf && TFS.find(t => t[0] === v.tf);
      if (v.sym && v.sym !== S.sym) { if (tfOk && v.tf !== S.tf) { S.tf = v.tf; lsSet(LS.tf, v.tf); } p = setSymbol(v.sym); }
      else if (tfOk && v.tf !== S.tf) p = setTf(v.tf);
    } finally { quiet--; }
    if (p) await p;
  },
  setChartFont(px) { charts.forEach(c => c.applyOptions({ layout: { fontSize: px } })); },
  setType, flash
};

// read-only helpers for automated tests
window.__tvc = { S, F: () => F, alertCommand: () => alertCommand(), charts: () => charts, showBars(n) { const L = S.candles.length; if (!L) return false; n = Math.max(20, Math.min(L, n | 0)); setAllRanges({ from: L - n, to: L - 1 + Math.max(3, Math.round(n * 0.06)) }); return true; }, toXY, fromXY, paneW, paneH, exportJSON, ts: () => ts(), series: () => series };
})();
