/* Hebrew speech normaliser for the command parser (ES2018, no dependencies).
 * canon(text) turns spoken / ASR-mangled Hebrew trading phrases into the canonical English tokens that parseCommand
 * understands (fibonacci, trendlines, support, resistance, rsi, 5m, 4h, BTC ...). Handles niqqud, geresh variants,
 * final letters, Hebrew prefixes, number words and small spelling errors (Levenshtein). */
(function (root) {
'use strict';
const NIQQUD = /[\u0591-\u05C7]/g, QUOTES = /[׳'’‘`´״"“”]/g;
const FIN = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const fold = s => s.replace(NIQQUD, '').replace(QUOTES, '').replace(/[ךםןףץ]/g, c => FIN[c]).replace(/(.)\1+/g, '$1'); // collapse doubled letters (ASR variants: פיבונאצצי)
const isHeb = t => /^[\u05D0-\u05EA]+$/.test(t);
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = []; for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) { const cur = [i]; let min = i; for (let j = 1; j <= b.length; j++) { const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); cur[j] = v; if (v < min) min = v; } if (min > max) return max + 1; prev = cur; }
  return prev[b.length];
}
// word -> canonical token (written naturally; folded below)
const WORDS = {
  fibonacci: ['פיבונאצי', 'פיבונצי', 'פיבונאצ', 'פיבונאטשי', 'פיבונאציי', 'פיבו', 'פיב', 'פיבונטשי', 'פיבונאצים', 'פיבונצים', 'רטרייסמנט', 'רטרסמנט', 'רטרייסמנט', 'פיבונני'],
  trendlines: ['טרנדליין', 'טרנדליינס', 'טרנדליינים'],
  support: ['תמיכה', 'תמיכות', 'סאפורט', 'סופורט', 'סאפורטים'],
  resistance: ['התנגדות', 'התנגדויות', 'רזיסטנס', 'רסיסטנס', 'רזיסטנט'],
  rsi: ['ארסיאיי', 'רסי', 'ארסי', 'אראסאיי'],
  macd: ['מקד', 'מאקד', 'אמסידי', 'מקדי', 'מקדה', 'מאקדי'],
  bollinger: ['בולינגר', 'בולינג', 'בולנגר', 'בולינגרס', 'בולינגרבנדס', 'בולנג'],
  vwap: ['וויוואפ', 'ויוואפ', 'וויאפ', 'ויאפ'],
  volume: ['נפח', 'ווליום', 'וולום', 'וליום', 'נפחים'],
  elliott: ['אליוט', 'אליאט', 'אליוטס', 'אליות', 'אליוטה', 'אליוד'],
  patterns: ['תבנית', 'תבניות', 'פטרן', 'פטרנים', 'פאטרן', 'דפוס', 'דפוסים', 'פורמציה', 'פורמציות'],
  channels: ['תעלה', 'תעלות', 'ערוץ', 'ערוצים', 'צאנל'],
  analyze: ['נתח', 'תנתח', 'לנתח', 'ניתוח', 'אנליזה', 'תנתחי', 'נתחי', 'סרוק', 'תסרוק'],
  undo: ['בטל', 'תבטל', 'ביטול', 'בטלי'],
  redo: ['שחזר', 'תשחזר', 'שחזור'],
  ma: ['ממוצע', 'ממוצעים', 'אמאיי'],
  ema: ['אקספוננציאלי', 'אקספוננטי', 'אקספוננציאלית', 'איאמאיי'],
  '': [],
  // coins
  BTC: ['ביטקוין', 'ביטקוין', 'בטקוין', 'ביטכוין', 'ביטקואין', 'ביטקוינים', 'בטכוין', 'ביטקויין'],
  ETH: ['אתריום', 'איתריום', 'אתיריום', 'אתרים', 'אית׳ריום', 'אתראום', 'אתריאום', 'איתיריום', 'איתר'],
  SOL: ['סולנה', 'סולאנה', 'סולנא', 'סול'],
  XRP: ['ריפל', 'ריפלה', 'אקסארפי', 'אקסאראפ'],
  DOGE: ['דוג', 'דוגי', 'דוגקוין', 'דוגקואין', 'דוגיקוין'],
  ADA: ['קרדנו', 'קארדנו', 'קרדאנו'],
  BNB: ['ביננס', 'בינאנס', 'בינאנסקוין', 'בינאנס', 'ביאנס', 'בנב'],
  LTC: ['לייטקוין', 'לייטקואין', 'לייטקויין'],
  DOT: ['פולקדוט', 'פולקהדוט', 'פולקדוט'],
  AVAX: ['אוולנץ', 'אבלנץ', 'אבלאנץ', 'אבלנצ', 'אבלנש', 'אוולאנץ'],
  LINK: ['לינק', 'צייןלינק', 'צייינלינק', 'צינלינק', 'ציינלינק'],
  TON: ['טון', 'טונקוין'],
  SHIB: ['שיבה', 'שיבא', 'שיבהאינו'],
  PEPE: ['פפה', 'פפא']
};
const VOCAB = []; // [folded, canon]
for (const k in WORDS) for (const w of WORDS[k]) VOCAB.push([fold(w), k]);
const PREFIX = /^[והלבשכמ]/;
function lookup(tok) {
  // exact, then with one Hebrew prefix letter, then fuzzy (length-aware)
  const cands = [tok]; if (tok.length > 3 && PREFIX.test(tok)) cands.push(tok.slice(1)); if (tok.length > 4 && /^[ו][הלבשכמ]/.test(tok)) cands.push(tok.slice(2));
  for (const c of cands) for (const [w, k] of VOCAB) if (w === c) return k;
  for (const c of cands) {
    if (c.length < 5) continue; const max = c.length >= 8 ? 2 : 1; let best = null, bd = 9;
    for (const [w, k] of VOCAB) { if (w.length < 5) continue; const d = lev(c, w, max); if (d <= max && d < bd) { bd = d; best = k; } }
    if (best != null) return best;
  }
  return null;
}
const NUMW = { 'אחד': 1, 'אחת': 1, 'שני': 2, 'שתי': 2, 'שנים': 2, 'שתיים': 2, 'שתים': 2, 'שלוש': 3, 'שלושה': 3, 'ארבע': 4, 'ארבעה': 4, 'חמש': 5, 'חמישה': 5, 'שש': 6, 'שישה': 6, 'שבע': 7, 'שבעה': 7, 'שמונה': 8, 'תשע': 9, 'תשעה': 9, 'עשר': 10, 'עשרה': 10, 'עשרים': 20, 'שלושים': 30, 'ארבעים': 40, 'חמישים': 50, 'שישים': 60, 'שבעים': 70, 'שמונים': 80, 'תשעים': 90, 'מאה': 100, 'מאתיים': 200 };
const NUMF = {}; for (const k in NUMW) NUMF[fold(k)] = NUMW[k];
function numbers(toks) { // collapse runs of number words into digits ("ארבעים וחמש" -> 45, "שישים אלף" -> 60000)
  const out = []; let i = 0;
  while (i < toks.length) {
    let t = toks[i], v = NUMF[t] != null ? NUMF[t] : (t.length > 1 && t[0] === 'ו' && NUMF[t.slice(1)] != null ? NUMF[t.slice(1)] : null);
    if (v == null && t.length > 2 && /^[בלהמ]/.test(t) && NUMF[t.slice(1)] != null) v = NUMF[t.slice(1)];
    if (v == null) { out.push(t); i++; continue; }
    let sum = v; i++;
    while (i < toks.length) { const u = toks[i], w = NUMF[u] != null ? NUMF[u] : (u.length > 1 && u[0] === 'ו' && NUMF[u.slice(1)] != null ? NUMF[u.slice(1)] : null); if (w == null) break; sum += w; i++; }
    if (toks[i] === fold('אלף') || toks[i] === fold('אלפים') || toks[i] === 'k') { sum *= 1000; i++; }
    out.push(String(sum));
  }
  return out;
}
function canon(text) {
  let s = String(text || '').toLowerCase();
  if (!/[\u0590-\u05FF]/.test(s)) return s;
  s = s.replace(NIQQUD, '').replace(/[׳’‘`´]/g, "'").replace(/[״“”]/g, '"');
  s = s.replace(/(\d),(\d{3})/g, '$1$2').replace(/(^|\s)[בלמ](\d)/g, '$1$2');
  s = s.replace(/[.,;!?]+/g, m => ' , '); // clause breaks the parser understands
  s = s.replace(/(\d)\s*,\s*(\d)/g, '$1.$2');
  // multi-word phrases first (on a folded copy)
  const f = t => fold(t);
  let toks = s.split(/\s+/).filter(Boolean);
  // time words need the preceding number: do after number collapse
  const orig = new Map(); toks.forEach(t => { const k = /^[a-z0-9$.]+$/.test(t) || t === ',' ? t : f(t); if (!orig.has(k)) orig.set(k, t); });
  const folded = toks.map(t => (t === ',' ? t : /^[a-z0-9$.]+$/.test(t) ? t : f(t)));
  let n = numbers(folded);
  let phrase = n.join(' ');
  const HB = '(?<![\\u05D0-\\u05EA\\w])', HE = '(?![\\u05D0-\\u05EA\\w])';
  const rx = src => new RegExp(HB + src.replace(/[\u05D0-\u05EA]+/g, fold) + HE, 'g');
  const R = [
    [rx('קו+י?\\s+(?:מגמה|מגמות|טרנד)'), ' trendlines '], [rx('מגמה'), ' trendlines '], [rx('טרנד\\s*ליינ?ס?'), ' trendlines '],
    [rx('אר?\\s*אס\\s*אי?י?'), ' rsi '], [rx('אי?\\s*אמ\\s*אי?י?'), ' ema '], [rx('אס\\s*אמ\\s*אי?י?'), ' sma '], [rx('אמ\\s*סי\\s*די'), ' macd '],
    [rx('בולינג\\S*(?:\\s+בנדס|\\s+בנד)?'), ' bollinger '], [rx('וי\\s*דאבליו\\s*אי?י?\\s*פי'), ' vwap '],
    [rx('ממוצע\\s+נע\\s+אקספ\\S*'), ' ema '], [rx('ממוצע\\s+(?:נע|נד)'), ' sma '], [rx('ממוצע'), ' sma '],
    [rx('רבע\\s+שעה'), ' 15m '], [rx('חצי\\s+שעה'), ' 30m '], [rx('שעתיים'), ' 2h '],
    [rx('(\\d+)\\s*(?:דקה|דקות|דק)'), ' $1m '], [rx('(\\d+)\\s*(?:שעה|שעות|שע)'), ' $1h '], [rx('(\\d+)\\s*(?:ימים|יום)'), ' $1d '], [rx('(\\d+)\\s*(?:שבועות|שבוע)'), ' $1w '],
    [rx('דקה'), ' 1m '], [rx('[בהל]?שעה'), ' 1h '], [rx('[בהל]?שעתי'), ' 1h '], [rx('[בהל]?(?:יומי|יומית|יום)'), ' 1d '], [rx('[בהל]?(?:שבועי|שבועית|שבוע)'), ' 1w ']
  ];
  for (const [re, to] of R) phrase = phrase.replace(re, to);
  toks = phrase.split(/\s+/).filter(Boolean).map(t => {
    if (t === ',' || !isHeb(t)) return t;
    const k = lookup(t); if (k == null) return orig.get(t) || t; // unknown Hebrew word stays as spoken (verbs, filler)
    if (/^[A-Z]+$/.test(k)) return k; // coin ticker (parser upper/lowercases itself)
    return k;
  });
  return toks.join(' ').toLowerCase().replace(/\s*,\s*/g, ' , ').trim();
}
// Which of several recogniser alternatives does the parser understand best? parse(text) -> actions[]
function score(actions) { if (!actions || !actions.length) return -1; let s = 0; for (const a of actions) s += a.fn === 'unknown' ? -2 : 3; return s; }
root.TVHeb = { canon, fold, lev, lookup, score };
if (typeof module === 'object' && module.exports) module.exports = root.TVHeb;
})(typeof window !== 'undefined' ? window : globalThis);
