# Trading View Clone

- `index.html` + `app.js`: the main chart, built on TradingView's open-source lightweight-charts library with real Binance data (REST + WebSocket). It has a TradingView-style layout and a left drawing toolbar. Drawings are saved per symbol in the browser (localStorage), and you can export or import them as JSON.
- `widget.html` – official TradingView Advanced Chart widget view (stocks, forex, indices). Widgets by TradingView, attribution kept.
- `classic.html` – first prototype.

Real market data only. Deep link: `index.html?symbol=ETHUSDT`, `widget.html?symbol=NASDAQ:AAPL`.

Drawing tools: trend line, ray, extended line, horizontal line/ray, vertical line, parallel channel, Fib retracement, rectangle, arrow, text, price range/measure. Cursor mode: click to select, drag to move, drag handles to reshape, Delete to remove, Ctrl+Z / Ctrl+Y undo/redo. Magnet, lock, hide, remove all.

## Tool registry (`window.chartTools`)

`window.chartTools` lets scripts, and later the AI and voice layers, control the chart. Every drawing has a `source` tag, either `'user'` or `'ai'`.

| Call | Notes |
|---|---|
| `getState()`, `getCandles(n)` | symbol, timeframe, indicators, last price; real candles |
| `setSymbol('ETHUSDT')`, `setTimeframe('4h')` | async; reject if no data |
| `addIndicator('rsi')`, `removeIndicator('bollinger')`, `addIndicator('ema', {period: 50})` | RSI, MACD, BB, VWAP, Volume, SMA/EMA 20/50/200 |
| `drawLine/drawRay/drawExtended/drawArrow/drawRect/drawFib/drawMeasure({from:{time,price}, to:{time,price}, color?, width?, source?})` | `time` can be Unix seconds, milliseconds, or an ISO string. `source` defaults to `'ai'` |
| `drawHorizontal({price})`, `drawHorizontalRay({time, price})`, `drawVertical({time})`, `drawText({time, price, text})`, `drawChannel({from, to, through \| offset})` | returns the drawing id |
| `listDrawings({source})`, `removeDrawing(id)`, `clearDrawings({source})`, `undo()`, `redo()` | |
| `snapshot()` / `snapshot({download:true})` | PNG data URL of the chart with its drawings |
| `parseCommand(text)`, `runCommand(text)` | rule-based Hebrew and English command parser |

Command box examples (press `/` to focus it): `add RSI`, `remove bollinger`, `ETH 4h`, `ema 50 and macd`, `support 58000`, `clear ai`, `הוסף RSI`, `הסר את הבולינגר`, `ביטקוין יומי`, `סולנה 15 דקות`, `נקה שרטוטי AI`.

## Technical analysis (Phase 2)

`analysis.js` is a standalone engine of pure functions on candle arrays (`[{time, open, high, low, close, volume}]`, oldest first). It runs in the browser (`window.TVAnalysis`) and in Node (`require('./analysis.js')`). The chart always feeds it live Binance candles (up to the last 1000 loaded bars); it never generates data.

| Registry call | What it does |
|---|---|
| `chartTools.findSupportResistance(opts)` | ATR zigzag pivots on 3 scales clustered into zones; strength from touches, recency and volume |
| `chartTools.findTrendlines(opts)` | Lines through pivots with no candle violating them, still near price |
| `chartTools.findChannels(opts)` | Parallel channels built on valid trendlines (≥2 touches on the opposite side, ≥88% of closes inside) |
| `chartTools.findPatterns(opts)` | Triangles (asc/desc/sym), double top/bottom, head & shoulders (and inverse), rising/falling wedges, bull/bear flags, rectangle – each with confidence 0–100, target and invalidation |
| `chartTools.elliottWave(opts)` | Elliott **proposal**: impulse 1-5 (or 1-4 with wave 5 running) or A-B-C, hard rules enforced, Fibonacci guidelines scored, invalidation level, optional alternate count |
| `chartTools.analyzeAll(opts)` | All of the above, compact drawing |
| `chartTools.clearAnalysis({kind})`, `getAnalysis()`, `highlightFinding(group)` | Housekeeping |

Each call returns JSON (`result`, `summary.en`, `summary.he`, `drawn`, `asOf`) and draws grouped drawings tagged `source: 'ai'`; one Undo reverts a whole run. The **Analysis** tab in the right panel lists the findings; click one to highlight it on the chart.

Command box phrases: `analyze`, `נתח את הגרף`, `find patterns and resistance`, `מצא תמיכות והתנגדויות`, `elliott`, `ספירת אליוט`, `trendlines`, `channels`, `clear ai`, `clear patterns`.

Confidence measures how well the geometry fits the rules – it is not a probability that the pattern will play out. Not financial advice.

## Voice (Phase 3)

Hold the **mic** button (top bar, or next to the command box on phones) or hold **Space** and talk; release to send. A quick tap keeps listening until you tap again.

- **With an xAI API key** (gear → Settings): Grok realtime voice (`grok-voice-latest`, Speech-to-Speech API). The key is stored only in this browser's localStorage. The page mints a 5-minute client secret (`POST /v1/realtime/client_secrets`) and connects to `wss://api.x.ai/v1/realtime` with it. Push-to-talk turns, PCM16 24 kHz audio, and the chart registry exposed as function tools, so the chart changes while Grok talks. You can also type `? question` (or `grok …`) in the command box. Cost per xAI pricing: $0.08 per minute of audio, $0.004 per typed message; tool results are free.
- **Without a key**: the browser's speech recognition (Hebrew or English) feeds the same rule-based command box, with short spoken confirmations.

## Phone ↔ TV sync (Phase 4)

No accounts, no server of our own.

- **TV / desktop:** open `?mode=display`. You get a big chart with minimal chrome, a QR code, a 6‑character code and a short `?pair=CODE` link.
  - **Hide bars** (or the K key) gives a kiosk view; ⛶ goes fullscreen; P reopens pairing.
  - The cursor hides when idle.
- **Phone:** scan the QR code; it opens `?mode=remote` and pairs at once. You can also type the code under "Have a code…".
  - The remote has a big hold‑to‑talk mic, the command box, symbol/timeframe/indicator chips, analysis buttons, undo/redo and an optional mini chart.
- **What syncs, both ways:**
  - symbol, timeframe, chart type and indicators;
  - every drawing (user and AI, including analysis groups), the findings list and the highlighted finding;
  - undo/redo results;
  - voice captions and status. Grok voice tool calls made on the phone show up live on the TV.
- **How conflicts resolve:** each drawing is its own item, last writer wins.
  - Hybrid timestamps decide the winner, and deletions are kept as tombstones.
  - On connect, devices compare a state digest and exchange the full state only when the digests differ.
  - Offline edits from both sides merge into one set.
- **Pairing is remembered** on both devices and reconnects by itself. The pill in the top bar shows the status. "Unpair this device" forgets the secret; "Unpair all" makes a new secret, which disconnects every paired device.
- **Transport:**
  - First choice: WebRTC data channels via the public PeerJS broker (peer‑to‑peer when the NAT allows it).
  - Always on as a relay:
    - public Nostr relays (`nos.lol`, `relay.damus.io`, `relay.primal.net`), using ephemeral events that are not stored, signed with a throwaway key made in the page;
    - two public MQTT brokers (EMQX, HiveMQ), where the network allows their ports.
  - Messages are de‑duplicated, and large ones are split into chunks.
- **Privacy and limits:**
  - **Encryption:** every message is AES‑GCM encrypted with a key derived from a 22‑character random secret (about 109 bits).
    - Relay topics and peer ids are hashes of that secret.
    - Only chart state is sent, never the xAI key.
  - **What relays can see:** relay operators and PeerJS still see metadata (IP addresses, timing, message sizes, the hashed topic).
  - **The QR link contains the secret**, so anyone who photographs it can join. Use "Unpair all" to rotate it.
  - **The 6‑character code** (about 30 bits) only works while the pairing screen is open (10 minutes max). Someone who records that exchange could brute‑force the code offline, so prefer the QR code.
  - **Public relays** can rate‑limit or go down. Several are used at once.
- **Older TV browsers:**
  - All code is plain ES2018 (checked), with small polyfills in `compat.js` (`Array.prototype.at`, `Object.fromEntries`, …). This targets Samsung Tizen / LG webOS browsers with Chromium 63 or newer, and Android TV Chrome.
  - Voice needs a microphone, so use it from the phone. The TV only displays.
  - Pairing needs WebCrypto, which means HTTPS (GitHub Pages provides it).

Third‑party code in `vendor/`, both MIT‑licensed:

| File | Package |
|---|---|
| `peerjs.min.js` | PeerJS 1.5.4 |
| `qrcode.js` | qrcode‑generator 1.4.4 (Kazuhiko Arase) |

## Hebrew voice (fix)
- Browser speech defaults to `he-IL` and requests 5 recognizer alternatives per phrase. The alternative the command parser understands best is used.
- Grok voice gets a Hebrew transcription hint by default, plus Hebrew trading vocabulary in its instructions. Choose English in Settings to switch.
- `hebrew.js` normalises spoken Hebrew before parsing. It handles niqqud, geresh variants, final letters, doubled letters, prefixes, number words and fuzzy matching.
  - It covers Fibonacci, trendlines, support/resistance, channels, patterns, Elliott, indicators, coins, and timeframes in words.
- A "פיבונאצ'י" command with no anchors draws the Fibonacci on the latest significant swing (zigzag pivots).
- If nothing matches, a Hebrew "לא הבנתי" message is shown. If a Grok key is set, the text is handed to Grok.

## Conversational voice (English by default, Hebrew parser kept)

Voice is **English-only** by default (`recognition.lang = en-US`, Grok session and spoken replies in English). Any previously saved `he-IL` setting is migrated to `en-US` on load. A hidden **Settings → Advanced → Hebrew voice** checkbox turns Hebrew recognition and replies back on. The typed command box still accepts both languages.

## Conversational voice (intent-based, Hebrew first)

Voice no longer depends on exact keywords. Two layers:

**Grok mode (xAI key in the browser, unchanged ephemeral-token design).** The session instructions now teach Grok to resolve *intent* ("תראה לי איפה הביטקוין יכול לעצור" → BTC + support/resistance; "מה המצב באתריום" → ETH + full analysis; "zoom out to daily" → 1D) and, when something required is missing (coin, timeframe, drawing type, price), to call the new `askClarification` tool with ONE short question, speak it, and wait. The next utterance fills the slot. No key leaves the browser.

**No-key fallback (Web Speech + speechSynthesis).** `intent.js` (`window.TVIntent`) sits on top of `hebrew.js` and the exact parser:
1. slot extraction – symbol (Hebrew/English names and tickers), timeframe, indicator, drawing type, price;
2. weighted paraphrase cues per intent (status / "where will it stop" / zoom / direction / generic draw, line, indicator, clear, timeframe, coin) with a confidence threshold;
3. clarify-or-execute: an ambiguous or incomplete request produces ONE question (on screen and spoken, he-IL or en-US) and the chart is not touched;
4. dialog state: the answer ("השני", "ארבע שעות", "the second one", "60000") fills the slot and the action runs through `chartTools.runActions`; "עזוב"/"cancel" drops the question; an unrelated answer is re-asked once, then dropped; a question expires after 60 s; a fresh complete command replaces an open question;
5. after a question the mic re-opens by itself for up to 9 s (`TVVoice.web.autoListen = false` disables it).

Precise commands ("תוסיף RSI", "ETH 4h") still go straight to the exact parser. Tests: `tv-test/conversation-test.mjs`.


### Mic failure messages
The fallback mic (no xAI key) shows a clear Hebrew (or English, if the voice language is en-US) on-screen message for each failure, and no longer overwrites a permission error with a generic "didn't catch that":
- no speech recognition in this browser (Firefox, or an in-app browser such as WhatsApp / Telegram / Instagram on iPhone — open the site in Safari);
- microphone permission denied;
- nothing was heard;
- the phrase was not understood.

On iPhone, recognition is tap-to-toggle (`continuous` is off, because hold-to-talk cuts Safari off) and a finger slipping off the button no longer cancels the turn. After a clarifying question the mic does not auto-start (iOS blocks that without a fresh tap); the caption says to tap the mic to answer.

On iPhone the reliable path is a Grok (xAI) key in Settings: the app then records through getUserMedia, unlocking AudioContext and asking for the mic *inside the tap*. A green level bar in the caption (and on the mic button) shows whether the mic is actually picking up sound. Without a key, Safari's own speech recognition is tried, but it often hears nothing; if the bar moves and no transcript arrives, the app says so and asks you to add a key or type. In WhatsApp/X, open the site in Safari. Permission is granted under Settings → Safari → Microphone.
