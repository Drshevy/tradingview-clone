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
