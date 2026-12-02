/* Trading View Clone – Phase 4: phone ↔ TV sync without accounts.
 * Transport: WebRTC data channels through the public PeerJS broker (peer-to-peer when NAT allows),
 * plus a relay for when P2P fails: public no-login Nostr relays (ephemeral events over wss:443, throwaway keys)
 * and, where the network allows their ports, two public MQTT brokers (EMQX, HiveMQ).
 * Everything is end-to-end encrypted (AES-GCM) with a key derived from the pairing secret; relay topics
 * and peer ids are hashes of the secret, so the secret itself is never sent over the network
 * (except once, encrypted, during code pairing). Only chart state travels – never the xAI key. */
(function () {
'use strict';
const api = window.__tvcApi; if (!api) return;
const $ = id => document.getElementById(id);
const enc = new TextEncoder(), dec = new TextDecoder();
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789', CODEA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const rnd = (n, a) => { const r = crypto.getRandomValues(new Uint8Array(n)); let s = ''; for (let i = 0; i < n; i++) s += a[r[i] % a.length]; return s; };
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const NOSTR = ['wss://nos.lol', 'wss://relay.damus.io', 'wss://relay.primal.net'];
const cfg = { brokers: BROKERS.slice(), nostr: NOSTR.slice(), peerjs: true, log: [] };
const log = (...a) => { cfg.log.push(new Date().toISOString().slice(11, 19) + ' ' + a.join(' ')); if (cfg.log.length > 200) cfg.log.shift(); };
const LS = { pair: 'tvc3_pair', dev: 'tvc3_dev', meta: 'tvc3_sync_meta' };
const DEV = api.lsGet(LS.dev, null) || (() => { const d = rnd(10, ALPHA); api.lsSet(LS.dev, d); return d; })();
const ROLE = api.MODE; // display | remote | normal

// ---------------------------------------------------------------- crypto
const concat = (...parts) => { const arrs = parts.map(p => p instanceof Uint8Array ? p : Uint8Array.from(p)); const out = new Uint8Array(arrs.reduce((s, a) => s + a.length, 0)); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => { const t = atob(s), u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
async function sha(s) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))); let o = ''; for (const b of h) o += (b < 16 ? '0' : '') + b.toString(16); return o; }
async function keyFromSecret(secret) { const raw = await crypto.subtle.digest('SHA-256', enc.encode(secret + '|tvc3-key')); return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']); }
async function keyFromCode(code) { const base = await crypto.subtle.importKey('raw', enc.encode(code.toUpperCase()), 'PBKDF2', false, ['deriveKey']); return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: enc.encode('tvc3-pair-v1'), iterations: 150000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); }
async function seal(key, obj) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)))); return b64(concat(iv, ct)); }
async function unseal(key, str) { const u = unb64(str); const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12) }, key, u.subarray(12)); return JSON.parse(dec.decode(pt)); }
const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36) + ':' + s.length; };

// ---------------------------------------------------------------- minimal MQTT 3.1.1 over WebSocket (QoS 0)
const mstr = s => { const u = enc.encode(s); return concat([u.length >> 8, u.length & 255], u); };
class Mqtt {
  constructor(url, onMsg, onState) { this.url = url; this.onMsg = onMsg; this.onState = onState; this.subs = new Set(); this.ok = false; this.pid = 0; this.backoff = 1000; this.closed = false; this.connect(); }
  connect() {
    let ws; try { ws = this.ws = new WebSocket(this.url, 'mqtt'); } catch (e) { this.schedule(); return; }
    ws.binaryType = 'arraybuffer'; this.buf = new Uint8Array(0);
    ws.onopen = () => this.raw(this.pkt(0x10, concat(mstr('MQTT'), [4, 2, 0, 60], mstr('tvc3-' + rnd(12, ALPHA)))));
    ws.onmessage = e => { this.buf = concat(this.buf, new Uint8Array(e.data)); this.parse(); };
    ws.onclose = () => { const was = this.ok; this.ok = false; clearInterval(this.ping); if (was) { log('relay down', this.url); this.onState(); } this.schedule(); };
    ws.onerror = () => { };
  }
  schedule() { if (this.closed) return; clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(30000, this.backoff * 2); }
  pkt(type, body) { const len = []; let x = body.length; do { let d = x % 128; x = Math.floor(x / 128); if (x > 0) d |= 128; len.push(d); } while (x > 0); return concat([type], len, body); }
  parse() {
    while (this.buf.length >= 2) {
      let mul = 1, len = 0, i = 1, d;
      do { if (i >= this.buf.length) return; d = this.buf[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0], body = this.buf.subarray(i, i + len); this.buf = this.buf.slice(i + len); this.handle(type, body);
    }
  }
  handle(type, b) {
    const t = type >> 4;
    if (t === 2) { if (b[1] !== 0) { log('relay refused', this.url, b[1]); return; } this.ok = true; this.backoff = 1000; log('relay up', this.url); for (const s of this.subs) this.sub(s); clearInterval(this.ping); this.ping = setInterval(() => this.raw([0xC0, 0]), 25000); this.onState(); }
    else if (t === 3) { const tl = (b[0] << 8) | b[1], topic = dec.decode(b.subarray(2, 2 + tl)); let p = 2 + tl; if ((type >> 1) & 3) p += 2; this.onMsg(topic, dec.decode(b.subarray(p))); }
  }
  sub(topic) { this.pid = (this.pid % 65535) + 1; this.raw(this.pkt(0x82, concat([this.pid >> 8, this.pid & 255], mstr(topic), [0]))); }
  subscribe(topic) { this.subs.add(topic); if (this.ok) this.sub(topic); }
  unsubscribe(topic) { this.subs.delete(topic); if (this.ok) { this.pid = (this.pid % 65535) + 1; this.raw(this.pkt(0xA2, concat([this.pid >> 8, this.pid & 255], mstr(topic)))); } }
  publish(topic, msg) { if (!this.ok) return false; this.raw(this.pkt(0x30, concat(mstr(topic), enc.encode(msg)))); return true; }
  raw(a) { try { this.ws.send(a instanceof Uint8Array ? a : Uint8Array.from(a)); } catch (e) { } }
  close() { this.closed = true; clearTimeout(this.retry); clearInterval(this.ping); this.ok = false; try { this.ws.close(); } catch (e) { } }
}
// ---------------------------------------------------------------- minimal Nostr client (public relays on port 443, no login)
// Messages are ephemeral events (kind 2xxxx: relays forward them and do not store them), tagged with the
// hashed topic. Relays require a BIP-340 Schnorr signature, so each page makes a throwaway random key.
const NKIND = 21733;
const schnorr = (() => {
  if (typeof BigInt !== 'function') return null;
  const B = BigInt, P = B('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F'), N = B('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');
  const G = [B('0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798'), B('0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8'), B(1)];
  const Z = B(0), I1 = B(1), I2 = B(2), I3 = B(3), I4 = B(4), I8 = B(8);
  const md = (a, m = P) => { const r = a % m; return r >= Z ? r : r + m; };
  const invP = a => { let [r0, r1, s0, s1] = [P, md(a), Z, I1]; while (r1 !== Z) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return md(s0); };
  const dbl = ([X, Y, Zz]) => { if (Y === Z || Zz === Z) return [Z, I1, Z]; const XX = md(X * X), YY = md(Y * Y), YYYY = md(YY * YY), S = md(I4 * X * YY), M = md(I3 * XX), X3 = md(M * M - I2 * S); return [X3, md(M * (S - X3) - I8 * YYYY), md(I2 * Y * Zz)]; };
  const add = (p, q) => {
    if (p[2] === Z) return q; if (q[2] === Z) return p;
    const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q, Z1Z1 = md(Z1 * Z1), Z2Z2 = md(Z2 * Z2), U1 = md(X1 * Z2Z2), U2 = md(X2 * Z1Z1), S1 = md(Y1 * Z2 * Z2Z2), S2 = md(Y2 * Z1 * Z1Z1);
    if (U1 === U2) return S1 === S2 ? dbl(p) : [Z, I1, Z];
    const H = md(U2 - U1), R = md(S2 - S1), HH = md(H * H), HHH = md(H * HH), V = md(U1 * HH), X3 = md(R * R - HHH - I2 * V);
    return [X3, md(R * (V - X3) - S1 * HHH), md(Z1 * Z2 * H)];
  };
  const mul = k => { let r = [Z, I1, Z], p = G; while (k > Z) { if (k & I1) r = add(r, p); p = dbl(p); k >>= I1; } return r; };
  const aff = p => { const zi = invP(p[2]), z2 = md(zi * zi); return [md(p[0] * z2), md(p[1] * z2 * zi)]; };
  const hex = (x, l = 64) => x.toString(16).padStart(l, '0');
  const bytes = h => { const u = new Uint8Array(h.length / 2); for (let i = 0; i < u.length; i++) u[i] = parseInt(h.substr(i * 2, 2), 16); return u; };
  const toHex = u => { let s = ''; for (const b of u) s += (b < 16 ? '0' : '') + b.toString(16); return s; };
  const H = async u => new Uint8Array(await crypto.subtle.digest('SHA-256', u));
  const tagged = async (tag, ...parts) => { const t = await H(enc.encode(tag)); return toHex(await H(concat(t, t, ...parts))); };
  const keypair = () => { let d; do { d = B('0x' + toHex(crypto.getRandomValues(new Uint8Array(32)))); } while (d === Z || d >= N); const [x, y] = aff(mul(d)); if (y & I1) d = N - d; return { d, pub: hex(x) }; };
  async function sign(msgHex, kp) {
    const m = bytes(msgHex), px = bytes(kp.pub), aux = crypto.getRandomValues(new Uint8Array(32));
    const t = B('0x' + await tagged('BIP0340/aux', aux)) ^ kp.d;
    const k0 = md(B('0x' + await tagged('BIP0340/nonce', bytes(hex(t)), px, m)), N); if (k0 === Z) throw new Error('nonce');
    const [rx, ry] = aff(mul(k0)), k = (ry & I1) ? N - k0 : k0;
    const e = md(B('0x' + await tagged('BIP0340/challenge', bytes(hex(rx)), px, m)), N);
    return hex(rx) + hex(md(k + e * kp.d, N));
  }
  return { keypair, sign, toHex };
})();
let nkey = null;
class Nostr {
  constructor(url, onMsg, onState) { this.url = url; this.onMsg = onMsg; this.onState = onState; this.subs = new Map(); this.ok = false; this.backoff = 1000; this.closed = false; this.sent = 0; this.rejected = 0; this.mute = 0; this.tokens = 12; this.tokT = Date.now(); this.connect(); }
  connect() {
    let ws; try { ws = this.ws = new WebSocket(this.url); } catch (e) { this.schedule(); return; }
    ws.onopen = () => { this.ok = true; this.backoff = 1000; log('relay up', this.url); for (const [t, id] of this.subs) this.req(t, id); this.onState(); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (er) { return; }
      if (m[0] === 'EVENT' && m[2] && m[2].kind === NKIND) { const tg = (m[2].tags || []).find(x => x[0] === 't'); if (tg && this.subs.has(tg[1])) this.onMsg(tg[1], m[2].content); }
      else if (m[0] === 'OK' && m[2] === false) { this.rejected++; if (/rate|limit|slow/i.test(m[3])) this.mute = Date.now() + 60000; log('relay rejected', this.url, String(m[3]).slice(0, 80)); }
      else if (m[0] === 'NOTICE' || m[0] === 'CLOSED') log('relay note', this.url, String(m[m.length - 1]).slice(0, 80)); };
    ws.onclose = () => { const was = this.ok; this.ok = false; if (was) { log('relay down', this.url); this.onState(); } this.schedule(); };
    ws.onerror = () => { };
  }
  schedule() { if (this.closed) return; clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(30000, this.backoff * 2); }
  raw(a) { try { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(a)); return true; } } catch (e) { } return false; }
  req(t, id) { this.raw(['REQ', id, { kinds: [NKIND], '#t': [t], since: Math.floor(Date.now() / 1000) - 30 }]); }
  subscribe(t) { if (this.subs.has(t)) return; const id = 'tvc' + rnd(10, ALPHA); this.subs.set(t, id); if (this.ok) this.req(t, id); }
  unsubscribe(t) { const id = this.subs.get(t); if (!id) return; this.subs.delete(t); if (this.ok) this.raw(['CLOSE', id]); }
  publish(t, msg) { // the other relays carry the load while one is rate-limiting us
    if (!this.ok || Date.now() < this.mute) return false;
    const now = Date.now(); this.tokens = Math.min(12, this.tokens + (now - this.tokT) / 1500); this.tokT = now; if (this.tokens < 1) return false; this.tokens--;
    Nostr.event(t, msg).then(ev => { if (this.raw(['EVENT', ev])) this.sent++; }).catch(e => log('nostr sign', e.message)); return true; }
  static event(t, content) { // one signed event per message, shared by all relays
    const k = t + '\u0000' + Math.floor(Date.now() / 1000) + '\u0000' + content; if (Nostr.last && Nostr.last.k === k) return Nostr.last.p;
    const p = (async () => { if (!nkey) nkey = schnorr.keypair(); const ev = { pubkey: nkey.pub, created_at: Math.floor(Date.now() / 1000), kind: NKIND, tags: [['t', t]], content };
      ev.id = schnorr.toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]))))); ev.sig = await schnorr.sign(ev.id, nkey); return ev; })();
    Nostr.last = { k, p }; return p;
  }
  close() { this.closed = true; clearTimeout(this.retry); this.ok = false; try { this.ws.close(); } catch (e) { } }
}
// one shared relay: both brokers at once (both devices meet on whichever works), messages de-duplicated
const relay = {
  clients: null, handlers: new Map(),
  parts: new Map(),
  init() { if (this.clients) return; const on = (t, m) => this.got(t, m), st = () => ui.refresh();
    this.clients = (schnorr ? cfg.nostr.map(u => new Nostr(u, on, st)) : []).concat(cfg.brokers.map(u => new Mqtt(u, on, st))); },
  got(t, m) { // reassemble chunked messages (relays cap event size); duplicates from several relays are dropped by the room
    if (m.charAt(0) === '~') { const a = m.split('|', 4); const id = a[0], i = +a[1], n = +a[2], body = m.slice(a[0].length + a[1].length + a[2].length + 3); let e = this.parts.get(id); if (!e) { e = { n, got: {}, c: 0, at: Date.now() }; this.parts.set(id, e); } if (e.got[i] == null) { e.got[i] = body; e.c++; } if (e.c < e.n) { if (this.parts.size > 50) for (const [k, v] of this.parts) if (Date.now() - v.at > 60000) this.parts.delete(k); return; } this.parts.delete(id); let s = ''; for (let j = 0; j < n; j++) s += e.got[j]; m = s; }
    const h = this.handlers.get(t); if (h) h(m); },
  get ok() { return !!this.clients && this.clients.some(c => c.ok); },
  subscribe(t, h) { this.init(); this.handlers.set(t, h); this.clients.forEach(c => c.subscribe(t)); },
  unsubscribe(t) { this.handlers.delete(t); if (this.clients) this.clients.forEach(c => c.unsubscribe(t)); },
  publish(t, m) { this.init(); const CH = 24000; const msgs = []; if (m.length <= CH) msgs.push(m); else { const id = '~' + rnd(8, ALPHA), n = Math.ceil(m.length / CH); for (let i = 0; i < n; i++) msgs.push(id + '|' + i + '|' + n + '|' + m.slice(i * CH, (i + 1) * CH)); }
    let n = 0; this.clients.forEach(c => { let ok = false; for (const x of msgs) ok = c.publish(t, x) || ok; if (ok) n++; });
    if (!n && this.ok) { this.q.push([t, m]); if (this.q.length > 30) this.q.shift(); clearTimeout(this.qT); this.qT = setTimeout(() => { const q = this.q; this.q = []; q.forEach(([a, b]) => this.publish(a, b)); }, 1600); }
    return n; },
  q: [], qT: null,
  close() { if (this.clients) this.clients.forEach(c => c.close()); this.clients = null; }
};

// ---------------------------------------------------------------- encrypted room for one pairing secret
class Room {
  constructor(secret, onMsg) { this.secret = secret; this.onMsg = onMsg; this.conns = new Set(); this.peers = new Map(); this.seen = new Set(); this.seenQ = []; this.peer = null; this.host = false; this.closed = false; }
  async start() {
    this.key = await keyFromSecret(this.secret);
    this.topic = 'tvc3/r/' + (await sha(this.secret + '|topic')).slice(0, 32);
    this.peerId = 'tvc3-' + (await sha(this.secret + '|peer')).slice(0, 26);
    relay.subscribe(this.topic, m => this.recv(m, 'relay'));
    if (cfg.peerjs && window.Peer) setTimeout(() => this.p2p(ROLE !== 'display' && ROLE !== 'normal'), ROLE === 'display' ? 0 : 400);
    this.hb = setInterval(() => { this.send({ k: 'ping', dg: digest() }); ui.refresh(); }, 15000);
    const hi = () => this.send({ k: 'hello', dg: digest() }); hi(); this.hiT = [setTimeout(hi, 2500), setTimeout(hi, 7000)];
  }
  // whoever owns the room's peer id is the P2P hub; everyone else dials it (falls back to relay)
  p2p(preferClient) {
    if (this.closed) return;
    const claim = () => {
      const p = this.peer = new window.Peer(this.peerId, { debug: 0 }); this.host = true;
      p.on('open', () => { log('p2p hub open'); ui.refresh(); });
      p.on('connection', c => this.wire(c));
      p.on('error', e => { if (e.type === 'unavailable-id') { p.destroy(); if (this.peer === p) dial(); } else log('p2p hub error', e.type); });
      p.on('disconnected', () => { if (!p.destroyed) setTimeout(() => { try { p.reconnect(); } catch (er) { } }, 3000); });
    };
    let fails = 0;
    const dial = () => {
      if (this.closed) return;
      const p = this.peer = new window.Peer({ debug: 0 }); this.host = false;
      const go = () => { if (this.closed || this.peer !== p || [...this.conns].some(c => c.open)) return; const c = p.connect(this.peerId, { reliable: true }); this.wire(c); };
      p.on('open', go);
      p.on('error', e => { if (e.type === 'peer-unavailable') { if (++fails >= 2 && !this.closed) { p.destroy(); fails = 0; claim(); } } else log('p2p error', e.type); });
      p.on('disconnected', () => { if (!p.destroyed) setTimeout(() => { try { p.reconnect(); } catch (er) { } }, 3000); });
      clearInterval(this.dialT); this.dialT = setInterval(() => { if (!p.destroyed && p.open) go(); }, 8000);
    };
    preferClient ? dial() : claim();
  }
  wire(c) {
    c.on('open', () => { this.conns.add(c); log('p2p link open'); ui.refresh(); this.send({ k: 'hello', dg: digest() }); });
    c.on('data', d => { if (typeof d === 'string') this.recv(d, 'p2p', c); });
    const gone = e => { if (e && e.type) log('p2p link error', e.type); if (this.conns.delete(c)) { log('p2p link closed'); ui.refresh(); } };
    c.on('close', gone); c.on('error', gone);
    c.on('iceStateChanged', st => { if (st === 'failed' || st === 'disconnected') log('p2p ice', st); });
  }
  activePeers() { const now = Date.now(); return [...this.peers.entries()].filter(([, p]) => now - p.last < 45000); }
  get p2pOpen() { return [...this.conns].some(c => c.open); }
  async send(obj) {
    if (this.closed) return;
    obj.mid = rnd(10, ALPHA); obj.dev = DEV; obj.role = ROLE; obj.at = Date.now();
    const s = await seal(this.key, obj);
    const p2pDevs = new Set(); for (const c of this.conns) if (c.open) { try { c.send(s); if (c.dev) p2pDevs.add(c.dev); } catch (e) { } }
    const act = this.activePeers();
    if (obj.k === 'hello' || obj.k === 'ping' || !act.length || act.some(([d]) => !p2pDevs.has(d))) relay.publish(this.topic, s);
  }
  async recv(s, via, conn) {
    let o; try { o = await unseal(this.key, s); } catch (e) { return; } // not for us / tampered
    if (!o || o.dev === DEV || this.seen.has(o.mid)) return;
    this.seen.add(o.mid); this.seenQ.push(o.mid); if (this.seenQ.length > 600) this.seen.delete(this.seenQ.shift());
    if (conn) conn.dev = o.dev;
    const known = this.peers.has(o.dev);
    this.peers.set(o.dev, { last: Date.now(), role: o.role, via });
    if (!known) ui.refresh();
    this.onMsg(o, via);
  }
  close() { this.closed = true; clearInterval(this.hb); clearInterval(this.dialT); (this.hiT || []).forEach(clearTimeout); relay.unsubscribe(this.topic); for (const c of this.conns) try { c.close(); } catch (e) { } if (this.peer) try { this.peer.destroy(); } catch (e) { } }
}

// ---------------------------------------------------------------- state sync (last-writer-wins per item)
let meta = api.lsGet(LS.meta, null) || { d: {}, f: {}, v: null, clock: 0 };
const saveMeta = () => api.lsSet(LS.meta, meta);
const clock = () => { meta.clock = Math.max(Date.now(), (meta.clock || 0) + 1); return meta.clock; };
const observe = ts => { if (ts > (meta.clock || 0)) meta.clock = ts; };
const newer = (ts, h, cur) => !cur || ts > cur[0] || (ts === cur[0] && h > cur[1]);
const hashD = d => { const s = api.sanitize([d])[0]; return s ? fnv(JSON.stringify(s)) : null; };
function drawingSyms() { const out = new Set([api.S.sym]); for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.indexOf('tvc3_drawings_') === 0) out.add(k.slice(14)); } Object.keys(meta.d).forEach(s => out.add(s)); return [...out]; }
const drawingsOf = sym => sym === api.S.sym ? api.S.drawings : api.sanitize(api.lsGet(api.dkey(sym), []));
// existing local data joins the set with an "old" timestamp, so pairing merges (union) instead of overwriting
function seed() {
  for (const sym of drawingSyms()) { const m = meta.d[sym] = meta.d[sym] || {}; for (const d of drawingsOf(sym)) if (!m[d.id]) m[d.id] = [1, hashD(d)]; }
  for (const sym of drawingSyms()) { const f = api.lsGet(api.akey(sym), null); if (f && !meta.f[sym]) meta.f[sym] = [1, fnv(JSON.stringify(f))]; }
  if (!meta.v) meta.v = [ROLE === 'display' ? 2 : 1, fnv(JSON.stringify(api.view()))];
  // forget deletions older than 30 days
  const old = Date.now() - 30 * 864e5; for (const sym in meta.d) for (const id in meta.d[sym]) { const e = meta.d[sym][id]; if (e[1] === 0 && e[0] < old) delete meta.d[sym][id]; }
  saveMeta();
}
let pend = { d: [], f: [], v: null }, flushT = null;
const queue = () => { if (!flushT) flushT = setTimeout(flush, room && room.p2pOpen ? 60 : 300); }; // relay-only: coalesce more (relays rate-limit)
// digest of everything we know (ids, timestamps, hashes): equal digests = identical state, so no full exchange is needed
function digest() { const parts = []; for (const sym of Object.keys(meta.d).sort()) { const m = meta.d[sym]; for (const id of Object.keys(m).sort()) parts.push(sym + id + m[id][0] + m[id][1]); } for (const sym of Object.keys(meta.f).sort()) parts.push(sym + meta.f[sym].join()); parts.push(meta.v ? meta.v.join() : ''); return fnv(parts.join('|')); }
function flush() { flushT = null; if (!room) { pend = { d: [], f: [], v: null }; return; } const p = pend; pend = { d: [], f: [], v: null }; if (!p.d.length && !p.f.length && !p.v) return; room.send({ k: 'ops', d: p.d, f: p.f, v: p.v }); }
function localDrawings() {
  const sym = api.S.sym, m = meta.d[sym] = meta.d[sym] || {}, cur = new Map(api.S.drawings.map(d => [d.id, d]));
  let n = 0;
  for (const [id, d] of cur) { const h = hashD(d); if (!m[id] || m[id][1] !== h) { const ts = clock(); m[id] = [ts, h]; pend.d.push([sym, id, ts, d]); n++; } }
  for (const id in m) if (m[id][1] !== 0 && !cur.has(id)) { const ts = clock(); m[id] = [ts, 0]; pend.d.push([sym, id, ts, null]); n++; }
  if (n) { saveMeta(); queue(); }
}
function localFindings() { const sym = api.S.sym, f = api.lsGet(api.akey(sym), null), h = fnv(JSON.stringify(f)); if (meta.f[sym] && meta.f[sym][1] === h) return; const ts = clock(); meta.f[sym] = [ts, h]; saveMeta(); pend.f.push([sym, ts, f]); queue(); }
function localView() { const v = api.view(), h = fnv(JSON.stringify(v)); if (meta.v && meta.v[1] === h) return; const ts = clock(); meta.v = [ts, h]; saveMeta(); pend.v = [ts, v]; queue(); }
function applyOps(o) {
  const bySym = {};
  for (const [sym, id, ts, d] of o.d || []) {
    if (!/^[A-Z0-9]{2,20}$/.test(sym)) continue; observe(ts);
    const m = meta.d[sym] = meta.d[sym] || {}, h = d ? hashD(d) : 0; if (d && !h) continue;
    if (newer(ts, h, m[id])) { m[id] = [ts, h]; (bySym[sym] = bySym[sym] || []).push({ id, d }); }
  }
  for (const [sym, ts, f] of o.f || []) { if (!/^[A-Z0-9]{2,20}$/.test(sym)) continue; observe(ts); const h = fnv(JSON.stringify(f)); if (newer(ts, h, meta.f[sym])) { meta.f[sym] = [ts, h]; api.applyFindings(sym, f); } }
  saveMeta();
  for (const sym in bySym) api.applyDrawingOps(sym, bySym[sym]);
  if (o.v) { const [ts, v] = o.v; observe(ts); const h = fnv(JSON.stringify(v)); if (newer(ts, h, meta.v)) { meta.v = [ts, h]; saveMeta(); api.applyView(v).catch(e => log('view apply', e.message)); } }
}
function fullState() {
  const d = [];
  for (const sym of drawingSyms()) { const m = meta.d[sym] || {}, cur = new Map(drawingsOf(sym).map(x => [x.id, x])); for (const id in m) d.push([sym, id, m[id][0], m[id][1] === 0 ? null : (cur.get(id) || null)]); }
  const f = []; for (const sym in meta.f) f.push([sym, meta.f[sym][0], api.lsGet(api.akey(sym), null)]);
  return { k: 'full', dg: digest(), d: d.filter(x => x[3] || meta.d[x[0]][x[1]][1] === 0), f, v: meta.v ? [meta.v[0], api.view()] : null };
}
const sentFull = new Map();
function sendFull(to) { const t = sentFull.get(to) || 0; if (Date.now() - t < 4000) return; sentFull.set(to, Date.now()); room.send(fullState()); }
function onMsg(o) {
  switch (o.k) {
    case 'hello': case 'ping': if (o.dg !== digest()) sendFull(o.dev); break;
    case 'full': applyOps(o); stats.fulls++; if (o.dg !== digest()) sendFull(o.dev); break;
    case 'ops': applyOps(o); stats.ops++; break;
    case 'hl': api.applyHighlight(o.sym, o.g); break;
    case 'voice': if (window.TVVoice && TVVoice.showRemote) TVVoice.showRemote(o.e); break;
    case 'bye': if (room) { room.peers.delete(o.dev); } break;
    case 'unpair': stopRoom(); localStorage.removeItem(LS.pair); api.flash('The TV reset its pairing – pair this device again'); break;
  }
  ui.refresh();
}
const stats = { fulls: 0, ops: 0 };
api.bus.addEventListener('drawings', () => { if (room) localDrawings(); });
api.bus.addEventListener('findings', () => { if (room) localFindings(); });
api.bus.addEventListener('view', () => { if (room) setTimeout(localView, 0); });
api.bus.addEventListener('hl', () => { if (room) room.send({ k: 'hl', sym: api.S.sym, g: api.S.hl || null }); });
window.addEventListener('tvc:voice', e => { if (room) room.send({ k: 'voice', e: e.detail }); });
setInterval(() => { if (room) localView(); }, 3000);

// ---------------------------------------------------------------- pairing
let room = null;
const pairing = () => api.lsGet(LS.pair, null);
async function startRoom() {
  stopRoom(); const p = pairing(); if (!p || !p.secret) { ui.refresh(); return; }
  seed(); room = new Room(p.secret, onMsg); await room.start(); localDrawings(); localFindings(); localView(); ui.refresh();
}
function stopRoom() { if (room) { room.close(); room = null; } ui.refresh(); }
function setSecret(secret) { api.lsSet(LS.pair, { secret, since: Date.now() }); return startRoom(); }
function newSecret() { return setSecret(rnd(22, ALPHA)); }
// host side: while the pairing screen is open, answer code requests with the (encrypted) secret
let host = null;
async function openHost() {
  if (!pairing()) await newSecret();
  closeHost();
  const code = rnd(6, CODEA), key = await keyFromCode(code), h = await sha(code + '|pair'), topic = 'tvc3/p/' + h.slice(0, 32), pid = 'tvc3-p-' + h.slice(32, 56);
  const me = host = { code, topic, until: Date.now() + 10 * 60000, peer: null };
  const answer = async (req, reply) => { if (host !== me || Date.now() > me.until) return; let r; try { r = await unseal(key, req); } catch (e) { return; } if (!r || r.k !== 'pairReq') return; log('pair request'); reply(await seal(key, { k: 'pairOk', nonce: r.nonce, secret: pairing().secret })); ui.paired(r.name); };
  relay.subscribe(topic, m => answer(m, s => relay.publish(topic + '/r', s)));
  if (cfg.peerjs && window.Peer) { try { const p = me.peer = new window.Peer(pid, { debug: 0 }); p.on('connection', c => c.on('data', d => answer(d, s => c.send(s)))); p.on('error', e => log('pair peer', e.type)); } catch (e) { } }
  return me;
}
function closeHost() { if (host) { relay.unsubscribe(host.topic); if (host.peer) try { host.peer.destroy(); } catch (e) { } host = null; } }
async function pairWithCode(code) {
  code = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error('The code is 6 letters/digits, as shown on the TV');
  const key = await keyFromCode(code), h = await sha(code + '|pair'), topic = 'tvc3/p/' + h.slice(0, 32), pid = 'tvc3-p-' + h.slice(32, 56), nonce = rnd(12, ALPHA);
  const req = await seal(key, { k: 'pairReq', nonce, name: ROLE });
  return new Promise((resolve, reject) => {
    let done = false, peer = null, iv = null;
    const finish = (err, secret) => { if (done) return; done = true; clearInterval(iv); clearTimeout(to); relay.unsubscribe(topic + '/r'); if (peer) try { peer.destroy(); } catch (e) { } err ? reject(err) : resolve(secret); };
    const got = async s => { try { const r = await unseal(key, s); if (r && r.k === 'pairOk' && r.nonce === nonce && /^[a-z2-9]{22}$/.test(r.secret)) finish(null, r.secret); } catch (e) { } };
    relay.subscribe(topic + '/r', got);
    iv = setInterval(() => relay.publish(topic, req), 1500); setTimeout(() => relay.publish(topic, req), 300);
    if (cfg.peerjs && window.Peer) { try { peer = new window.Peer({ debug: 0 }); peer.on('open', () => { const c = peer.connect(pid, { reliable: true }); c.on('open', () => c.send(req)); c.on('data', got); }); peer.on('error', () => { }); } catch (e) { } }
    const to = setTimeout(() => finish(new Error('No display answered. Open the pairing screen on the TV and check the code.')), 25000);
  }).then(setSecret);
}

// ---------------------------------------------------------------- UI
const ui = {
  status() {
    if (!pairing()) return { cls: 'off', txt: 'Not paired' };
    if (!room) return { cls: 'wait', txt: 'Starting…' };
    const n = room.activePeers().length, via = room.p2pOpen ? 'P2P' : relay.ok ? 'Relay' : null;
    if (!via) return { cls: 'err', txt: 'Offline – reconnecting' };
    return n ? { cls: 'ok', txt: `Synced · ${n} device${n > 1 ? 's' : ''} · ${via}` } : { cls: 'wait', txt: `Waiting for the other device · ${via}` };
  },
  refresh() {
    const s = ui.status(), pill = $('syncPill'); if (!pill) return;
    pill.dataset.s = s.cls; $('syncTxt').textContent = s.txt;
    const ps = $('pStatus'); if (ps) ps.textContent = s.txt;
    document.body.classList.toggle('paired', !!pairing());
    if ($('pUnpair')) $('pUnpair').style.display = pairing() ? '' : 'none';
    if (ROLE === 'display' && room && room.activePeers().length && $('pairModal').classList.contains('on') && $('pairModal').dataset.auto === '1') closePair();
  },
  paired(name) { const e = $('pMsg'); if (e) e.textContent = `✓ ${name === 'remote' ? 'Phone' : 'Device'} paired`; setTimeout(() => { if (ROLE === 'display' && $('pairModal').dataset.auto === '1') closePair(); }, 2500); }
};
function qrSvg(text) {
  if (!window.qrcode) return '';
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), m = 2; let p = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) p += `M${c + m} ${r + m}h1v1h-1z`;
  return `<svg viewBox="0 0 ${n + 2 * m} ${n + 2 * m}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${p}" fill="#000"/></svg>`;
}
const baseUrl = () => location.origin + location.pathname;
async function openPair(auto) {
  const m = $('pairModal'); m.dataset.auto = auto ? '1' : ''; m.classList.add('on'); $('pMsg').textContent = '';
  const h = await openHost(); const secret = pairing().secret;
  const url = `${baseUrl()}?mode=remote&pair=${secret}`;
  $('qr').innerHTML = qrSvg(url); $('pcode').textContent = h.code.slice(0, 3) + ' ' + h.code.slice(3);
  $('purl').textContent = `${baseUrl().replace(/^https?:\/\//, '')}?pair=${h.code}`;
  ui.refresh();
}
function closePair() { $('pairModal').classList.remove('on'); closeHost(); }
function bindUi() {
  if (!$('syncPill')) return;
  $('syncPill').onclick = () => openPair(false);
  $('pairModal').addEventListener('click', e => { if (e.target === $('pairModal') || e.target.closest('[data-close]')) closePair(); });
  $('pGo').onclick = async () => { const v = $('pIn').value; $('pMsg').textContent = 'Pairing…'; try { await pairWithCode(v); $('pMsg').textContent = '✓ Paired – this device now follows the TV'; $('pIn').value = ''; } catch (e) { $('pMsg').textContent = '✗ ' + e.message; } };
  $('pIn').addEventListener('keydown', e => { if (e.key === 'Enter') $('pGo').click(); });
  $('pUnpair').onclick = async () => { if (room) await room.send({ k: 'bye' }); stopRoom(); closeHost(); api.lsSet(LS.pair, null); localStorage.removeItem(LS.pair); $('pMsg').textContent = 'This device is no longer paired.'; ui.refresh(); };
  $('pReset').onclick = async () => { if (room) await room.send({ k: 'unpair' }); await newSecret(); await openPair(false); $('pMsg').textContent = 'New secret created – previously paired devices are disconnected. Pair again with the new code.'; };
  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { api.lsSet('tvc3_mode', b.dataset.mode); location.href = baseUrl() + '?mode=' + b.dataset.mode; });
  // display (TV) helpers
  if ($('fsBtn')) $('fsBtn').onclick = () => { const d = document.documentElement, f = d.requestFullscreen || d.webkitRequestFullscreen; if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document); else if (f) f.call(d); else api.flash('Fullscreen is not available in this browser'); };
  const kiosk = on => { document.body.classList.toggle('kiosk', on); api.lsSet('tvc3_kiosk', on); window.dispatchEvent(new Event('resize')); };
  if ($('kioskBtn')) $('kioskBtn').onclick = () => kiosk(true);
  if ($('kioskOff')) $('kioskOff').onclick = () => kiosk(false);
  if (ROLE === 'display') {
    if (api.lsGet('tvc3_kiosk', false)) document.body.classList.add('kiosk');
    api.setChartFont(16);
    let idle; const wake = () => { document.body.classList.remove('idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('idle'), 4000); };
    ['mousemove', 'keydown', 'pointerdown'].forEach(ev => document.addEventListener(ev, wake, true)); wake();
    document.addEventListener('keydown', e => { if (e.target.matches && e.target.matches('input,textarea,select')) return; if (e.key === 'k' || e.key === 'K') kiosk(!document.body.classList.contains('kiosk')); if (e.key === 'p' || e.key === 'P') openPair(false); }, true);
  }
  // phone remote panel
  const R = $('remote'); if (R) {
    R.addEventListener('click', async e => {
      const b = e.target.closest('button'); if (!b) return; const T = window.chartTools;
      try {
        if (b.dataset.sym) await T.setSymbol(b.dataset.sym);
        else if (b.dataset.tf) await T.setTimeframe(b.dataset.tf);
        else if (b.dataset.ind) { const k = b.dataset.ind; T.listIndicators().includes(k) ? T.removeIndicator(k) : T.addIndicator(k); }
        else if (b.dataset.an) { const r = b.dataset.an === 'clear' ? T.clearDrawings({ source: 'ai' }) : T[b.dataset.an](); api.flash(r && r.message ? r.message : 'Done'); }
        else if (b.dataset.act === 'undo') T.undo(); else if (b.dataset.act === 'redo') T.redo();
        else if (b.dataset.act === 'chart') { document.body.classList.toggle('nochart'); api.lsSet('tvc3_nochart', document.body.classList.contains('nochart')); window.dispatchEvent(new Event('resize')); }
      } catch (err) { api.flash(err.message); }
      markChips();
    });
    if (api.lsGet('tvc3_nochart', false)) document.body.classList.add('nochart');
    const markChips = () => { const v = api.view(); R.querySelectorAll('[data-sym]').forEach(b => b.classList.toggle('on', b.dataset.sym === v.sym)); R.querySelectorAll('[data-tf]').forEach(b => b.classList.toggle('on', b.dataset.tf === v.tf)); R.querySelectorAll('[data-ind]').forEach(b => b.classList.toggle('on', v.ind.includes(b.dataset.ind))); };
    api.bus.addEventListener('view', () => setTimeout(markChips, 0)); setInterval(markChips, 1500); markChips();
  }
}

// ---------------------------------------------------------------- start
bindUi();
(async () => {
  const q = new URLSearchParams(location.search), pr = q.get('pair');
  if (pr) { q.delete('pair'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '')); }
  if (pr && /^[a-z2-9]{22}$/.test(pr)) { await setSecret(pr); api.flash('Paired with the TV'); }
  else if (pr && pr.length === 6) { $('pairModal').classList.add('on'); $('pIn').value = pr.toUpperCase(); $('pGo').click(); startRoom(); }
  else await startRoom();
  if (ROLE === 'display' && (!pairing() || !api.lsGet('tvc3_paired_once', false))) openPair(true);
  if (ROLE === 'display') { const t = setInterval(() => { if (room && room.activePeers().length) { api.lsSet('tvc3_paired_once', true); clearInterval(t); } }, 2000); }
  ui.refresh();
})();
setInterval(() => ui.refresh(), 5000);
window.addEventListener('pagehide', () => { if (room) room.close(); relay.close(); });

window.TVSync = { _nostrEvent: (t, c) => Nostr.event(t, c), cfg, DEV, ROLE, get room() { return room; }, relay, pairWithCode, openPair, closePair, startRoom, stopRoom, newSecret, setSecret, get meta() { return meta; }, stats, status: () => ui.status(), log: cfg.log, fullState, _sha: sha };
})();
