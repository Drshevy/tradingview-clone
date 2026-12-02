# Trading View Clone

- `index.html` + `app.js`: the main chart, built on TradingView's open-source lightweight-charts library with real Binance data (REST + WebSocket). It has a TradingView-style layout and a left drawing toolbar. Drawings are saved per symbol in the browser (localStorage), and you can export or import them as JSON.
- `widget.html` – official TradingView Advanced Chart widget view (stocks, forex, indices). Widgets by TradingView, attribution kept.
- `classic.html` – first prototype.

Real market data only. Deep link: `index.html?symbol=ETHUSDT`, `widget.html?symbol=NASDAQ:AAPL`.

Drawing tools: trend line, ray, extended line, horizontal line/ray, vertical line, parallel channel, Fib retracement, rectangle, arrow, text, price range/measure. Cursor mode: click to select, drag to move, drag handles to reshape, Delete to remove, Ctrl+Z / Ctrl+Y undo/redo. Magnet, lock, hide, remove all.
