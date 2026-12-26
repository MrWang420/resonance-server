'use strict';
const { Match, deckFor } = require('./match.js');
const { cleanChat, dmKey, cleanSave, okName, rid, MODES, AVATARS, DB } = require('./accounts.js');
const EMOTES = ['hello', 'gg', 'nice', 'think', 'oops', 'thanks'];
const { Logins, Problem } = require('./logins.js');
const PROTO = 1;
class Hub {
  constructor(accounts, auth) {
    this.acc = accounts; this.auth = auth; this.logins = new Logins(accounts); this.conns = new Map(); this.matches = new Map(); this.byPlayer = new Map(); this.queues = Object.fromEntries(MODES.map(m => [m, []])); this.invites = new Map(); this.dirtyLobby = new Set(); this.top = [];
    accounts.store.pinned = k => k.startsWith('acc:') && (this.conns.has(k.slice(4)) || this.byPlayer.has(k.slice(4)));
    this.timers = [setInterval(() => this.tick(), 400), setInterval(() => this.lobbies(), 700), setInterval(() => this.pairAll(), 1000)];
  }
  async init() { this.top = (await this.acc.store.get('top')) || []; }
  stop() { this.timers.forEach(clearInterval); }
  /* ---- sending ---- */
  send(c, o) { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); }
  sendTo(id, o) { const c = this.conns.get(id); if (c) this.send(c, o); }
  err(c, m, on) { this.send(c, { t: 'err', m, on }); }
  /* ---- profiles ---- */
  status(id) { const a = this.conns.get(id); if (this.byPlayer.has(id)) return 'playing'; return a && !a.away && !a.hide ? 'online' : 'offline'; }
  statusFor(a) { return a.hide ? 'offline' : this.status(a.id); }
  card(a) { const st = this.statusFor(a); return { id: a.id, name: a.name, avatar: a.avatar, rating: a.rating, status: st, ...(st === 'offline' && !a.hide ? { seen: a.seen } : {}) }; }
  selfCard(a) { return { id: a.id, name: a.name, avatar: a.avatar, code: a.code, rating: a.rating, peak: a.peak, streak: a.streak, best: a.best, stats: a.stats, history: a.history, idents: a.idents.map(i => ({ p: i.p, name: i.name })), hide: !!a.hide, chat: a.chat || 'all', unread: a.unread || {}, created: a.created, login: a.login || null }; }
  profile(a) { return { ...this.card(a), code: a.code, peak: a.peak, best: a.best, stats: a.stats, created: a.created, cards: a.save ? Object.keys(a.save.own).length : null, history: a.history.slice(0, 8).map(h => ({ m: h.m, r: h.r, o: h.o, t: h.t })) }; }
  async friends(a) { const g = async l => (await Promise.all(l.map(i => this.acc.get(i)))).filter(Boolean).map(b => this.card(b)); return { t: 'friends', friends: await g(a.friends), reqIn: await g(a.reqIn), reqOut: await g(a.reqOut), blocked: (await Promise.all(a.blocked.map(i => this.acc.get(i)))).filter(Boolean).map(b => ({ id: b.id, name: b.name, avatar: b.avatar })) }; }
  async pushFriends(id) { if (!this.conns.has(id)) return; const a = await this.acc.get(id); if (a) this.sendTo(id, await this.friends(a)); }
  async presence(id) { const a = await this.acc.get(id); if (!a) return; const card = this.card(a); for (const f of a.friends) if (this.conns.has(f)) this.sendTo(f, { t: 'presence', who: card }); }
  rank(a) { const st = a.stats.ranked; if (!st) return; this.top = this.top.filter(x => x.id !== a.id).concat({ id: a.id, name: a.name, avatar: a.avatar, rating: a.rating, w: st.w, l: st.l }).sort((x, y) => y.rating - x.rating).slice(0, 100); this.acc.store.put('top', this.top); }
  /* ---- connecting ---- */
  async hello(c, m) {
    if (m.proto !== PROTO) { this.send(c, { t: 'old', m: 'Please update the game to play online.' }); return c.ws.close(4001); }
    const a = await this.acc.bySession(m.token); if (!a) { this.send(c, { t: 'signedout' }); return c.ws.close(4002); }
    if (c.ws.readyState !== 1) return;
    const old = this.conns.get(a.id); if (old && old !== c) { this.send(old, { t: 'replaced' }); old.id = null; old.ws.close(4003); this.unqueue(a.id); }
    c.id = a.id; c.token = m.token; c.hide = !!a.hide; c.away = false; c.lobby = null; this.conns.set(a.id, c); a.seen = Date.now(); this.acc.save(a);
    this.send(c, { t: 'welcome', me: this.selfCard(a), online: this.conns.size, save: a.save ? { rev: a.save.rev, t: a.save.t } : null, grants: a.grants, modes: this.counts() }); this.send(c, await this.friends(a));
    const g = this.matches.get(this.byPlayer.get(a.id)); if (g) { g.back(a.id); g.send(g.seatOf(a.id), 'match'); }
    for (const v of this.invites.values()) if (v.to === a.id) this.sendInvite(v);
    this.presence(a.id);
  }
  async bye(c) {
    const id = c.id; if (!id || this.conns.get(id) !== c) return; this.conns.delete(id); this.unqueue(id); if (c.lobby) this.dirtyLobby.add(c.lobby);
    for (const [k, v] of this.invites) if (v.from === id) this.cancelInvite(k, 'left');
    const g = this.matches.get(this.byPlayer.get(id)); if (g) g.drop(id);
    const a = await this.acc.get(id); if (a) { a.seen = Date.now(); this.acc.save(a); this.presence(id); }
  }
  counts() { const n = Object.fromEntries(MODES.map(m => [m, 0])); for (const c of this.conns.values()) if (c.lobby) n[c.lobby]++; for (const g of this.matches.values()) n[g.mode] += 2; return n; }
  /* ---- lobbies ---- */
  async lobby(mode) {
    const looking = new Set(this.queues[mode].map(q => q.id)), L = []; for (const c of this.conns.values()) if (c.lobby === mode && !c.away) L.push(c.id);
    const rows = (await Promise.all(L.slice(0, 200).map(i => this.acc.get(i)))).filter(Boolean).map(a => { const st = a.stats[mode] || { w: 0, l: 0, d: 0 }; return { id: a.id, name: a.name, avatar: a.avatar, rating: a.rating, w: st.w, l: st.l, looking: looking.has(a.id), playing: this.byPlayer.has(a.id) }; });
    rows.sort((x, y) => y.looking - x.looking || x.playing - y.playing || x.name.localeCompare(y.name)); let games = 0; for (const g of this.matches.values()) if (g.mode === mode) games++;
    return { t: 'lobby', mode, n: L.length, players: rows.slice(0, 60), games, looking: looking.size };
  }
  async lobbies() {
    for (const m of [...this.dirtyLobby]) { this.dirtyLobby.delete(m); const L = await this.lobby(m); for (const c of this.conns.values()) if (c.lobby === m) this.send(c, L); }
  }
  unqueue(id) { for (const m of MODES) { const n = this.queues[m].length; this.queues[m] = this.queues[m].filter(q => q.id !== id); if (n !== this.queues[m].length) this.dirtyLobby.add(m); } }
  async pairAll() { if (this.pairing) return; this.pairing = true; try { for (const m of MODES) await this.pair(m); } catch (e) { console.error('pairing', e); } finally { this.pairing = false; } }
  async pair(mode) {
    const q = this.queues[mode]; if (q.length < 2) return; const now = Date.now(), used = new Set();
    for (const a of q.slice()) {
      if (used.has(a.id)) continue; let best = null, gap = Infinity; const A = await this.acc.get(a.id); if (!A) continue;
      for (const b of q) {
        if (b === a || used.has(b.id)) continue; const B = await this.acc.get(b.id); if (!B || A.blocked.includes(B.id) || B.blocked.includes(A.id)) continue;
        if (mode === 'ranked') { const d = Math.abs(A.rating - B.rating), w = Math.max(now - a.t, now - b.t) / 1000; if (d > 100 + w * 12 && w < 60) continue; if (d < gap) { gap = d; best = b; } } else { best = b; break; }
      }
      if (best && this.queues[mode].includes(a) && this.queues[mode].includes(best)) { used.add(a.id); used.add(best.id); this.unqueue(a.id); this.unqueue(best.id); await this.begin(mode, a, best); }
    }
  }
  async begin(mode, x, y, friendly) {
    const [A, B] = await Promise.all([this.acc.get(x.id), this.acc.get(y.id)]);
    if (!A || !B || this.byPlayer.has(A.id) || this.byPlayer.has(B.id) || !this.conns.has(A.id) || !this.conns.has(B.id)) { for (const z of [x, y]) this.sendTo(z.id, { t: 'queue', on: false, m: 'That match could not start. Please try again.' }); return null; }
    this.unqueue(A.id); this.unqueue(B.id);
    const g = new Match(this, mode, [{ acc: A, deck: x.deck }, { acc: B, deck: y.deck }], friendly); this.matches.set(g.id, g); this.byPlayer.set(A.id, g.id); this.byPlayer.set(B.id, g.id);
    for (const [k, v] of this.invites) if ([A.id, B.id].some(i => v.from === i || v.to === i)) this.cancelInvite(k, 'busy');
    this.dirtyLobby.add(mode); g.send(0, 'match'); g.send(1, 'match'); this.presence(A.id); this.presence(B.id); return g;
  }
  ended(g) { this.matches.delete(g.id); for (const x of g.seats) if (this.byPlayer.get(x.id) === g.id) this.byPlayer.delete(x.id); this.dirtyLobby.add(g.mode); }
  tick() { const n = Date.now(); for (const g of [...this.matches.values()]) { try { g.tick(n); } catch (e) { console.error('match', g.id, e); } } for (const [k, v] of this.invites) if (n > v.x) this.cancelInvite(k, 'expired'); }
  /* ---- challenges ---- */
  async sendInvite(v) { const a = await this.acc.get(v.from); if (a) this.sendTo(v.to, { t: 'invite', id: v.id, mode: v.mode, from: this.card(a), left: v.x - Date.now() }); }
  cancelInvite(k, why) { const v = this.invites.get(k); if (!v) return; this.invites.delete(k); this.sendTo(v.from, { t: 'invite.end', id: k, why, name: v.name }); this.sendTo(v.to, { t: 'invite.end', id: k, why }); }
  /* ---- messages from a player ---- */
  async on(c, m) {
    if (!c.id) { if (m.t === 'hello') return this.hello(c, m); return; }
    const me = c.id, a = await this.acc.get(me); if (!a) return; const save = () => this.acc.save(a);
    const other = async id => { const b = typeof id === 'string' && id.length < 40 ? await this.acc.get(id) : null; return b && b.id !== me ? b : null; };
    switch (m.t) {
      case 'ping': return this.send(c, { t: 'pong' });
      case 'away': c.away = !!m.v; if (c.away) this.unqueue(me); if (c.lobby) this.dirtyLobby.add(c.lobby); return this.presence(me);
      case 'home': return this.send(c, { t: 'home', online: this.conns.size, modes: this.counts() });
      case 'lobby': { if (c.lobby) this.dirtyLobby.add(c.lobby); c.lobby = MODES.includes(m.mode) ? m.mode : null; if (!c.lobby) return this.unqueue(me); this.dirtyLobby.add(c.lobby); return; }
      case 'queue': {
        if (!m.on) { this.unqueue(me); return this.send(c, { t: 'queue', on: false }); } if (!MODES.includes(m.mode)) return; if (this.byPlayer.has(me)) return this.err(c, 'You are already in a match.', 'queue');
        const d = deckFor(m.mode, m.deck, a); if (d.error) return this.err(c, d.error, 'queue'); this.unqueue(me); this.queues[m.mode].push({ id: me, deck: d, t: Date.now() }); this.dirtyLobby.add(m.mode); this.send(c, { t: 'queue', on: true, mode: m.mode }); return this.pairAll();
      }
      case 'challenge': {
        const b = await other(m.to); if (!b || !MODES.includes(m.mode)) return this.err(c, 'That player is not available.', 'challenge'); if (m.mode === 'ranked') return this.err(c, 'Ranked opponents are chosen by Find Match.', 'challenge');
        const o = this.conns.get(b.id); if (!o || o.away || this.byPlayer.has(b.id) || b.blocked.includes(me) || a.blocked.includes(b.id) || (b.hide && !b.friends.includes(me))) return this.err(c, `${b.name} is not available right now.`, 'challenge'); if (this.byPlayer.has(me)) return this.err(c, 'You are already in a match.', 'challenge');
        const d = deckFor(m.mode, m.deck, a); if (d.error) return this.err(c, d.error, 'challenge'); for (const [k, v] of this.invites) if (v.from === me) this.cancelInvite(k, 'left'); this.unqueue(me);
        const v = { id: rid(8), from: me, to: b.id, name: b.name, mode: m.mode, deck: d, friendly: a.friends.includes(b.id), x: Date.now() + 45e3 }; this.invites.set(v.id, v); this.send(c, { t: 'invite.sent', id: v.id, name: b.name, mode: v.mode }); return this.sendInvite(v);
      }
      case 'invite.reply': {
        const v = this.invites.get(m.id); if (!v || v.to !== me) return this.err(c, 'That challenge has ended.', 'invite'); if (!m.ok) return this.cancelInvite(v.id, 'declined'); if (this.byPlayer.has(me)) return this.err(c, 'You are already in a match.', 'invite');
        const d = deckFor(v.mode, m.deck, a); if (d.error) return this.err(c, d.error, 'invite'); this.invites.delete(v.id); return this.begin(v.mode, { id: v.from, deck: v.deck }, { id: me, deck: d }, v.friendly);
      }
      case 'invite.cancel': { const v = this.invites.get(m.id); if (v && v.from === me) this.cancelInvite(v.id, 'left'); return; }
      case 'act': { const g = this.matches.get(this.byPlayer.get(me)); if (!g || g.id !== m.mid) return this.send(c, { t: 'nomatch' }); if (m.seq !== g.seq) return g.send(g.seatOf(me), 'match'); const e = g.move(g.seatOf(me), m.a); if (e) this.send(c, { t: 'illegal', m: e, seq: g.seq }); return; }
      case 'resync': { const g = this.matches.get(this.byPlayer.get(me)); return g ? g.send(g.seatOf(me), 'match') : this.send(c, { t: 'nomatch' }); }
      case 'concede': { const g = this.matches.get(this.byPlayer.get(me)); if (g && g.id === m.mid) g.forfeit(g.seatOf(me), `${a.name} conceded.`); return; }
      case 'emote': { const g = this.matches.get(this.byPlayer.get(me)); if (g && EMOTES.includes(m.k)) g.emote(me, m.k); return; }
      /* chat with the other player in this match; kept only while the match lasts */
      case 'say': {
        const g = this.matches.get(this.byPlayer.get(me)); if (!g || g.id !== m.mid) return; const x = cleanChat(m.x); if (!x) return; if (!this.mayTalk(c)) return this.err(c, 'You are sending messages too quickly.', 'say');
        const o = g.seats[1 - g.seatOf(me)], b = await this.acc.get(o.id); g.chat = (g.chat || []).concat({ f: me, x }).slice(-60); this.send(c, { t: 'said', mid: g.id, mine: true, x });
        if (b && !b.blocked.includes(me) && (b.chat !== 'off') && (b.chat !== 'friends' || b.friends.includes(me))) this.sendTo(b.id, { t: 'said', mid: g.id, mine: false, x }); return;
      }
      /* messages between friends, kept so they arrive later if the friend is offline */
      case 'dm': {
        const b = await other(m.to); if (!b || !a.friends.includes(b.id)) return this.err(c, 'You can only message players on your friends list.', 'dm'); const x = cleanChat(m.x); if (!x) return; if (!this.mayTalk(c)) return this.err(c, 'You are sending messages too quickly.', 'dm');
        const k = dmKey(me, b.id), v = { i: rid(6), f: me, x, t: Date.now() }, T = (await this.acc.store.get(k)) || []; this.acc.store.put(k, T.concat(v).slice(-100));
        for (const [p, q] of [[a, b.id], [b, me]]) if (!(p.threads || []).includes(q)) p.threads = (p.threads || []).concat(q); b.unread = b.unread || {}; b.unread[me] = Math.min(99, (b.unread[me] || 0) + 1); save(); this.acc.save(b);
        this.send(c, { t: 'dm', with: b.id, m: v }); return this.sendTo(b.id, { t: 'dm', with: me, m: v, name: a.name, avatar: a.avatar, unread: b.unread[me] });
      }
      case 'dm.open': { const b = await other(m.id); if (!b || !a.friends.includes(b.id)) return this.err(c, 'You can only message players on your friends list.', 'dm'); if (a.unread && a.unread[b.id]) { delete a.unread[b.id]; save(); } return this.send(c, { t: 'dms', with: b.id, list: (await this.acc.store.get(dmKey(me, b.id))) || [] }); }
      case 'dm.read': if (a.unread && a.unread[m.id]) { delete a.unread[m.id]; save(); } return;
      case 'dm.clear': { const b = await other(m.id); if (!b) return; this.acc.store.del(dmKey(me, b.id)); for (const [p, q] of [[a, b.id], [b, me]]) { p.threads = (p.threads || []).filter(z => z !== q); if (p.unread) delete p.unread[q]; } save(); this.acc.save(b); this.send(c, { t: 'dms', with: b.id, list: [] }); return this.sendTo(b.id, { t: 'dms', with: me, list: [] }); }
      /* friends */
      case 'friend.add': {
        const b = m.code ? await this.acc.byCode(m.code) : await other(m.id); if (!b || b.id === me) return this.err(c, b ? 'That is your own code.' : 'No player has that code. Check it and try again.', 'friend'); if (b.blocked.includes(me)) return this.send(c, { t: 'ok', m: `Friend request sent to ${b.name}.`, on: 'friend' });
        if (a.friends.includes(b.id)) return this.err(c, `${b.name} is already your friend.`, 'friend'); if (a.friends.length >= 200) return this.err(c, 'Your friends list is full.', 'friend');
        a.blocked = a.blocked.filter(x => x !== b.id);
        if (a.reqIn.includes(b.id)) return this.befriend(c, a, b);
        if (!a.reqOut.includes(b.id)) { if (b.reqIn.length >= 100) return this.err(c, `${b.name} has too many requests waiting.`, 'friend'); a.reqOut = a.reqOut.concat(b.id).slice(-100); b.reqIn.push(b.reqIn.includes(me) ? null : me); b.reqIn = b.reqIn.filter(Boolean); save(); this.acc.save(b); this.sendTo(b.id, { t: 'note', m: `${a.name} wants to be your friend.` }); this.pushFriends(b.id); this.pushFriends(me); }
        return this.send(c, { t: 'ok', m: `Friend request sent to ${b.name}.`, on: 'friend' });
      }
      case 'friend.reply': { const b = await other(m.id); if (!b || !a.reqIn.includes(b.id)) return; if (m.ok) return this.befriend(c, a, b); a.reqIn = a.reqIn.filter(x => x !== b.id); b.reqOut = b.reqOut.filter(x => x !== me); save(); this.acc.save(b); this.pushFriends(me); return this.pushFriends(b.id); }
      case 'friend.remove': case 'block': {
        const b = await other(m.id); if (!b) return; for (const [x, y] of [[a, b.id], [b, me]]) for (const k of ['friends', 'reqIn', 'reqOut']) x[k] = x[k].filter(z => z !== y);
        if (m.t === 'block' && !a.blocked.includes(b.id)) { a.blocked = a.blocked.concat(b.id).slice(-500); for (const [k, v] of this.invites) if (v.from === b.id && v.to === me) this.cancelInvite(k, 'declined'); } save(); this.acc.save(b); this.pushFriends(me); return this.pushFriends(b.id);
      }
      case 'unblock': a.blocked = a.blocked.filter(x => x !== m.id); save(); return this.pushFriends(me);
      case 'report': { const b = await other(m.id); if (!b) return; const g = this.matches.get(this.byPlayer.get(me)), said = m.why !== 'chat' ? null : (g && g.seatOf(b.id) >= 0 ? g.chat || [] : ((await this.acc.store.get(dmKey(me, b.id))) || [])).filter(z => z.f === b.id).slice(-20).map(z => z.x); const why = ['name', 'stalling', 'cheating', 'chat'].includes(m.why) ? m.why : 'other'; this.acc.store.put(`rep:${Date.now()}:${rid(4)}`, { by: me, on: b.id, name: b.name, why, ...(said ? { said } : {}) }); return this.send(c, { t: 'ok', m: 'Report sent. Thank you.', on: 'report' }); }
      case 'profile': { const b = m.id === me ? a : await other(m.id); return b ? this.send(c, { t: 'profile', who: this.profile(b), friend: a.friends.includes(b.id), asked: a.reqOut.includes(b.id), blocked: a.blocked.includes(b.id) }) : this.err(c, 'That player no longer exists.', 'profile'); }
      case 'top': return this.send(c, { t: 'top', list: this.top.slice(0, 50), me: { rating: a.rating, place: this.top.findIndex(x => x.id === me) + 1 } });
      /* own account */
      case 'me': {
        if (m.name !== undefined && m.name !== a.name) { if (!okName(m.name)) return this.err(c, 'Names are 3 to 18 letters or numbers. Please choose another.', 'name'); if (Date.now() - (a.renamed || 0) < 60e3) return this.err(c, 'Please wait a minute before changing your name again.', 'name'); a.name = m.name; a.renamed = Date.now(); }
        if (m.avatar !== undefined && AVATARS.has(m.avatar)) a.avatar = m.avatar; if (['all', 'friends', 'off'].includes(m.chat)) a.chat = m.chat; if (m.hide !== undefined) { a.hide = !!m.hide; c.hide = a.hide; } save(); this.rank(a); this.send(c, { t: 'me', me: this.selfCard(a) }); return this.presence(me);
      }
      case 'save.get': return this.send(c, { t: 'save', save: a.save });
      case 'save.put': {
        const d = cleanSave(m.data); if (!d) return this.err(c, 'Your save could not be read.', 'save'); const rev = a.save ? a.save.rev : 0; if (m.base !== rev) return this.send(c, { t: 'save.conflict', save: a.save });
        a.save = { ...d, rev: rev + 1, t: Date.now() }; const have = new Set(d.grants); a.grants = a.grants.filter(g => !have.has(g.id)); save(); return this.send(c, { t: 'save.ok', rev: rev + 1, at: a.save.t });
      }
      /* username and password */
      case 'cred.set': case 'cred.change': case 'cred.code': {
        try {
          let code; if (m.t === 'cred.set') code = await this.logins.add(a, m.user, m.pass); else if (m.t === 'cred.change') await this.logins.change(a, m.old, m.pass, c.token); else code = await this.logins.freshCode(a, m.pass);
          this.send(c, { t: 'me', me: this.selfCard(a) }); return this.send(c, { t: 'cred', done: m.t.slice(5), recovery: code });
        } catch (e) { if (!(e instanceof Problem)) throw e; return this.send(c, { t: 'cred', error: e.message }); }
      }
      case 'link': return this.send(c, { t: 'link', ticket: this.auth.tickets.add(me) });
      case 'unlink': return this.acc.unlink(a, m.p) ? this.send(c, { t: 'me', me: this.selfCard(a) }) : this.err(c, 'Keep at least one sign-in, or you could lose this profile.', 'unlink');
      case 'logout': await this.acc.endSession(c.token); this.send(c, { t: 'bye' }); return c.ws.close(1000);
      case 'delete': { if (m.sure !== a.code) return; const g = this.matches.get(this.byPlayer.get(me)); if (g) g.forfeit(g.seatOf(me), `${a.name} left.`); await this.dropAccount(a); this.send(c, { t: 'deleted' }); return c.ws.close(1000); }
    }
  }
  mayTalk(c) { const n = Date.now(); c.talk = (c.talk || []).filter(t => n - t < 10e3); if (c.talk.length >= 8) return false; c.talk.push(n); return true; }
  async befriend(c, a, b) { for (const [x, y] of [[a, b], [b, a]]) { x.reqIn = x.reqIn.filter(z => z !== y.id); x.reqOut = x.reqOut.filter(z => z !== y.id); if (!x.friends.includes(y.id)) x.friends.push(y.id); this.acc.save(x); } this.sendTo(b.id, { t: 'note', m: `${a.name} is now your friend.` }); this.pushFriends(a.id); this.pushFriends(b.id); this.send(c, { t: 'ok', m: `${b.name} is now your friend.`, on: 'friend' }); }
  async dropAccount(a) { const fr = [...a.friends, ...a.reqIn, ...a.reqOut]; this.unqueue(a.id); this.top = this.top.filter(x => x.id !== a.id); this.acc.store.put('top', this.top); await this.acc.remove(a); const c = this.conns.get(a.id); if (c) { this.conns.delete(a.id); if (c.lobby) this.dirtyLobby.add(c.lobby); c.id = null; } fr.forEach(f => this.pushFriends(f)); }
}
module.exports = { Hub, PROTO };
