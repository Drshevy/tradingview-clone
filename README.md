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
