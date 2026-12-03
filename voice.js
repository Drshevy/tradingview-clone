/* Trading View Clone – Phase 3 voice copilot.
 * Two paths:
 *  1. Grok realtime voice (xAI Speech-to-Speech API) when the user saved an xAI API key in Settings.
 *     The key stays in this browser's localStorage; the page mints a short-lived client secret
 *     (POST /v1/realtime/client_secrets) and opens wss://api.x.ai/v1/realtime with it.
 *     Push-to-talk (manual turns), PCM16 24 kHz both ways, chart tools exposed as function tools.
 *  2. Fallback without a key: browser Web Speech API → the rule-based command box, spoken confirmations.
 * Nothing here ever produces market data; every number comes from the chart tools (live Binance). */
(function () {
'use strict';
const XAI = 'https://api.x.ai/v1', MODEL = 'grok-voice-latest', RATE = 24000;
const LSK = { key: 'tvc3_xai_key', lang: 'tvc3_voice_lang', voice: 'tvc3_voice_name', heOpt: 'tvc3_voice_he' };
function hebrewVoiceOn() { return ls.get(LSK.heOpt, '') === '1'; }
function migrateLang() {
  if (hebrewVoiceOn()) { if (ls.get(LSK.lang, '') !== 'he-IL') ls.set(LSK.lang, 'he-IL'); return; }
  const l = ls.get(LSK.lang, null);
  if (l !== 'en-US') ls.set(LSK.lang, 'en-US');
}
const ls = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_e) { return d; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (_e) { } } };
migrateLang();
const cfg = { WebSocket: window.WebSocket, fetch: (...a) => window.fetch(...a), maxToolRounds: 8 };
const AC = window.AudioContext || window.webkitAudioContext;
let unlockedCtx = null, primeP = null, primedStream = null, lastLevel = 0, levelPeak = 0, quietT = 0, stopLevel = null;

// ---------------------------------------------------------------- tools
const PT = (d) => ({ type: 'object', description: d, properties: { time: { type: 'string', description: 'ISO 8601 date-time or unix seconds as a string. Omit for the latest candle.' }, price: { type: 'number' } }, required: ['price'] });
const STYLE = { color: { type: 'string', description: 'Hex color like #ff9800 (optional)' } };
const obj = (props = {}, req = []) => ({ type: 'object', properties: props, required: req });
const tm = v => v == null || v === '' ? undefined : /^\d+(\.\d+)?$/.test(String(v)) ? +v : v;
const fixPt = p => p ? { time: tm(p.time), price: +p.price } : p;
const ANALYSIS_OPTS = obj({ draw: { type: 'boolean', description: 'Draw results on the chart (default true)' } });
const TOOLS = [
  ['askClarification', 'Show ONE short clarifying question (plus up to 4 short options) on screen when the request is ambiguous or misses a required detail (symbol, timeframe, drawing type, price). Then speak the same question in the user\'s language and wait for the answer. Do not act until answered.', obj({ question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, ['question']), (T, a) => { try { ui.caption({ bot: '❓ ' + a.question + (a.options && a.options.length ? '  [' + a.options.join(' / ') + ']' : '') }); } catch (_e) { } return { shown: true, next: 'Now say the question aloud and wait for the answer; do not call other tools yet.' }; }],
  ['getState', 'Current symbol, timeframe, last live price, indicators and drawing count. Call this before talking about the current price.', obj(), (T) => T.getState()],
  ['getCandles', 'Latest live OHLCV candles of the current chart (oldest first). Use for exact highs/lows/closes.', obj({ count: { type: 'integer', description: '1-200, default 50' } }), (T, a) => { const c = T.getCandles(Math.max(1, Math.min(200, a.count || 50))); return { columns: ['time_utc', 'open', 'high', 'low', 'close', 'volume'], candles: c.map(x => [new Date(x.time * 1000).toISOString().slice(0, 16), x.open, x.high, x.low, x.close, Math.round(x.volume)]) }; }],
  ['setSymbol', 'Switch the chart to a Binance symbol, e.g. BTCUSDT, ETHUSDT, SOLUSDT.', obj({ symbol: { type: 'string' } }, ['symbol']), (T, a) => T.setSymbol(a.symbol)],
  ['setTimeframe', 'Change the chart timeframe.', obj({ timeframe: { type: 'string', enum: ['1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W'] } }, ['timeframe']), (T, a) => T.setTimeframe(a.timeframe)],
  ['addIndicator', 'Add an indicator: rsi, macd, bb (Bollinger), vwap, vol, sma or ema with period 20/50/200.', obj({ name: { type: 'string' }, period: { type: 'integer' } }, ['name']), (T, a) => T.addIndicator(a.name, { period: a.period })],
  ['removeIndicator', 'Remove an indicator (same names as addIndicator).', obj({ name: { type: 'string' }, period: { type: 'integer' } }, ['name']), (T, a) => T.removeIndicator(a.name, { period: a.period })],
  ['drawHorizontal', 'Draw a horizontal line across the chart at a price.', obj(Object.assign({ price: { type: 'number' } }, STYLE), ['price']), (T, a) => T.drawHorizontal({ price: +a.price, color: a.color })],
  ['drawLine', 'Draw a trend line segment between two (time, price) points.', obj(Object.assign({ from: PT('start'), to: PT('end') }, STYLE), ['from', 'to']), (T, a) => T.drawLine({ from: fixPt(a.from), to: fixPt(a.to), color: a.color })],
  ['drawRay', 'Draw a ray from one point through another, extended to the right.', obj(Object.assign({ from: PT('start'), to: PT('through') }, STYLE), ['from', 'to']), (T, a) => T.drawRay({ from: fixPt(a.from), to: fixPt(a.to), color: a.color })],
  ['drawRect', 'Draw a rectangle / zone between two corners.', obj(Object.assign({ from: PT('corner 1'), to: PT('corner 2') }, STYLE), ['from', 'to']), (T, a) => T.drawRect({ from: fixPt(a.from), to: fixPt(a.to), color: a.color })],
  ['drawFib', 'Draw a Fibonacci retracement (פיבונאצ\'י). Call it with NO arguments unless the user names exact points: it then anchors automatically on the most recent significant swing.', obj({ from: PT('swing start (optional)'), to: PT('swing end (optional)') }), (T, a) => T.drawFib(a.from && a.to ? { from: fixPt(a.from), to: fixPt(a.to) } : {})],
  ['drawText', 'Write a short text note on the chart.', obj(Object.assign({ text: { type: 'string' }, price: { type: 'number' }, time: { type: 'string' } }, STYLE), ['text', 'price']), (T, a) => T.drawText({ text: a.text, price: +a.price, time: tm(a.time), color: a.color })],
  ['drawVertical', 'Draw a vertical line at a time.', obj({ time: { type: 'string' } }, ['time']), (T, a) => T.drawVertical({ time: tm(a.time) })],
  ['listDrawings', 'List drawings on the chart (id, type, points, source user/ai).', obj({ source: { type: 'string', enum: ['user', 'ai'] } }), (T, a) => T.listDrawings(a.source ? { source: a.source } : {}).slice(-40).map(d => ({ id: d.id, type: d.type, source: d.source, group: d.group, pts: d.pts, text: d.text }))],
  ['removeDrawing', 'Remove one drawing by id.', obj({ id: { type: 'string' } }, ['id']), (T, a) => T.removeDrawing(a.id)],
  ['clearDrawings', 'Clear drawings. source "ai" removes only AI drawings (default). Only use "all" when the user explicitly asks to delete their own drawings too.', obj({ source: { type: 'string', enum: ['ai', 'user', 'all'] } }), (T, a) => T.clearDrawings(a.source === 'all' ? {} : { source: a.source || 'ai' })],
  ['undo', 'Undo the last drawing change.', obj(), (T) => T.undo()],
  ['redo', 'Redo.', obj(), (T) => T.redo()],
  ['analyzeAll', 'Full technical analysis of the current chart (support/resistance, trendlines, channels, patterns, Elliott proposal) on live candles; draws it and returns findings.', ANALYSIS_OPTS, (T, a) => T.analyzeAll(a)],
  ['findSupportResistance', 'Find support and resistance zones on live candles and draw them.', ANALYSIS_OPTS, (T, a) => T.findSupportResistance(a)],
  ['findTrendlines', 'Find valid trendlines and draw them.', ANALYSIS_OPTS, (T, a) => T.findTrendlines(a)],
  ['findChannels', 'Find parallel price channels and draw them.', ANALYSIS_OPTS, (T, a) => T.findChannels(a)],
  ['findPatterns', 'Detect chart patterns (triangles, double tops/bottoms, head & shoulders, wedges, flags, rectangles) with confidence, target and invalidation.', ANALYSIS_OPTS, (T, a) => T.findPatterns(a)],
  ['elliottWave', 'Propose an Elliott wave count (impulse or ABC) obeying the hard rules, with invalidation level. Always call it a proposal.', ANALYSIS_OPTS, (T, a) => T.elliottWave(a)],
  ['highlightFinding', 'Highlight one analysis finding on the chart by its group id (e.g. "sr:0", "pat:1", "ew:primary") from the analysis results. Calling it again with the same id removes the highlight.', obj({ group: { type: 'string' } }, ['group']), (T, a) => T.highlightFinding(a.group)],
  ['clearAnalysis', 'Remove analysis drawings and findings; optional kind sr, tl, ch, pat or ew.', obj({ kind: { type: 'string', enum: ['sr', 'tl', 'ch', 'pat', 'ew'] } }), (T, a) => T.clearAnalysis(a.kind ? { kind: a.kind } : {})]
];
const toolSchemas = () => TOOLS.map(([name, description, parameters]) => ({ type: 'function', name, description, parameters }));

// keep tool results small: the model gets numbers it needs, not whole objects
const r2 = v => v == null ? v : Math.abs(v) >= 100 ? Math.round(v * 100) / 100 : +(+v).toPrecision(6);
function compactKind(k, o) {
  if (!o) return o;
  if (k === 'sr') return { nearestResistance: o.nearestResistance && [r2(o.nearestResistance.low), r2(o.nearestResistance.high)], nearestSupport: o.nearestSupport && [r2(o.nearestSupport.low), r2(o.nearestSupport.high)], levels: o.levels.map((l, i) => ({ group: 'sr:' + i, type: l.type, low: r2(l.low), high: r2(l.high), strength: l.strength, touches: l.touches })) };
  if (k === 'trendlines') return o.lines.map((l, i) => ({ group: 'tl:' + i, type: l.type, priceNow: r2(l.priceNow), touches: l.touches, score: l.score }));
  if (k === 'channels') return o.channels.map((c, i) => ({ group: 'ch:' + i, direction: c.direction, lowerNow: r2(c.lowerNow), upperNow: r2(c.upperNow), score: c.score }));
  if (k === 'patterns') return o.patterns.map((p, i) => ({ group: 'pat:' + i, type: p.name.en, status: p.status, confidence: p.confidence, target: r2(p.target), invalidation: r2(p.invalidation) }));
  if (k === 'elliott') { const e = (x, g) => x && { group: g, kind: x.kind, direction: x.direction, complete: x.complete, score: x.score, waves: x.waves.map(w => `${w.label}@${r2(w.p)}`).join(' '), invalidation: r2(x.invalidation.price), next: x.next && x.next.en }; return { label: 'PROPOSAL', primary: e(o.primary, 'ew:primary'), alternate: e(o.alternate, 'ew:alt') }; }
  return o;
}
function compactResult(name, r) {
  if (r && r.summary && r.result && r.symbol) {
    const base = { symbol: r.symbol, timeframe: r.timeframe, price: r2(r.price), drawn: r.drawn, summary: r.summary.en };
    const map = { findSupportResistance: 'sr', findTrendlines: 'trendlines', findChannels: 'channels', findPatterns: 'patterns', elliottWave: 'elliott' };
    if (map[name]) base[map[name]] = compactKind(map[name], r.result);
    else for (const k of ['sr', 'trendlines', 'channels', 'patterns', 'elliott']) base[k] = compactKind(k, r.result[k]);
    return base;
  }
  return r === undefined ? true : r;
}
async function runTool(name, argsJson) {
  const T = window.chartTools, def = TOOLS.find(t => t[0] === name);
  if (!T) return { ok: false, error: 'chart not ready' };
  if (!def) return { ok: false, error: `unknown tool ${name}` };
  let args = {};
  try { args = argsJson ? (typeof argsJson === 'string' ? JSON.parse(argsJson) : argsJson) : {}; } catch (_e) { return { ok: false, error: 'arguments were not valid JSON' }; }
  try { const r = await def[3](T, args || {}); return { ok: true, result: compactResult(name, r) }; }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

// ---------------------------------------------------------------- instructions
function instructions(lang) {
  return [
    '# Role',
    'You are Grok, the voice charting copilot inside the user\'s personal crypto charting web app. The chart shows LIVE Binance candles. You control it only through the provided tools; their effects appear on the user\'s screen immediately.',
    '# Language and style',
    lang === 'he' ? 'The user speaks Hebrew almost all the time (trading vocabulary, sometimes mixed with English words and tickers). Speech recognition may garble Hebrew words: interpret by meaning and phonetics, never ask them to repeat if the intent is guessable. Reply in Hebrew unless the user clearly spoke English.' : 'The user speaks English. Reply in English. Voice commands are English-only unless they turn on Hebrew voice in Settings → Advanced.',
    'Keep spoken answers short: one or two sentences. Round prices sensibly (e.g. "about 59,600"). Do not read long lists aloud; mention the one to three most important findings.',
    '# English voice commands → action (always call the tool, then confirm briefly)',
    '- "show me where bitcoin might stop" / "key levels" / "where could it bounce" → setSymbol if needed + findSupportResistance.',
    '- "what\'s the situation on ethereum" / "how is bitcoin looking" / "status" → setSymbol if needed + analyzeAll, then summarise in one or two sentences.',
    '- "where is it heading" / "trendlines" → findTrendlines. "zoom out to daily" → setTimeframe 1D. "zoom out" alone → one timeframe wider (1m 5m 15m 30m 1h 4h 1D 1W), "zoom in" → one narrower.',
    '- "draw fibonacci" / "fib" → drawFib with no arguments (auto swing). "add RSI" / "MACD" / "Bollinger" / "moving average" → addIndicator. "clear" → ask whether to clear everything or only AI drawings if they were vague.',
    '- If the request is ambiguous ("draw something", "put that levels thing on", "change the timeframe", "switch coin"), call askClarification with ONE short English question, speak it, and wait. Next utterance fills the slot ("the second one", "4 hours", "65000"). "cancel" / "never mind" drops it.',
    '# Hebrew trading vocabulary (typed commands, or when Hebrew voice is enabled)',
    '- פיבונאצ\'י / פיבונצי / פיבו / fib / רטרייסמנט → drawFib with no arguments (auto swing).',
    '- קו מגמה / קווי מגמה / טרנד → findTrendlines. תמיכה / התנגדות / תמיכות והתנגדויות / רמות → findSupportResistance. תעלה → findChannels. תבנית / תבניות → findPatterns. אליוט / גלים → elliottWave. נתח / ניתוח / תנתח את הגרף → analyzeAll.',
    '- אינדיקטורים: RSI = אר אס איי; MACD = מקד / מאקד; בולינגר = bb (addIndicator bollinger); ממוצע נע = SMA/EMA (addIndicator with the period); נפח = volume; VWAP = ויוואפ.',
    '- הוסף / תוסיף / הצג / תראה = add; הסר / תסיר / תכבה = remove; נקה / תמחק = clear; בטל = undo; שחזר = redo.',
    '- Coins: ביטקוין=BTC, אתריום=ETH, סולנה=SOL, ריפל=XRP, דוגי=DOGE, קרדנו=ADA, ביננס=BNB, לייטקוין=LTC, לינק=LINK, טון=TON. Timeframes: דקה=1m, חמש דקות=5m, רבע שעה=15m, חצי שעה=30m, שעה=1h, ארבע שעות=4h, יומי=1D, שבועי=1W.',
    '- Hebrew number words are numbers (שישים אלף = 60000, חמישים = 50).',
    '# Understand intent, ask when unsure',
    '- The user talks loosely and conversationally. Work out the INTENT, not the keywords, and act through tools without making them repeat themselves. In the default English voice mode, ask and answer in English. Only use Hebrew if the session language is Hebrew.',
    '- Examples: "show me where bitcoin might stop" → setSymbol BTCUSDT + findSupportResistance. "what\'s the situation on ethereum" → setSymbol ETHUSDT + analyzeAll, then summarise in one or two sentences. "where is it heading" → findTrendlines. "zoom out to daily" → setTimeframe 1D; "zoom out" alone → one timeframe wider (1m 5m 15m 30m 1h 4h 1D 1W order), "zoom in" → one narrower.',
    '- If the request is ambiguous or misses a REQUIRED detail (which coin, which timeframe, which drawing type, which price), do not guess and do not fail silently: call askClarification with ONE short question (with up to 4 short options) in the session language, speak that same question, and wait. Example: "put that levels thing on" → ask "Do you mean Fibonacci or support/resistance?"; "draw something" → ask what to draw; "change the timeframe" → ask which timeframe; "clear it" → ask whether to clear everything or only AI drawings.',
    '- The next user utterance fills the answer ("the second one", "4 hours", "65000"): then execute immediately. "cancel"/"never mind" means drop it. Ask at most one question at a time; never ask when the missing detail has a sensible default (current symbol/timeframe).',
    '# Tools',
    '- Always use tools to act on the chart. Never say you did something unless a tool call succeeded; if a tool returns ok:false, say so briefly.',
    '- Never invent or guess prices, levels, indicator values or patterns. Read them first with getState, getCandles or the analysis tools (findSupportResistance, findTrendlines, findChannels, findPatterns, elliottWave, analyzeAll).',
    '- Symbols are Binance pairs (BTCUSDT, ETHUSDT...). Hebrew names: ביטקוין=BTC, אתריום=ETH, סולנה=SOL, ריפל=XRP. Timeframes: 1m 5m 15m 30m 1h 4h 1D 1W.',
    '- Elliott counts are proposals: always call them a proposal and give the invalidation level.',
    '- Pattern confidence measures geometric fit, not probability of success.',
    '- To point at a finding use highlightFinding with its group id from the analysis result.',
    '- Your drawings are tagged AI. Only delete the user\'s own drawings if they explicitly ask.',
    '# Limits',
    'You cannot place trades, see news, or see the screen image; you only know what tools return. This is not financial advice; if asked for a trade call, describe levels and scenarios instead.'
  ].join('\n');
}

// ---------------------------------------------------------------- audio helpers
const b64FromBytes = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const bytesFromB64 = b => { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
function floatToPcm16(f32, inRate) {
  const ratio = inRate / RATE, n = Math.floor(f32.length / ratio), out = new Int16Array(n);
  for (let i = 0; i < n; i++) { const x = f32[Math.min(f32.length - 1, Math.floor(i * ratio))]; out[i] = Math.max(-32768, Math.min(32767, Math.round(x * 32767))); }
  return out;
}
const WORKLET = `class P extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('tvc-mic',P);`;
function unlockAudio() {
  if (!AC) return null;
  try {
    if (!unlockedCtx || unlockedCtx.state === 'closed') {
      try { unlockedCtx = new AC({ sampleRate: RATE }); } catch (_e) { unlockedCtx = new AC(); }
    }
    if (unlockedCtx.state === 'suspended') unlockedCtx.resume();
    // a one-sample silent buffer is what actually unlocks iOS audio inside the tap
    const buf = unlockedCtx.createBuffer(1, 1, unlockedCtx.sampleRate || 44100);
    const src = unlockedCtx.createBufferSource(); src.buffer = buf; src.connect(unlockedCtx.destination); src.start(0);
  } catch (_e) { }
  try { if (typeof grok !== 'undefined' && grok && grok.player) grok.player.ensure(); } catch (_e) { }
  return unlockedCtx;
}
function getMicStream() {
  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) {
    const err = new Error(failMsg('nosupport')); err.code = 'nosupport'; return Promise.reject(err);
  }
  return md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }).catch(() => md.getUserMedia({ audio: true })).catch(e => {
    const name = String((e && (e.name || e.message)) || '');
    const code = /NotAllowed|Permission|Denied|security/i.test(name) ? 'permission' : 'capture';
    const err = new Error(failMsg(code)); err.code = code; err.cause = e; throw err;
  });
}
function primeMic() {
  if (primedStream && primedStream.getTracks().some(t => t.readyState === 'live')) return Promise.resolve(primedStream);
  if (primeP) return primeP;
  primeP = getMicStream().then(s => { primedStream = s; return s; }).catch(e => { primeP = null; throw e; });
  return primeP;
}
function setMicLevel(rms) {
  lastLevel = rms;
  if (rms > levelPeak) levelPeak = rms;
  const pct = Math.min(100, Math.round(Math.sqrt(Math.max(0, rms)) * 260));
  const nodes = document.querySelectorAll('.micLevel > i, #vlevel > i');
  for (let i = 0; i < nodes.length; i++) nodes[i].style.width = pct + '%';
  const bar = document.getElementById('vlevel');
  if (bar) { if (pct < 6) bar.classList.add('quiet'); else bar.classList.remove('quiet'); }
}
function beginListenLevels() {
  levelPeak = 0; lastLevel = 0;
  const nodes = document.querySelectorAll('.micLevel > i, #vlevel > i');
  for (let i = 0; i < nodes.length; i++) nodes[i].style.width = '0';
  clearTimeout(quietT);
  quietT = setTimeout(() => {
    if (levelPeak < 0.012) {
      const el = document.getElementById('vtools');
      if (el) el.textContent = failMsg('nolevel');
    }
  }, 2800);
}
function hideMicLevel() {
  clearTimeout(quietT);
  const nodes = document.querySelectorAll('.micLevel > i, #vlevel > i');
  for (let i = 0; i < nodes.length; i++) nodes[i].style.width = '0';
  const bar = document.getElementById('vlevel'); if (bar) bar.classList.remove('quiet');
}
function attachLevelMeter(stream) {
  const ctx = unlockAudio();
  if (!ctx || !stream) return null;
  try {
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser(); an.fftSize = 256;
    src.connect(an);
    const silent = ctx.createGain(); silent.gain.value = 0; an.connect(silent); silent.connect(ctx.destination);
    const t = setInterval(() => {
      const a = new Uint8Array(an.fftSize);
      try { an.getByteTimeDomainData(a); } catch (_e) { return; }
      let sum = 0; for (let i = 0; i < a.length; i++) { const v = (a[i] - 128) / 128; sum += v * v; }
      setMicLevel(Math.sqrt(sum / a.length));
    }, 80);
    return () => { clearInterval(t); try { src.disconnect(); an.disconnect(); silent.disconnect(); } catch (_e) { } hideMicLevel(); };
  } catch (_e) { return null; }
}
function releasePrimed() {
  primeP = null;
  if (primedStream) { try { primedStream.getTracks().forEach(t => t.stop()); } catch (_e) { } primedStream = null; }
}
class Mic {
  constructor(onChunk, onLevel) { this.onChunk = onChunk; this.onLevel = onLevel || null; this.ctx = null; this.stream = null; this.node = null; this.proc = null; this.src = null; this.analyser = null; this.silent = null; this.buf = []; this.len = 0; this._ownsCtx = false; this._ownsStream = false; this.fallback = false; }
  async start(pre) {
    pre = pre || {};
    this.stream = pre.stream || (primedStream && primedStream.getTracks().some(t => t.readyState === 'live') ? primedStream : null);
    if (!this.stream) this.stream = await getMicStream();
    this._ownsStream = this.stream !== primedStream && this.stream !== (pre.stream || null);
    const shared = pre.ctx || unlockedCtx;
    if (shared && shared.state !== 'closed') {
      this.ctx = shared; this._ownsCtx = false;
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } else {
      try { this.ctx = new AC({ sampleRate: RATE }); } catch (_e) { this.ctx = new AC(); }
      this._ownsCtx = true;
      if (this.ctx.state === 'suspended') await this.ctx.resume();
    }
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 256;
    this.src.connect(this.analyser);
    this._lv = setInterval(() => {
      if (!this.analyser) return;
      const a = new Uint8Array(this.analyser.fftSize);
      try { this.analyser.getByteTimeDomainData(a); } catch (_e) { return; }
      let sum = 0; for (let i = 0; i < a.length; i++) { const v = (a[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / a.length);
      if (this.onLevel) this.onLevel(rms); else setMicLevel(rms);
    }, 80);
    let workletOk = false;
    if (this.ctx.audioWorklet && this.ctx.audioWorklet.addModule) {
      try {
        await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
        this.node = new AudioWorkletNode(this.ctx, 'tvc-mic');
        this.node.port.onmessage = e => { if (!this.ctx) return; this.buf.push(e.data); this.len += e.data.length; if (this.len >= this.ctx.sampleRate * 0.1) this.flush(); };
        this.analyser.connect(this.node);
        this.silent = this.ctx.createGain(); this.silent.gain.value = 0; this.node.connect(this.silent); this.silent.connect(this.ctx.destination);
        workletOk = true;
      } catch (_e) { workletOk = false; }
    }
    if (!workletOk) {
      if (!this.ctx.createScriptProcessor) throw new Error(failMsg('capture'));
      this.fallback = true;
      const proc = this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = ev => {
        if (!this.ctx) return;
        const d = ev.inputBuffer.getChannelData(0);
        this.buf.push(new Float32Array(d)); this.len += d.length;
        if (this.len >= this.ctx.sampleRate * 0.1) this.flush();
      };
      this.analyser.connect(proc);
      this.silent = this.ctx.createGain(); this.silent.gain.value = 0; proc.connect(this.silent); this.silent.connect(this.ctx.destination);
    }
  }
  flush() { if (!this.len || !this.ctx) return; const f = new Float32Array(this.len); let o = 0; for (const b of this.buf) { f.set(b, o); o += b.length; } this.buf = []; this.len = 0; this.onChunk(floatToPcm16(f, this.ctx.sampleRate)); }
  stop() {
    clearInterval(this._lv);
    try { this.flush(); } catch (_e) { }
    try { if (this.proc) { this.proc.onaudioprocess = null; this.proc.disconnect(); } } catch (_e) { }
    try { if (this.node) { this.node.port.onmessage = null; this.node.disconnect(); } } catch (_e) { }
    try { if (this.analyser) this.analyser.disconnect(); } catch (_e) { }
    try { if (this.src) this.src.disconnect(); } catch (_e) { }
    try { if (this.silent) this.silent.disconnect(); } catch (_e) { }
    if (this._ownsStream && this.stream) try { this.stream.getTracks().forEach(t => t.stop()); } catch (_e) { }
    if (this._ownsCtx && this.ctx) this.ctx.close().catch(() => { });
    this.ctx = this.stream = this.node = this.proc = this.src = this.analyser = this.silent = null; this.buf = []; this.len = 0;
  }
}
class Player {
  constructor() { this.ctx = null; this.t = 0; this.srcs = new Set(); this.onIdle = null; }
  ensure() { if (!this.ctx) { try { this.ctx = new AC({ sampleRate: RATE }); } catch (_e) { this.ctx = new AC(); } } if (this.ctx.state === 'suspended') this.ctx.resume(); return this.ctx; }
  push(b64) {
    const ctx = this.ensure(), u8 = bytesFromB64(b64), pcm = new Int16Array(u8.buffer, 0, u8.length >> 1); if (!pcm.length) return;
    const buf = ctx.createBuffer(1, pcm.length, RATE), ch = buf.getChannelData(0); for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination);
    this.t = Math.max(this.t, ctx.currentTime + 0.03); s.start(this.t); this.t += buf.duration;
    this.srcs.add(s); s.onended = () => { this.srcs.delete(s); if (!this.srcs.size && this.onIdle) this.onIdle(); };
  }
  get playing() { return this.srcs.size > 0; }
  stop() { for (const s of this.srcs) { try { s.onended = null; s.stop(); } catch (_e) { } } this.srcs.clear(); this.t = 0; }
}

// ---------------------------------------------------------------- Grok realtime session
class GrokVoice {
  constructor(ui) { this.ui = ui; this.ws = null; this.ready = null; this.state = 'idle'; this.calls = []; this.rounds = 0; this.respActive = false; this.player = new Player(); this.player.onIdle = () => { if (this.state === 'speaking' && !this.respActive) this.set('idle'); }; this.mic = null; this.sent = 0; this.userText = ''; this.botText = ''; this.log = []; }
  set(s, extra) { this.state = s; this.ui.state(s, extra); }
  async token(key) {
    const r = await cfg.fetch(XAI + '/realtime/client_secrets', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify({ expires_after: { seconds: 300 } }) });
    if (!r.ok) { const t = await r.text().catch(() => ''); throw new Error(r.status === 401 || r.status === 403 || (r.status === 400 && /api key/i.test(t)) ? 'xAI rejected the API key (check it in Settings)' : `xAI token request failed (${r.status}) ${t.slice(0, 120)}`); }
    const j = await r.json(); if (!j.value) throw new Error('xAI returned no client secret'); return j.value;
  }
  connect() {
    if (this.ready) return this.ready;
    const key = ls.get(LSK.key, ''); if (!key) return Promise.reject(new Error('No xAI key'));
    this.set('connecting');
    this.ready = (async () => {
      const secret = await this.token(key);
      const ws = new cfg.WebSocket(`wss://api.x.ai/v1/realtime?model=${MODEL}`, ['xai-client-secret.' + secret]);
      this.ws = ws;
      await new Promise((res, rej) => {
        const to = setTimeout(() => rej(new Error('Timed out connecting to Grok voice')), 15000);
        ws.onopen = () => { clearTimeout(to); res(); };
        ws.onerror = () => { clearTimeout(to); rej(new Error('Could not connect to Grok voice')); };
      });
      ws.onmessage = e => { if (typeof e.data === 'string') { try { this.handle(JSON.parse(e.data)); } catch (err) { console.warn('voice event', err); } } };
      ws.onclose = () => { this.ws = null; this.ready = null; if (this.state !== 'error') this.set('idle'); };
      ws.onerror = () => { };
      const lang = ls.get(LSK.lang, 'en-US'), hint = lang === 'he-IL' ? 'he' : 'en';
      const transcription = { model: 'grok-transcribe' }; if (hint) transcription.language_hint = hint;
      this.send({ type: 'session.update', session: { voice: ls.get(LSK.voice, 'eve') || 'eve', instructions: instructions(hint), turn_detection: { type: null }, audio: { input: { format: { type: 'audio/pcm', rate: RATE }, transcription }, output: { format: { type: 'audio/pcm', rate: RATE } } }, tools: toolSchemas() } });
      return ws;
    })().catch(e => { this.ready = null; this.ws = null; throw e; });
    return this.ready;
  }
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  close() { this.stopMic(); if (this.ws) try { this.ws.close(); } catch (_e) { } this.ws = null; this.ready = null; }
  bargeIn() { if (this.player.playing) this.player.stop(); if (this.respActive) this.send({ type: 'response.cancel' }); }
  async startTalk() {
    this.bargeIn(); this.userText = ''; this.botText = ''; this.sent = 0; const pending = this._pending = [];
    clearTimeout(this._micOff); this.capturing = true;
    const conn = this.connect();
    if (!this.mic) {
      // the mic stays warm for 30 s after a turn so the next press records instantly
      this.mic = new Mic(pcm => { if (!this.capturing) return; this.sent += pcm.length; const msg = { type: 'input_audio_buffer.append', audio: b64FromBytes(new Uint8Array(pcm.buffer)) }; if (this.ws && this.ws.readyState === 1) { while (this._pending.length) this.send(this._pending.shift()); this.send(msg); } else this._pending.push(msg); }, setMicLevel);
      this.set('connecting');
      try {
        const stream = await primeMic().catch(e => { throw e; });
        await this.mic.start({ stream: stream, ctx: unlockedCtx });
      } catch (e) { this.stopMic(); this.capturing = false; showFail(e.code || 'capture'); throw e; }
    }
    beginListenLevels();
    if (this.capturing) this.set('listening');
    try { await conn; while (pending.length) this.send(pending.shift()); }
    catch (e) { this.capturing = false; this.set('error', e.message); throw e; }
  }
  stopMic() { clearTimeout(this._micOff); hideMicLevel(); if (this.mic) { this.mic.stop(); this.mic = null; } }
  async stopTalk() {
    if (this.mic) { try { this.mic.flush(); } catch (_e) { } } this.capturing = false;
    clearTimeout(this._micOff); this._micOff = setTimeout(() => { this.stopMic(); releasePrimed(); }, 30000);
    try { await this.ready; } catch (_e) { return; }
    while (this._pending && this._pending.length) this.send(this._pending.shift());
    hideMicLevel();
    if (this.sent < RATE * 0.25) { this.send({ type: 'input_audio_buffer.clear' }); showFail(levelPeak < 0.012 ? 'nolevel' : 'tooshort'); return; }
    this.rounds = 0; this.send({ type: 'input_audio_buffer.commit' }); this.send({ type: 'response.create' }); this.set('thinking');
  }
  async ask(text) {
    this.bargeIn(); await this.connect(); this.userText = text; this.botText = ''; this.ui.caption({ user: text });
    this.rounds = 0; this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }); this.send({ type: 'response.create' }); this.set('thinking');
  }
  async handle(ev) {
    this.log.push(ev.type); if (this.log.length > 300) this.log.shift();
    switch (ev.type) {
      case 'error': console.warn('Grok voice error', ev.error || ev); this.ui.caption({ error: (ev.error && ev.error.message) || 'Grok voice error' }); if (!this.respActive) this.set('idle'); break;
      case 'conversation.item.input_audio_transcription.updated': case 'conversation.item.input_audio_transcription.completed': this.userText = ev.transcript || this.userText; this.ui.caption({ user: this.userText }); break;
      case 'response.created': this.respActive = true; this.calls = []; break;
      case 'response.output_audio.delta': case 'response.audio.delta': if (this.state !== 'listening') { this.player.push(ev.delta); if (this.state !== 'speaking') this.set('speaking'); } break;
      case 'response.output_audio_transcript.delta': case 'response.output_text.delta': this.botText += ev.delta || ''; this.ui.caption({ bot: this.botText }); break;
      case 'response.function_call_arguments.done': {
        if (this.calls.some(c => c.call_id === ev.call_id)) break;
        this.ui.caption({ tool: ev.name }); this.set('thinking');
        const prev = this.calls.length ? this.calls[this.calls.length - 1].p : Promise.resolve();
        const p = prev.then(() => runTool(ev.name, ev.arguments)); // run in order: setSymbol before analyze
        this.calls.push({ call_id: ev.call_id, name: ev.name, p });
        if (this.onToolCall) this.onToolCall(ev.name, ev.arguments);
        break;
      }
      case 'response.done': {
        this.respActive = false;
        const calls = this.calls; this.calls = [];
        if (calls.length) {
          const outs = await Promise.all(calls.map(c => c.p));
          calls.forEach((c, i) => this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: c.call_id, output: JSON.stringify(outs[i]) } }));
          if (++this.rounds <= cfg.maxToolRounds) { this.send({ type: 'response.create' }); this.set('thinking'); } else this.set('idle', 'Stopped after too many tool steps');
        } else if (!this.player.playing && this.state !== 'listening') this.set('idle');
        break;
      }
    }
  }
}

// ---------------------------------------------------------------- Web Speech fallback
const SR = () => window.SpeechRecognition || window.webkitSpeechRecognition;
const hasHeb = s => /[\u0590-\u05FF]/.test(s);
function speak(text, lang, onend) {
  if (!window.speechSynthesis || !text) { if (onend) onend(); return; }
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = lang; const v = speechSynthesis.getVoices().find(v => v.lang && v.lang.toLowerCase().startsWith(lang.slice(0, 2))); if (v) u.voice = v; u.rate = 1.05; if (onend) { let fired = false; const f = () => { if (!fired) { fired = true; onend(); } }; u.onend = f; u.onerror = f; setTimeout(f, Math.max(4000, text.length * 120)); } speechSynthesis.speak(u); } catch (_e) { if (onend) onend(); }
}
const HE_ACT = { setSymbol: x => 'עברתי ל-' + x, setTimeframe: x => 'טווח זמן ' + x, addIndicator: x => '+ ' + x, removeIndicator: x => '− ' + x, drawFib: () => 'שורטט פיבונאצ\'י על התנודה האחרונה', clearDrawings: () => 'השרטוטים נוקו', undo: () => 'בוטל', redo: () => 'שוחזר', snapshot: () => 'צילום נשמר', drawHorizontal: () => 'קו אופקי נוסף', findSupportResistance: () => 'נותחו תמיכות והתנגדויות', findTrendlines: () => 'נמצאו קווי מגמה', findChannels: () => 'נמצאו תעלות', findPatterns: () => 'נבדקו תבניות', elliottWave: () => 'הצעת אליוט', analyzeAll: () => 'ניתוח מלא בוצע' };
function heMessage(r, fallback) {
  if (!r || !r.results || !r.results.length) return fallback;
  return r.results.map(x => { const fn = x.action && x.action.fn; if (!x.ok) return fn === 'unknown' ? 'לא הבנתי: «' + x.action.args[0] + '»' : 'נכשל: ' + (x.error || fn); const f = HE_ACT[fn] || HE_ACT[String(fn).split(':')[0]]; return f ? f(typeof x.result === 'string' ? x.result : '') : 'בוצע'; }).join(' · ');
}
function spokenReply(text, r) {
  const he = uiLang() === 'he';
  if (!r || !r.ok) return he ? ((r && r.results && r.results.some(x => x.ok)) ? 'חלק מהפקודה בוצע' : 'לא הבנתי את הפקודה') : 'Sorry, I did not understand that.';
  const an = (r.results || []).map(x => x.result).filter(x => x && x.summary);
  if (an.length) { const s = an[an.length - 1].summary[he ? 'he' : 'en'] || ''; return s.split(/(?<=\.)\s/).slice(0, 3).join(' ').replace(/^[A-Z0-9]+ [0-9A-Za-z]+:\s*/, '').replace(/(\d{1,3}(?:,\d{3})+)\.\d+/g, '$1'); }
  return he ? 'בוצע' : 'Done. ' + (r.message || '');
}

function uiLang() { return hebrewVoiceOn() || ls.get(LSK.lang, 'en-US') === 'he-IL' ? 'he' : 'en'; }
function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function isTouch() { return (navigator.maxTouchPoints && navigator.maxTouchPoints > 0) || /Mobi|Android|iPhone|iPad|iPod/.test(navigator.userAgent); }
function isFirefox() { return /Firefox\//.test(navigator.userAgent) && !/Seamonkey/i.test(navigator.userAgent); }
function inAppBrowser() { return /FBAN|FBAV|FB_IAB|Instagram|Line\/|WhatsApp|Telegram|Twitter|X\/|Snapchat|TikTok|musical_ly|Pinterest|LinkedInApp|GSA\/|DuckDuckGo|Gmail|Messenger|; wv\)|; wv |WebView/.test(navigator.userAgent); }
const FAIL = {
  nosupport: {
    he: 'זיהוי דיבור לא נתמך בדפדפן הזה. באייפון פתחו את האתר ב-Safari (לא מתוך WhatsApp, Telegram או רשתות חברתיות). אפשר להוסיף מפתח xAI בהגדרות (גלגל שיניים) או להקליד פקודה בתיבה.',
    en: 'Speech recognition is not supported in this browser. On iPhone, open the site in Safari (not inside WhatsApp, Telegram, or another app). You can add an xAI key in Settings (gear) or type a command in the box.'
  },
  permission: {
    he: 'אין הרשאה למיקרופון. באייפון: פתחו הגדרות, אחר כך Safari, אחר כך מיקרופון, ואשרו גישה. חזרו לאתר והקישו שוב. או הקלידו פקודה בתיבה.',
    en: 'Microphone permission denied. On iPhone: Settings, then Safari, then Microphone, and allow access. Come back and tap the mic again, or type in the box.'
  },
  nospeech: {
    he: 'לא שמעתי דבר. הקישו על המיקרופון ודברו, והקישו שוב לשליחה — או הקלידו בתיבה.',
    en: 'I did not hear anything. Tap the mic, speak, and tap again to send — or type in the box.'
  },
  nolevel: {
    he: 'המיקרופון לא קולט קול. באייפון: פתחו הגדרות, אחר כך Safari, אחר כך מיקרופון, ואשרו גישה. אם אתם בתוך WhatsApp או X, פתחו את האתר ב-Safari.',
    en: 'The microphone is not picking up sound. On iPhone: Settings, then Safari, then Microphone, and allow access. If you are inside WhatsApp or X, open the site in Safari.'
  },
  tooshort: {
    he: 'ההקלטה קצרה מדי. הקישו על המיקרופון, דברו, והקישו שוב לשליחה.',
    en: 'That was too short. Tap the mic, speak, and tap again to send.'
  },
  notunderstood: {
    he: 'לא הבנתי. נסו שוב, או הקלידו את הפקודה בתיבה.',
    en: 'I did not understand. Try again, or type the command in the box.'
  },
  iossr: {
    he: 'המיקרופון קלט קול, אבל זיהוי הדיבור של Safari לא פיענח אותו. באייפון עדיף להוסיף מפתח xAI בהגדרות (גלגל שיניים) — אז האפליקציה שומעת אתכם ישירות. או הקלידו פקודה בתיבה.',
    en: 'The mic picked up sound, but Safari speech recognition did not transcribe it. On iPhone, add an xAI key in Settings (gear) so the app hears you directly. Or type a command in the box.'
  },
  network: {
    he: 'שירות זיהוי הדיבור לא זמין כרגע (שגיאת רשת). נסו שוב, או הקלידו בתיבה.',
    en: 'The speech recognition service is unavailable (network error). Try again, or type in the box.'
  },
  capture: {
    he: 'לא ניתן לגשת למיקרופון. בדקו את הגדרות המכשיר, או הקלידו בתיבה.',
    en: 'Cannot access the microphone. Check the device settings, or type in the box.'
  },
  sr: {
    he: 'זיהוי הדיבור נכשל',
    en: 'Speech recognition failed'
  }
};
function failMsg(code, extra) {
  const lang = uiLang();
  let pack = FAIL[code] || FAIL.sr;
  if (code === 'nosupport') {
    if (inAppBrowser()) pack = {
      he: 'זיהוי דיבור לא עובד מתוך WhatsApp, X או אפליקציה אחרת. באייפון לחצו על Share ואז «פתח ב-Safari». אפשר גם להוסיף מפתח xAI בהגדרות או להקליד פקודה בתיבה.',
      en: 'Speech recognition does not work inside WhatsApp, X, or another in-app browser. On iPhone, tap Share and Open in Safari. You can also add an xAI key in Settings or type a command in the box.'
    };
    else if (isFirefox()) pack = {
      he: 'פיירפוקס לא תומך בזיהוי דיבור בדפדפן. השתמשו ב-Chrome או Safari, הוסיפו מפתח xAI בהגדרות, או הקלידו בתיבה.',
      en: 'Firefox has no built-in speech recognition. Use Chrome or Safari, add an xAI key in Settings, or type in the box.'
    };
  }
  let t = pack[lang] || pack.he;
  if (extra && (code === 'sr')) t += ': ' + extra;
  return t;
}
function showFail(code, extra) {
  const t = failMsg(code, extra);
  ui.state('error', t);
  return t;
}
function labels() {
  return uiLang() === 'he' ? {
    idle: 'הקישו או החזיקו כדי לדבר',
    connecting: 'מתחבר ל-Grok…',
    listening: 'מאזין… הקישו שוב לשליחה',
    thinking: 'חושב…',
    speaking: 'מדבר… הקישו כדי להפסיק',
    error: 'שגיאת קול'
  } : {
    idle: 'Hold to talk (or hold Space)',
    connecting: 'Connecting to Grok…',
    listening: 'Listening… tap again to send',
    thinking: 'Thinking…',
    speaking: 'Speaking… tap to interrupt',
    error: 'Voice error'
  };
}

class WebSpeech {
  constructor(ui) { this.ui = ui; this.rec = null; this.final = ''; this.interim = ''; this.state = 'idle'; }
  get supported() { return !!SR(); }
  lang() { return uiLang() === 'he' ? 'he-IL' : 'en-US'; }
  startTalk(opts) {
    opts = opts || {}; if (this.rec) { const old = this.rec; this.rec = null; try { old.abort(); } catch (_e) { } }
    const C = SR(); if (!C) throw new Error(failMsg('nosupport'));
    if (window.speechSynthesis) speechSynthesis.cancel();
    this.final = ''; this.interim = ''; this.err = null;
    const rec = this.rec = new C(); rec.lang = this.lang(); rec.interimResults = true; rec.continuous = !opts.auto && !isIOS(); rec.maxAlternatives = 5; this.alts = [];
    if (opts.auto || isIOS()) { clearTimeout(this.autoT); this.autoT = setTimeout(() => { if (this.rec === rec) { try { rec.stop(); } catch (_e) { } } }, opts.auto ? 9000 : 15000); }
    rec.onresult = e => { let fin = '', int = ''; const alts = []; for (let i = 0; i < e.results.length; i++) { const t = e.results[i][0].transcript; if (e.results[i].isFinal) { fin += t; alts.push(Array.prototype.map.call(e.results[i], a => a.transcript)); } else int += t; } this.final = fin; this.interim = int; this.alts = alts; this.ui.caption({ user: (fin + ' ' + int).trim() }); };
    rec.onerror = e => {
      this.err = (e && e.error) || 'error';
      if (this.err === 'not-allowed' || this.err === 'service-not-allowed') showFail('permission');
      else if (this.err === 'no-speech') showFail('nospeech');
      else if (this.err === 'network') showFail('network');
      else if (this.err === 'audio-capture') showFail('capture');
      else if (this.err !== 'aborted') showFail('sr', this.err);
    };
    rec.onend = () => { if (this.rec === rec) { this.rec = null; this.done(); } };
    this.state = 'listening'; this.ui.state('listening'); rec.start();
    beginListenLevels();
    if (stopLevel) { try { stopLevel(); } catch (_e) { } stopLevel = null; }
    primeMic().then(stream => { if (this.rec === rec) stopLevel = attachLevelMeter(stream); }).catch(() => { });
  }
  stopTalk() { if (this.rec) { try { this.rec.stop(); } catch (_e) { this.rec = null; this.done(); } } }
  // Chrome returns up to 5 alternatives per phrase: use the one the command parser understands best (first one wins ties)
  best() {
    const T = window.chartTools, sc = t => { try { return window.TVHeb ? window.TVHeb.score(T.parseCommand(t)) : 0; } catch (_e) { return -1; } };
    let out = [];
    for (const a of this.alts || []) { let b = a[0], bs = sc(a[0]); for (let i = 1; i < a.length; i++) { const v = sc(a[i]); if (v > bs) { bs = v; b = a[i]; } } out.push(b); }
    let text = out.join(' ').trim(); if (this.interim) text = (text + ' ' + this.interim).trim();
    return text || (this.final + ' ' + this.interim).trim();
  }
  async done() {
    talking = false; toggled = false;
    if (stopLevel) { try { stopLevel(); } catch (_e) { } stopLevel = null; }
    // If the level meter moved but Safari's recognizer heard nothing, tell the user the mic works
    // and that an xAI key (Grok path) is the reliable option on iPhone.
    const heard = levelPeak >= 0.012;
    hideMicLevel();
    const text = this.best();
    if (this.err && this.err !== 'aborted') { this.state = 'error'; return; }
    if (!text) { this.state = 'error'; showFail(heard && isIOS() ? 'iossr' : (heard ? 'nospeech' : 'nolevel')); return; }
    return this.run(text);
  }
  async run(text) {
    this.ui.caption({ user: text }); this.state = 'thinking'; this.ui.state('thinking');
    let res; try { res = window.TVIntent ? await window.TVIntent.handle(text) : { kind: 'none' }; } catch (e) { console.warn('intent', e); res = { kind: 'none' }; }
    if (res.kind === 'ask') {
      const lang = uiLang();
      const q = (res.q && (res.q[lang] || res.q.en || res.q.he)) || res.text;
      this.ui.caption({ bot: '❓ ' + q }); this.state = 'speaking'; this.ui.state('speaking'); this.lastReply = q;
      const canAuto = this.autoListen !== false && this.supported && !isIOS();
      if (!canAuto && window.TVIntent && TVIntent.state.pending) this.ui.caption({ bot: '❓ ' + q, note: lang === 'he' ? 'הקישו על המיקרופון כדי לענות' : 'Tap the mic to answer' });
      speak(q, lang === 'he' ? 'he-IL' : 'en-US', () => { if (this.state === 'speaking') { this.state = 'idle'; this.ui.state('idle'); } if (canAuto && window.TVIntent.state.pending) { try { this.startTalk({ auto: true }); } catch (_e) { } } });
      return { ok: true, asked: true, question: q, options: res.options, results: [], message: q };
    }
    if (res.kind === 'cancel') {
      const lang = uiLang();
      const m = (res.say && (res.say[lang] || res.say.en || res.say.he)) || (lang === 'he' ? 'בסדר, עזבתי.' : 'OK, dropped it.');
      this.ui.caption({ bot: m }); this.state = 'speaking'; this.ui.state('speaking'); speak(m, lang === 'he' ? 'he-IL' : 'en-US'); this.lastReply = m;
      setTimeout(() => { if (this.state === 'speaking') { this.state = 'idle'; this.ui.state('idle'); } }, 2000);
      return { ok: true, cancelled: true, results: [], message: m };
    }
    let r; try { r = res.kind === 'run' ? res.r : await window.chartTools.runCommand(text); } catch (e) { r = { ok: false, message: e.message }; }
    const unmatched = !r || !r.results || !r.results.length || r.results.every(x => !x.ok && x.action && x.action.fn === 'unknown');
    if (unmatched && hasKey() && window.TVVoice && TVVoice.ask) { this.ui.caption({ bot: uiLang() === 'he' ? 'לא זיהיתי פקודה – מעביר ל-Grok…' : 'No command matched – asking Grok…' }); this.state = 'idle'; try { await TVVoice.ask(text); } catch (e) { this.ui.caption({ error: e.message }); } return r; }
    const reply = spokenReply(text, r);
    this.ui.caption({ bot: uiLang() === 'he' ? heMessage(r, reply) : (r && r.message ? r.message : reply) });
    this.state = 'speaking'; this.ui.state('speaking'); speak(reply, uiLang() === 'he' ? 'he-IL' : 'en-US');
    this.lastReply = reply; this.lastResult = r;
    setTimeout(() => { if (this.state === 'speaking') { this.state = 'idle'; this.ui.state('idle'); } }, 2500);
    return r;
  }
}

// ---------------------------------------------------------------- UI
const $ = id => document.getElementById(id);
const LABEL = { idle: 'Hold to talk (or hold Space)', connecting: 'Connecting to Grok…', listening: 'Listening… release to send', thinking: 'Thinking…', speaking: 'Speaking… tap to interrupt', error: 'Voice error' };
let capT = null, fwdT = null, applyingRemote = false;
// forward caption/state snapshots to paired screens (sync.js), coalesced so streaming text stays light
function forward() { if (applyingRemote) return; clearTimeout(fwdT); fwdT = setTimeout(() => { const c = $('vcap'); if (!c) return; window.dispatchEvent(new CustomEvent('tvc:voice', { detail: { on: c.classList.contains('on'), state: c.dataset.state || 'idle', st: $('vstate').textContent, user: $('vuser').textContent, bot: $('vbot').textContent, tools: $('vtools').textContent } })); }, 300); }
function showRemote(e) {
  const c = $('vcap'); if (!c || !e) return; applyingRemote = true;
  try { c.dataset.state = e.state; $('vstate').textContent = (e.st || '') + ' · phone'; $('vuser').textContent = e.user || ''; $('vbot').textContent = e.bot || ''; $('vtools').textContent = e.tools || ''; c.classList.toggle('on', !!e.on); clearTimeout(capT); if (e.state === 'idle') capT = setTimeout(() => c.classList.remove('on'), 6000); }
  finally { applyingRemote = false; }
}
const ui = {
  state(s, extra) {
    const L = labels();
    document.querySelectorAll('.micBtn').forEach(b => { b.dataset.state = s; b.title = (extra && s === 'error' ? extra : L[s]) + (hasKey() ? ' · Grok voice' : (uiLang() === 'he' ? ' · דיבור בדפדפן' : ' · browser speech')); });
    const c = $('vcap'); if (!c) return;
    c.dataset.state = s;
    $('vstate').textContent = { idle: '', connecting: uiLang() === 'he' ? 'מתחבר…' : 'Connecting…', listening: uiLang() === 'he' ? '● מאזין' : '● Listening', thinking: uiLang() === 'he' ? '… חושב' : '… Thinking', speaking: uiLang() === 'he' ? '♪ מדבר' : '♪ Speaking', error: '⚠ ' }[s] + (s === 'error' ? (extra || '') : '');
    if (extra && s !== 'error') ui.caption({ note: extra });
    if (s !== 'idle') { c.classList.add('on'); clearTimeout(capT); } else { clearTimeout(capT); capT = setTimeout(() => c.classList.remove('on'), 6000); }
    if (s === 'error') { clearTimeout(capT); capT = setTimeout(() => c.classList.remove('on'), 8000); }
    forward();
  },
  caption(o) {
    const c = $('vcap'); if (!c) return; c.classList.add('on');
    if (o.user != null) { $('vuser').textContent = o.user; $('vbot').textContent = ''; $('vtools').textContent = ''; }
    if (o.bot != null) $('vbot').textContent = o.bot;
    if (o.tool) $('vtools').textContent = ($('vtools').textContent ? $('vtools').textContent + ' · ' : '⚙ ') + o.tool;
    if (o.error) $('vtools').textContent = '⚠ ' + o.error;
    if (o.note) $('vtools').textContent = o.note;
    forward();
  }
};
const hasKey = () => !!ls.get(LSK.key, '');
const grok = new GrokVoice(ui), web = new WebSpeech(ui);
const engine = () => hasKey() ? grok : web;
let talking = false, toggled = false, downAt = 0;
async function start() {
  if (talking) return; talking = true;
  try { await engine().startTalk(); } catch (e) { talking = false; ui.state('error', e.message); }
}
async function stop() { if (!talking) return; talking = false; toggled = false; try { await engine().stopTalk(); } catch (e) { ui.state('error', e.message); } }
function bindMic(btn) {
  btn.addEventListener('pointerdown', e => { e.preventDefault(); unlockAudio(); try { primeMic(); } catch (_e) { } if (toggled) { stop(); return; } const en = engine(); if (en.state === 'speaking' && en === grok) grok.bargeIn(); downAt = Date.now(); start(); });
  btn.addEventListener('pointerup', e => {
    e.preventDefault(); if (!talking || toggled) return;
    // iOS: hold-to-talk cuts recognition off; treat every press as tap-to-toggle
    if (isIOS() || Date.now() - downAt < 350) {
      toggled = true;
      ui.caption({ note: uiLang() === 'he' ? 'מאזין… הקישו שוב על המיקרופון לשליחה' : 'Listening – tap the mic again to send' });
    } else stop();
  });
  // on a phone, a finger slipping a few pixels off the small button used to cancel the turn
  btn.addEventListener('pointerleave', () => { if (isTouch() || isIOS()) return; if (talking && !toggled && Date.now() - downAt >= 350) stop(); });
  btn.addEventListener('pointercancel', () => { if (talking && !toggled) stop(); });
  btn.addEventListener('contextmenu', e => e.preventDefault());
}
document.querySelectorAll('.micBtn').forEach(bindMic);
const typing = t => t && t.matches && t.matches('input,textarea,select,[contenteditable]');
document.addEventListener('keydown', e => { if (e.code !== 'Space' || e.repeat || typing(e.target) || document.querySelector('.modal.on')) return; e.preventDefault(); e.stopImmediatePropagation(); unlockAudio(); try { primeMic(); } catch (_e) { } downAt = Date.now(); start(); }, true);
document.addEventListener('keyup', e => { if (e.code !== 'Space' || typing(e.target)) return; if (talking && !toggled) { e.preventDefault(); stop(); } }, true);

// ---------------------------------------------------------------- settings dialog
function openSettings() {
  $('xaiKey').value = ls.get(LSK.key, ''); $('vVoice').value = ls.get(LSK.voice, 'eve');
  if ($('vHe')) $('vHe').checked = hebrewVoiceOn();
  const noKey = 'No key saved: voice uses the browser\'s speech recognition (English) and the command box.';
  const iosHint = ' On iPhone, say commands in English. If the mic hears you but a command fails, type it in the box, or add an xAI key so Grok listens directly.';
  $('vTestOut').textContent = hasKey() ? 'A key is saved in this browser. Voice uses Grok (English).' : (noKey + (isIOS() ? iosHint : ''));
  $('setModal').classList.add('on');
}
function saveSettings() {
  const k = $('xaiKey').value.trim(); const he = !!($('vHe') && $('vHe').checked); ls.set(LSK.key, k || null); ls.set(LSK.heOpt, he ? '1' : null); ls.set(LSK.lang, he ? 'he-IL' : 'en-US'); ls.set(LSK.voice, ($('vVoice').value || 'eve').trim().toLowerCase());
  grok.close(); ui.state('idle'); $('setModal').classList.remove('on');
}
async function testKey() {
  const k = $('xaiKey').value.trim(), out = $('vTestOut');
  if (!k) { out.textContent = 'Enter a key first.'; return; }
  out.textContent = 'Testing…';
  try {
    await grok.token(k);
    let voices = '';
    try { const r = await cfg.fetch(XAI + '/tts/voices', { headers: { Authorization: 'Bearer ' + k } }); if (r.ok) { const j = await r.json(); const list = (j.voices || j.data || []).map(v => v.voice_id || v.id || v.name).filter(Boolean); if (list.length) { $('vVoices').innerHTML = list.map(v => `<option value="${String(v).replace(/"/g, '')}">`).join(''); voices = ` Voices: ${list.slice(0, 12).join(', ')}.`; } } } catch (_e) { }
    out.textContent = '✓ Key works – a short-lived voice token was created.' + voices + ' Press Save.';
  } catch (e) { out.textContent = '✗ ' + e.message; }
}
if ($('setBtn')) {
  $('setBtn').onclick = openSettings;
  $('vSave').onclick = saveSettings;
  $('vTest').onclick = testKey;
  $('vForget').onclick = () => { ls.set(LSK.key, null); $('xaiKey').value = ''; grok.close(); $('vTestOut').textContent = 'Key removed from this browser.'; ui.state('idle'); };
  $('vShow').onclick = () => { const i = $('xaiKey'); i.type = i.type === 'password' ? 'text' : 'password'; };
  $('setModal').addEventListener('click', e => { if (e.target === $('setModal') || e.target.closest('[data-close]')) $('setModal').classList.remove('on'); });
}
ui.state('idle');

window.TVVoice = { showRemote, _ui: ui, config: cfg, TOOLS, toolSchemas, runTool, compactResult, instructions, grok, web, engine, start, stop, speak, spokenReply, hasKey, ask: text => grok.ask(text), floatToPcm16, b64FromBytes, MODEL, failMsg, showFail, uiLang, hebrewVoiceOn, migrateLang, isIOS, inAppBrowser, unlockAudio, primeMic, setMicLevel, hideMicLevel, beginListenLevels, _Mic: Mic, get unlockedCtx() { return unlockedCtx; }, get levelPeak() { return levelPeak; }, get lastLevel() { return lastLevel; } };
})();
