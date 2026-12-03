/* Conversational intent layer (Hebrew first, English too) for the browser-speech fallback.
 * handle(text) -> { kind: 'run' | 'ask' | 'cancel' | 'none', ... }
 *   run    : the intent was clear; actions were executed through chartTools (r = {ok, results, message})
 *   ask    : ONE short clarifying question (q.he / q.en, lang) – dialog state is kept for the next utterance
 *   cancel : the user dropped the open question (עזוב / cancel / never mind)
 *   none   : nothing understood (caller shows "לא הבנתי" / hands the text to Grok)
 * Pipeline: hebrew.js canon -> slot extraction (symbol, timeframe, indicator, drawing type, price) via the existing parser
 *           -> weighted paraphrase cues per intent (confidence threshold + margin) -> execute or ask -> multi-turn slot filling.
 * ES2018, no dependencies besides window.TVHeb and window.chartTools. */
(function (root) {
'use strict';
const TIMEOUT = 60000, hasHeb = s => /[\u0590-\u05FF]/.test(s);
const TF_ORDER = ['1m', '5m', '15m', '30m', '1h', '4h', '1D', '1W'];
const T = () => root.chartTools, H = () => root.TVHeb;
let pending = null;
const state = { get pending() { return pending; } };
const LAB = { fib: { he: "פיבונאצ'י", en: 'Fibonacci' }, trend: { he: 'קווי מגמה', en: 'trendlines' }, sr: { he: 'תמיכות והתנגדויות', en: 'support/resistance' }, hline: { he: 'קו אופקי במחיר', en: 'a horizontal line at a price' }, ch: { he: 'תעלה', en: 'channel' } };
const IND = [
  { id: 'rsi', he: 'RSI', en: 'RSI', re: /\brsi\b|רסי|אר אס איי/ },
  { id: 'macd', he: 'MACD', en: 'MACD', re: /\bmacd\b|מקד|מאקד/ },
  { id: 'bb', he: 'בולינגר', en: 'Bollinger', re: /bollinger|\bbb\b|בולינג/ },
  { id: 'ma', he: 'ממוצע נע', en: 'moving average', re: /\bsma\b|\bema\b|\bma\b|moving average|ממוצע/ }
];
const Q = (he, en) => ({ he, en });
const list = (arr, lang) => arr.length < 2 ? arr.join('') : arr.slice(0, -1).join(', ') + (lang === 'he' ? ' או ' : ' or ') + arr[arr.length - 1];

// ---------------------------------------------------------------- text helpers
const EN_NAMES = { bitcoin: 'BTCUSDT', ethereum: 'ETHUSDT', ether: 'ETHUSDT', solana: 'SOLUSDT', ripple: 'XRPUSDT', dogecoin: 'DOGEUSDT', cardano: 'ADAUSDT', litecoin: 'LTCUSDT', polkadot: 'DOTUSDT', chainlink: 'LINKUSDT', avalanche: 'AVAXUSDT', binance: 'BNBUSDT', tron: 'TRXUSDT' };
const lc = s => String(s || '').toLowerCase().trim();
function canon(t) { return H() ? H().canon(t) : lc(t); }
function slots(text) {
  const parsed = T().parseCommand(text) || [], known = parsed.filter(a => a.fn !== 'unknown');
  let sym = (known.find(a => a.fn === 'setSymbol') || { args: [] }).args[0] || null;
  if (!sym) { const m = lc(text).match(/[a-z]+/g) || []; for (const w of m) if (EN_NAMES[w]) { sym = EN_NAMES[w]; break; } }
  const tf = (known.find(a => a.fn === 'setTimeframe') || { args: [] }).args[0] || null;
  const inds = known.filter(a => a.fn === 'addIndicator').map(a => a.args[0]);
  const c = canon(text), nums = c.split(/\s+/).map(t => { const m = t.replace(/,/g, '').match(/^\$?(\d+(?:\.\d+)?)(k)?$/); return m ? +m[1] * (m[2] ? 1000 : 1) : null; }).filter(n => n != null && n > 0);
  return { parsed, known, sym, tf, inds, price: nums.length ? nums[0] : null, c, lang: hasHeb(text) ? 'he' : 'en' };
}
const ORD = [[/(^|\s)(הראשון|הראשונה|ראשון|ראשונה|אחד|the first|first|1)(\s|$)/, 0], [/(^|\s)(השני|השנייה|השניה|שני|שנייה|שתיים|the second|second|two|2)(\s|$)/, 1], [/(^|\s)(השלישי|השלישית|שלישי|שלישית|שלוש|the third|third|three|3)(\s|$)/, 2], [/(^|\s)(הרביעי|הרביעית|רביעי|ארבע|the fourth|fourth|four|4)(\s|$)/, 3]];
const ordinal = t => { const c = ' ' + lc(t) + ' '; for (const [re, i] of ORD) if (re.test(c)) return i; if (/(האחרון|האחרונה|the last|last)/.test(c)) return 99; return null; };
const CANCEL = /^\s*(עזוב|תעזוב|עזבי|עזוב את זה|תעזוב את זה|לא משנה|שכח|תשכח|שכח מזה|תשכח מזה|ביטול|בטל|לא רוצה|לא צריך|cancel|never ?mind|forget it|forget about it|stop|nothing|no thanks|skip|abort)\s*[.!]*\s*$/;

// ---------------------------------------------------------------- asking and slot filling
function ask(need, q, lang, finish, opts) {
  pending = { need, q, lang, finish, options: opts || null, ts: Date.now(), tries: 0 };
  return { kind: 'ask', need, q, lang, text: q[lang], options: opts ? opts.map(o => o.id) : null };
}
const runA = async (actions, lang) => ({ kind: 'run', lang, r: await T().runActions(actions) });
function optionText(opts, lang) { return opts.map(o => LAB[o.id] ? LAB[o.id][lang] : (o[lang] || o.id)); }
function pickOption(text, opts) {
  const c = canon(text), o = lc(text), idx = ordinal(o);
  if (idx != null) return opts[idx === 99 ? opts.length - 1 : idx] || null;
  for (const op of opts) if (op.re && (op.re.test(c) || op.re.test(o))) return op;
  return null;
}
async function fill(text) {
  const p = pending, o = lc(text);
  if (CANCEL.test(o)) { pending = null; return { kind: 'cancel', lang: p.lang, say: Q('בסדר, עזבתי.', 'OK, dropped it.') }; }
  let val = null; const sl = slots(text);
  if (p.need === 'option' || p.options) val = pickOption(text, p.options || []);
  else if (p.need === 'tf') val = sl.tf;
  else if (p.need === 'symbol') val = sl.sym;
  else if (p.need === 'price') val = sl.price;
  if (val != null && val !== false) { pending = null; return p.finish(val); }
  // not an answer: a brand-new complete command replaces the open question
  if (sl.known.length || LOOSE.some(f => f.test(sl.c, o, sl))) { pending = null; return null; }
  p.tries++; p.ts = Date.now();
  if (p.tries >= 2) { pending = null; return { kind: 'cancel', lang: p.lang, say: Q('לא הצלחתי להבין, נעזוב את זה.', "I still didn't get it – let's drop it.") }; }
  const q = Q('לא הבנתי. ' + p.q.he, "Sorry, I didn't catch that. " + p.q.en);
  return { kind: 'ask', need: p.need, q, lang: p.lang, text: q[p.lang], options: p.options ? p.options.map(x => x.id) : null, retry: true };
}

// ---------------------------------------------------------------- intents
const DRAW_OPTS = [
  { id: 'fib', re: /fib|phib|פיבו/ },
  { id: 'trend', re: /trendlines?|מגמה|טרנד|trend/ },
  { id: 'sr', re: /support|resistance|תמיכה|התנגדות|levels|רמות/ },
  { id: 'hline', re: /horizontal|אופקי|hline/ }
];
const FIB_SR = [DRAW_OPTS[0], DRAW_OPTS[2]];
const TREND_H = [DRAW_OPTS[1], DRAW_OPTS[3]];
function askPrice(lang) { return ask('price', Q('באיזה מחיר?', 'At what price?'), lang, async v => runA([{ fn: 'drawHorizontal', args: [{ price: v, color: '#ff9800' }] }], lang)); }
function finishDraw(sl) {
  return async op => {
    if (op.id === 'fib') return runA([{ fn: 'drawFib', args: [{}] }], sl.lang);
    if (op.id === 'trend') return runA([{ fn: 'findTrendlines', args: [{}] }], sl.lang);
    if (op.id === 'sr') return runA([{ fn: 'findSupportResistance', args: [{}] }], sl.lang);
    if (sl.price != null) return runA([{ fn: 'drawHorizontal', args: [{ price: sl.price, color: '#ff9800' }] }], sl.lang);
    return askPrice(sl.lang);
  };
}
const withSym = (sl, acts) => { const cur = T().getState().symbol; return (sl.sym && sl.sym !== cur ? [{ fn: 'setSymbol', args: [sl.sym] }] : []).concat(sl.tf ? [{ fn: 'setTimeframe', args: [sl.tf] }] : []).concat(acts); };
const tfStep = (cur, dir) => { const i = TF_ORDER.indexOf(cur); return TF_ORDER[Math.max(0, Math.min(TF_ORDER.length - 1, i + dir))]; };

// each cue family: [regex over canon text, weight]; confidence = sum of matching weights (>= 1 executes / asks)
const FAM = {
  vague: [[/(הדבר|דבר|הזה|הזאת|זה|האלה|אלה|משהו|thing|those|that|these)/, 0.5], [/(רמות|קווים|קוים|levels|lines)/, 0.7], [/(שים|תשים|תוסיף|הוסף|תראה|תציג|put|add|show|place|draw)/, 0.3]],
  status: [[/(^|\s)מה (ה)?מצב|מה קורה|מה נשמע|מה (ה)?סיפור|מה (ה)?תמונה|תמונת מצב/, 1.6], [/מה (אתה )?(אומר|חושב|דעתך|רואה)|איך (זה |הוא |היא )?(נראה|הולך)|מה איתו|מה עם|מה לגבי/, 1.2], [/\bhow('s| is| are| does)\b|what('s| is) (up|going on|happening|the (situation|story|picture|status))|what do you (think|see)|\bstatus\b|overview|update me|give me an? (update|overview)|what about/, 1.6], [/סקירה|עדכון/, 1.2]],
  where: [[/איפה.*(לעצור|יעצור|נעצר|עוצר|להתהפך|יתהפך|לקפוץ|יקפוץ|לנוח|להחזיק|יחזיק|לרדת עד|לעלות עד)/, 1.8], [/מאיפה.*(יכול|עלול|יתחיל)|עד (איפה|כמה).*(יכול|יעלה|ירד)|הרצפה|התקרה/, 1.3], [/איפה.*(support|resistance|levels|רמות|רמה|קווים חשובים)/, 1.6], [/where.*(stop|bounce|reverse|turn around|hold|bottom|floor|ceiling|top out|find (support|resistance)|resistance|support)|key levels|important levels|what levels|how (low|high) (can|could|might)/, 1.8], [/רמות (חשובות|מפתח|מרכזיות)/, 1.6]],
  zoom: [[/\bzoom\b|זום/, 1.8], [/תרחיק|הרחק|להרחיק|תקרב|קרב|לקרב/, 1.8], [/(יותר|קצת) (רחוק|קרוב|רחב)|(תמונה|מבט) (רחב|גדול)|big(ger)? picture|\bwider\b|\bcloser\b|step back|pull back/, 1.4]],
  dir: [[/לאן (זה |הוא |היא )?(הולך|הולכת|הולכים)|לאיזה (כיוון|כיוונים)|באיזה כיוון|מה (ה)?כיוון|which (way|direction)|where (is|will) (it|this) (going|heading|go)|what('s| is) the direction/, 1.6]],
  genTf: [[/(תשנה|שנה|תחליף|החלף|תעביר|תעבור|change|switch|set|adjust|move).*(זמן|טווח|טיים ?פריים|פריים|נרות|timeframe|time frame|interval|candles?)/, 1.6], [/איזה טווח|which timeframe/, 1.2]],
  genSym: [[/(תחליף|תשנה|שנה|החלף|תעבור|change|switch|another|other|different|show me).*(מטבע|קוין|coin|symbol|pair|זוג|נכס|asset)|(מטבע|coin) (אחר|אחרת|נוסף|שונה)/, 1.6]],
  genInd: [[/(אינדיקטור|אינדיקטורים|מחוון|מחוונים|indicators?)/, 1.5]],
  genClear: [[/^\s*(נקה|תנקה|נקי|תנקי|תמחק|מחק|תמחקי|תסיר|תנקו|clear|erase|wipe|clean( up)?|delete)(\s+(את )?(ה)?(גרף|מסך|מסכים|chart|screen|it|this))?\s*[.!]*\s*$/, 2]],
  genDraw: [[/(^|\s)(תצייר|צייר|תשרטט|שרטט|תשרטטי|תציירי|שרטוט|שרטוטים|draw|sketch|annotate|mark up)(\s|$)|add (a |some )?(drawing|shape)/, 1.6]],
  genLine: [[/(תשים|שים|תוסיף|הוסף|תצייר|צייר|put|add|draw|place|make).*(קו|קוו|line)(\s|$)/, 1.6]]
};
const score = (c, fam) => FAM[fam].reduce((s, [re, w]) => s + (re.test(c) ? w : 0), 0);
const TH = 1.0;
const LOOSE = [
  { name: 'status', test: c => score(c, 'status') >= TH },
  { name: 'where', test: c => score(c, 'where') >= TH },
  { name: 'dir', test: c => score(c, 'dir') >= TH },
  { name: 'zoom', test: c => score(c, 'zoom') >= TH },
  { name: 'vague', test: (c, o, sl) => score(c, 'vague') >= 1.4 && !/fibonacci|support|resistance|trendlines|sma|ema|rsi|macd|bollinger/.test(c) },
  { name: 'genTf', test: (c, o, sl) => score(c, 'genTf') >= TH && !sl.tf },
  { name: 'genSym', test: (c, o, sl) => score(c, 'genSym') >= TH && !sl.sym },
  { name: 'genInd', test: (c, o, sl) => score(c, 'genInd') >= TH && !sl.inds.length && !/rsi|macd|bollinger|vwap|sma|ema|volume/.test(c) },
  { name: 'genClear', test: c => score(c, 'genClear') >= TH },
  { name: 'genLine', test: (c, o, sl) => score(c, 'genLine') >= TH && !sl.known.length && sl.price == null },
  { name: 'genDraw', test: (c, o, sl) => score(c, 'genDraw') >= TH && !sl.known.length }
];

async function fresh(text) {
  const o = lc(text), sl = slots(text), c = sl.c, lang = sl.lang, cur = T().getState();
  const hit = n => LOOSE.find(f => f.name === n).test(c, o, sl);
  // 1. vague reference to "the levels thing": Fibonacci or support/resistance?  (explicitly asks, never guesses)
  if (hit('vague')) return ask('option', Q("התכוונת לפיבונאצ'י או לתמיכות והתנגדויות?", 'Do you mean Fibonacci or support/resistance?'), lang, finishDraw(sl), FIB_SR);
  // 2. status / "what's going on with X": switch to the coin and analyse it
  if (hit('status') && !hit('where')) return runA(withSym(sl, [{ fn: 'analyzeAll', args: [{}] }]), lang);
  // 3. "where could it stop / key levels": support & resistance
  if (hit('where')) return runA(withSym(sl, [{ fn: 'findSupportResistance', args: [{}] }]), lang);
  // 3b. "where is it heading": trendlines
  if (hit('dir')) return runA(withSym(sl, [{ fn: 'findTrendlines', args: [{}] }]), lang);
  // 4. zoom: explicit timeframe wins, otherwise step one timeframe wider/narrower
  if (hit('zoom')) {
    if (sl.tf) return runA(withSym(sl, []), lang);
    const out = /\bout\b|תרחיק|הרחק|להרחיק|רחוק|רחב|\bwider\b|big(ger)? picture|גדול|step back|pull back|החוצה|אאוט|אאוט/.test(c);
    return runA(withSym(sl, [{ fn: 'setTimeframe', args: [tfStep(cur.timeframe, out ? 1 : -1)] }]), lang);
  }
  // 5. generic requests that miss their required detail -> ONE question
  if (hit('genClear')) return ask('option', Q('למחוק הכל, או רק את מה שהבינה המלאכותית ציירה?', 'Clear everything, or only what the AI drew?'), lang,
    async op => runA([{ fn: 'clearDrawings', args: [op.id === 'ai' ? { source: 'ai' } : {}] }], lang), [{ id: 'all', he: 'הכל', en: 'everything', re: /הכל|הכול|all|everything/ }, { id: 'ai', he: 'רק של ה-AI', en: 'only the AI drawings', re: /\bai\b|איי|בינה|אוטומטי|only|רק/ }]);
  if (hit('genTf')) return ask('tf', Q('באיזה טווח זמן? (5 דקות, שעה, 4 שעות, יומי…)', 'Which timeframe? (5m, 1h, 4h, daily…)'), lang, v => runA([{ fn: 'setTimeframe', args: [v] }], lang));
  if (hit('genSym')) return ask('symbol', Q('איזה מטבע?', 'Which coin?'), lang, v => runA([{ fn: 'setSymbol', args: [v] }], lang));
  if (hit('genInd')) {
    const rem = /הסר|תסיר|תכבה|כבה|remove|hide|disable|turn off/.test(c);
    if (rem) { const act = T().listIndicators().filter(k => k !== 'vol'); if (!act.length) return { kind: 'run', lang, r: { ok: false, results: [], message: lang === 'he' ? 'אין אינדיקטורים להסרה' : 'No indicators to remove', none: true } };
      const opts = act.map(k => ({ id: k, he: k.toUpperCase(), en: k.toUpperCase(), re: new RegExp(k) })); return ask('option', Q('איזה אינדיקטור להסיר? ' + list(act.map(k => k.toUpperCase()), 'he'), 'Which indicator should I remove? ' + list(act.map(k => k.toUpperCase()), 'en')), lang, op => runA([{ fn: 'removeIndicator', args: [op.id] }], lang), opts); }
    return ask('option', Q('איזה אינדיקטור — ' + list(IND.map(i => i.he), 'he') + '?', 'Which indicator — ' + list(IND.map(i => i.en), 'en') + '?'), lang, op => runA([{ fn: 'addIndicator', args: [op.id === 'ma' ? 'sma50' : op.id] }], lang), IND);
  }
  if (hit('genLine')) return ask('option', Q('קו מגמה או קו אופקי במחיר מסוים?', 'A trendline, or a horizontal line at a specific price?'), lang, finishDraw(sl), TREND_H);
  if (hit('genDraw')) return ask('option', Q("מה לצייר? פיבונאצ'י, קווי מגמה או תמיכות והתנגדויות?", 'What should I draw — Fibonacci, trendlines, or support/resistance?'), lang, finishDraw(sl), DRAW_OPTS.slice(0, 3));
  // 6. precise commands are handled by the exact parser (unchanged behaviour)
  if (sl.known.length) return { kind: 'run', lang, r: await T().runCommand(text) };
  return { kind: 'none', lang };
}
async function handle(text) {
  text = String(text || '').trim(); if (!text) return { kind: 'none', lang: 'he' };
  if (pending && Date.now() - pending.ts > TIMEOUT) pending = null;
  if (pending) { const r = await fill(text); if (r) return r; }
  return fresh(text);
}
function reset() { pending = null; }
root.TVIntent = { handle, reset, state, slots, score, FAM };
if (typeof module === 'object' && module.exports) module.exports = root.TVIntent;
})(typeof window !== 'undefined' ? window : globalThis);
