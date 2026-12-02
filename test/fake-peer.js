// A stand-in for PeerJS, for the network tests. Pages of one origin find each other over a
// BroadcastChannel, so two iframes of the test harness can host and join just as two phones would.
// It copies the parts of the PeerJS API the game uses, and adds window.__fake to break things on purpose:
//   dropAll()      every open connection of this page closes at both ends, as when a link dies
//   stall()        every open connection silently stops carrying data, with no close event
//   offline(ms)    the page loses the broker and its connections, and cannot reach either for ms
//   bytes          a count of the bytes this page has sent over its connections
(function () {
  'use strict';
  const bus = new BroadcastChannel('fake-peerjs');
  const peers = new Map();          // id -> Peer living in this page
  const conns = new Map();          // connection id -> DataConnection end living in this page
  const fake = { bytes: 0, offlineUntil: 0, sent: [] };
  window.__fake = fake;
  const isOffline = () => performance.now() < fake.offlineUntil;
  const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);

  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    off(ev, fn) { this._h[ev] = (this._h[ev] || []).filter((f) => f !== fn); return this; }
    _emit(ev, ...a) { for (const fn of (this._h[ev] || []).slice()) { try { fn(...a); } catch (e) { setTimeout(() => { throw e; }); } } }
  }

  class DataConnection extends Emitter {
    constructor(peer, remote, cid, options) {
      super();
      this.provider = peer; this.peer = remote; this.connectionId = cid; this.open = false;
      this.serialization = (options && options.serialization) || 'binary';
      this.stalled = false; this.closed = false;
      conns.set(cid, this);
    }
    send(data) {
      if (!this.open) return;
      // PeerJS sends what its serializer can carry; JSON is the strictest of them, so the test uses it.
      const text = JSON.stringify(data);
      fake.bytes += text.length;
      fake.sent.push({ t: performance.now(), n: text.length });
      if (this.stalled || isOffline()) return;
      bus.postMessage({ t: 'data', cid: this.connectionId, to: this.peer, text });
    }
    close() { this._close(true); }
    _close(tell) {
      if (this.closed) return;
      this.closed = true; this.open = false;
      conns.delete(this.connectionId);
      if (tell) bus.postMessage({ t: 'close', cid: this.connectionId, to: this.peer });
      setTimeout(() => this._emit('close'), 0);
    }
  }

  class Peer extends Emitter {
    constructor(id) {
      super();
      if (typeof id === 'object') id = undefined;
      this.id = null; this.open = false; this.disconnected = false; this.destroyed = false;
      this._want = id || rid();
      setTimeout(() => this._claim(), 20);
    }
    _claim() {
      if (this.destroyed) return;
      if (isOffline()) { this._emit('error', { type: 'network', message: 'offline' }); this.disconnected = true; this._emit('disconnected', this._want); return; }
      const id = this._want;
      let taken = false;
      const listen = (e) => { if (e.data && e.data.t === 'taken' && e.data.id === id) taken = true; };
      bus.addEventListener('message', listen);
      bus.postMessage({ t: 'claim', id });
      setTimeout(() => {
        bus.removeEventListener('message', listen);
        if (this.destroyed) return;
        if (taken || (peers.has(id) && peers.get(id) !== this)) { this._emit('error', { type: 'unavailable-id', message: 'ID "' + id + '" is taken' }); return; }
        this.id = id; this.open = true; this.disconnected = false;
        peers.set(id, this);
        this._emit('open', id);
      }, 150);
    }
    connect(remote, options) {
      const c = new DataConnection(this, remote, rid(), options);
      if (isOffline() || this.disconnected) {
        setTimeout(() => this._emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer ' + remote }), 300);
        return c;
      }
      let answered = false;
      const listen = (e) => {
        const m = e.data;
        if (!m || m.cid !== c.connectionId) return;
        if (m.t === 'accept') { answered = true; bus.removeEventListener('message', listen); if (!c.closed) { c.open = true; c._emit('open'); } }
      };
      bus.addEventListener('message', listen);
      bus.postMessage({ t: 'conn', cid: c.connectionId, from: this.id, to: remote, serialization: c.serialization });
      setTimeout(() => {
        if (answered) return;
        bus.removeEventListener('message', listen);
        conns.delete(c.connectionId);
        this._emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer ' + remote });
      }, 600);
      return c;
    }
    disconnect() {
      if (this.disconnected || this.destroyed) return;
      this.disconnected = true; this.open = false;
      if (this.id && peers.get(this.id) === this) peers.delete(this.id);
      this._emit('disconnected', this.id);
    }
    reconnect() {
      if (this.destroyed || !this.disconnected) return;
      if (isOffline()) { setTimeout(() => this._emit('error', { type: 'network', message: 'Lost connection to server.' }), 50); return; }
      this._want = this.id || this._want;
      this._claim();
    }
    destroy() {
      if (this.destroyed) return;
      for (const c of Array.from(conns.values())) if (c.provider === this) c._close(true);
      this.disconnect();
      this.destroyed = true;
      this._emit('close');
    }
  }

  bus.addEventListener('message', (e) => {
    const m = e.data;
    if (!m) return;
    if (m.t === 'claim') { const p = peers.get(m.id); if (p && !p.destroyed && !p.disconnected) bus.postMessage({ t: 'taken', id: m.id }); return; }
    if (isOffline()) return;
    if (m.t === 'conn') {
      const p = peers.get(m.to);
      if (!p || p.destroyed || p.disconnected) return;
      const c = new DataConnection(p, m.from, m.cid, { serialization: m.serialization });
      p._emit('connection', c);
      // Open this end first, so nothing the caller sends on its 'open' can arrive before it.
      c.open = true;
      setTimeout(() => { if (!c.closed) c._emit('open'); }, 0);
      bus.postMessage({ t: 'accept', cid: m.cid });
      return;
    }
    const c = conns.get(m.cid);
    if (!c) return;
    if (m.t === 'data') { if (!c.stalled && c.open) c._emit('data', JSON.parse(m.text)); }
    else if (m.t === 'close') c._close(false);
  });

  fake.dropAll = () => { for (const c of Array.from(conns.values())) c._close(true); };
  fake.stall = () => { for (const c of conns.values()) { c.stalled = true; bus.postMessage({ t: 'stall', cid: c.connectionId }); } };
  bus.addEventListener('message', (e) => { if (e.data && e.data.t === 'stall') { const c = conns.get(e.data.cid); if (c) c.stalled = true; } });
  fake.offline = (ms) => {
    fake.offlineUntil = performance.now() + ms;
    for (const c of Array.from(conns.values())) c._close(true);
    for (const p of peers.values()) p.disconnect();
  };
  fake.goodbye = () => { for (const c of Array.from(conns.values())) c._close(true); };
  window.addEventListener('pagehide', () => { for (const c of Array.from(conns.values())) c._close(true); });
  window.Peer = Peer;
})();
