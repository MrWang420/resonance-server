'use strict';
const http = require('http');
const { WebSocketServer } = require('ws');
const { Store } = require('./store.js');
const { Accounts } = require('./accounts.js');
const { Auth } = require('./auth.js');
const { Hub, PROTO } = require('./hub.js');
const { Problem } = require('./logins.js');
const pages = require('./pages.js');
const PROXY = process.env.TRUST_PROXY === '1' || !!process.env.RENDER;
const ip = q => PROXY ? String(q.headers['x-forwarded-for'] || '').split(',')[0].trim() || q.socket.remoteAddress : q.socket.remoteAddress;
/* simple per-key token buckets */
class Limit { constructor(rate, burst) { this.r = rate; this.b = burst; this.m = new Map(); setInterval(() => { const n = Date.now(); for (const [k, v] of this.m) if (n - v.t > 6e5) this.m.delete(k); }, 6e4).unref(); } ok(k) { const n = Date.now(), v = this.m.get(k) || { n: this.b, t: n }; v.n = Math.min(this.b, v.n + (n - v.t) / 1000 * this.r); v.t = n; this.m.set(k, v); if (v.n < 1) return false; v.n--; return true; } }
async function start(port = process.env.PORT || 8080) {
  const store = await new Store().open(), acc = new Accounts(store), auth = new Auth(acc), hub = new Hub(acc, auth); await hub.init();
  const web = new Limit(5, +process.env.WEB_BURST || 120), guests = new Limit(1 / 60, +process.env.GUEST_BURST || 12), sockets = new Limit(1, 30);
  const base = q => process.env.PUBLIC_URL ? process.env.PUBLIC_URL.replace(/\/$/, '') : process.env.RENDER_EXTERNAL_URL || `${PROXY ? 'https' : 'http'}://${q.headers.host}`;
  const body = q => new Promise((ok, no) => { let s = ''; q.on('data', d => { s += d; if (s.length > 8192) { no(Error('large')); q.destroy(); } }); q.on('end', () => ok(s)); q.on('error', no); });
  const html = (r, h, code = 200) => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'" }); r.end(h); };
  const json = (r, o, code = 200) => { r.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); r.end(JSON.stringify(o)); };
  const app = q => 'resonance://auth?' + new URLSearchParams(q);
  const srv = http.createServer(async (q, r) => {
    try {
      const url = new URL(q.url, 'http://x'), p = url.pathname, who = ip(q);
      if (q.method === 'OPTIONS') { r.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST', 'access-control-max-age': '86400' }); return r.end(); }
      if (p === '/health') return json(r, { ok: true });
      if (!web.ok(who)) return json(r, { error: 'Too many requests. Wait a moment.' }, 429);
      if (q.method === 'GET' || q.method === 'HEAD') {
        if (p === '/') return html(r, pages.home(base(q), hub.conns.size));
        if (p === '/info') return json(r, { game: 'resonance', proto: PROTO, providers: auth.enabled(), accounts: true, online: hub.conns.size, modes: hub.counts() });
        if (p === '/privacy') return html(r, pages.privacy());
        if (p === '/delete-account') return html(r, pages.remove(auth.enabled().map(k => [k, auth.label(k)])));
        let m = /^\/auth\/(google|facebook|x)(\/callback)?$/.exec(p);
        if (m && !m[2]) { const to = auth.begin(m[1], url.searchParams, base(q)); if (!to) return html(r, pages.failed('That sign-in is not available on this server.'), 400); r.writeHead(302, { location: to, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }); return r.end(); }
        if (m) { const x = await auth.finish(m[1], url.searchParams, base(q)); if (x.error) return html(r, pages.failed(x.error, x.back ? app({ error: '1' }) : ''), 400); if ('remove' in x) return html(r, pages.confirm(x.remove)); return html(r, pages.returning(app({ code: x.code }))); }
      }
      if (q.method === 'POST') {
        if (p === '/account/delete') { const c = auth.codes.take(new URLSearchParams(await body(q)).get('code') || ''), a = c && c.remove ? await acc.get(c.remove) : null; if (a) { const g = hub.matches.get(hub.byPlayer.get(a.id)); if (g) g.forfeit(g.seatOf(a.id), `${a.name} left.`); hub.sendTo(a.id, { t: 'deleted' }); await hub.dropAccount(a); } return html(r, pages.removed(!!a)); }
        if (p === '/account/find') { const f = new URLSearchParams(await body(q)); try { const { a } = await hub.logins.verify(f.get('user') || '', f.get('pass') || '', who); return html(r, pages.confirm(auth.codes.add({ remove: a.id }))); } catch (e) { if (!(e instanceof Problem)) throw e; return html(r, pages.failed(e.message), 400); } }
        let b; try { b = JSON.parse(await body(q)); } catch { return json(r, { error: 'Bad request.' }, 400); } if (!b || typeof b !== 'object') return json(r, { error: 'Bad request.' }, 400);
        if (p === '/auth/guest') { if (!guests.ok(who)) return json(r, { error: 'Too many new profiles from this network. Try again later.' }, 429); const a = await acc.create({ name: b.name }); return json(r, { token: acc.session(a), created: true }); }
        if (p === '/auth/register' || p === '/auth/login' || p === '/auth/recover') {
          if (p === '/auth/register' && !guests.ok(who)) return json(r, { error: 'Too many new profiles from this network. Try again later.' }, 429);
          try { return json(r, p === '/auth/register' ? await hub.logins.register(b.user, b.pass) : p === '/auth/login' ? await hub.logins.login(b.user, b.pass, who) : await hub.logins.recover(b.user, b.code, b.pass, who)); } catch (e) { if (!(e instanceof Problem)) throw e; return json(r, { error: e.message }, 400); }
        }
        if (p === '/auth/exchange') return json(r, await auth.exchange(String(b.code || ''), b.verifier, !!b.take));
      }
      json(r, { error: 'Not found.' }, 404);
    } catch (e) { console.error('request', e.message); if (!r.headersSent) json(r, { error: 'Something went wrong. Please try again.' }, 500); else r.end(); }
  });
  const wss = new WebSocketServer({ server: srv, path: '/play', maxPayload: 512 * 1024, perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 4 } } });
  wss.on('connection', (ws, q) => {
    if (!sockets.ok(ip(q))) return ws.close(4008); const c = { ws, id: null, alive: true }; const RATE = +process.env.MSG_RATE || 12, BURST = RATE * 5; let n = BURST, t = Date.now(), chain = Promise.resolve();
    const late = setTimeout(() => { if (!c.id) ws.close(4000); }, 10e3);
    ws.on('pong', () => { c.alive = true; });
    ws.on('message', d => {
      c.alive = true; const now = Date.now(); n = Math.min(BURST, n + (now - t) / 1000 * RATE); t = now; if (n < 1) return ws.close(4008); n--;
      let m; try { m = JSON.parse(d); } catch { return; } if (!m || typeof m !== 'object' || typeof m.t !== 'string') return; if (d.length > 24576 && m.t !== 'save.put') return;
      chain = chain.then(() => hub.on(c, m)).catch(e => { console.error('message', m.t, e); hub.err(c, 'Something went wrong. Please try again.', m.t); });
    });
    ws.on('close', () => { clearTimeout(late); chain = chain.then(() => hub.bye(c)).catch(e => console.error('bye', e)); }); ws.on('error', () => {}); c.live = c;
    wss.live = wss.live || new Set(); wss.live.add(c); ws.on('close', () => wss.live.delete(c));
  });
  const beat = setInterval(() => { for (const c of wss.live || []) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; try { c.ws.ping(); } catch { /* closing */ } } }, +process.env.BEAT_MS || 20e3);
  await new Promise(ok => srv.listen(port, '0.0.0.0', ok));
  let ending = false; const stop = async () => { if (ending) return; ending = true; clearInterval(beat); hub.stop(); for (const c of wss.live || []) { hub.send(c, { t: 'restart' }); c.ws.close(1012); } srv.close(); srv.closeAllConnections && setTimeout(() => srv.closeAllConnections(), 500); await new Promise(r => setTimeout(r, 300)); await store.close(); };
  console.log(`Resonance server on port ${srv.address().port}, storage: ${store.kind}, sign-in: ${auth.enabled().join(', ') || 'guests only'}`);
  return { port: srv.address().port, stop, hub, acc, store };
}
if (require.main === module) { start().then(s => { for (const k of ['SIGTERM', 'SIGINT']) process.on(k, () => s.stop().then(() => process.exit(0), () => process.exit(1))); }).catch(e => { console.error('could not start:', e.message); process.exit(1); }); process.on('unhandledRejection', e => console.error('unhandled', e)); }
module.exports = { start };
