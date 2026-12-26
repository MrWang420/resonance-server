'use strict';
const crypto = require('crypto');
const D = require('./lib/data.js');
const DB = Object.fromEntries(D.cards.map(c => [c.id, c]));
const COLLECT = D.cards.filter(c => !c.token);
const AVATARS = new Set(D.cards.filter(c => c.card_type === 'Artisan' && !c.token).map(c => c.id));
const rid = n => crypto.randomBytes(n).toString('base64url');
const sha = s => crypto.createHash('sha256').update(s).digest('base64url');
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const friendCode = () => { let c = ''; for (const b of crypto.randomBytes(8)) c += CODE[b % CODE.length]; return c; };
const MODES = ['casual', 'ranked', 'blitz', 'classic', 'shuffle'];
const SESSION_MS = 180 * 864e5;
const BLOCKED = /(n[i1]gg|f[a@]gg?[o0]t|k[i1]ke|sp[i1]c\b|ch[i1]nk|r[e3]tard|tr[a@]nn|c[u\*]nt|f+u+c+k|sh[i1]t|b[i1]tch|wh[o0]re|^r[a@]p[e3]|h[i1]tler|naz[i1]|p[o0]rn|p[e3]n[i1]s|vag[i1]na|admin|moderator)/i;
const okName = n => typeof n === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _.'-]{1,16}[\p{L}\p{N}.]$/u.test(n) && !BLOCKED.test(n.replace(/[ _.'-]/g, ''));
const cleanName = n => { const x = String(n || '').normalize('NFC').replace(/[^\p{L}\p{N} _.'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 18).trim(); return okName(x) ? x : 'Architect ' + friendCode().slice(0, 4); };
/* chat: tidy the text and star out slurs and strong swearing; ordinary words that merely contain them are left alone */
const SWEAR = /\b(n[i1!]gg(?:er|a|az|ers|as)?s?|f[a@]gg?[o0]ts?|k[i1]kes?|ch[i1]nks?|r[e3]t[a@]rds?(?:ed)?|tr[a@]nn(?:y|ies)|c[u*]nts?|(?:mother)?f+[u*]+c*k+(?:er|ers|ing|in|ed|s)?|sh[i1!*]t(?:s|ty|ter)?|b[i1!]tch(?:es)?|wh[o0]res?|r[a@]p(?:e|ed|ist|ing)|kys|porn)\b/gi;
const cleanChat = t => typeof t === 'string' ? t.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/(\p{M}{3})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim().slice(0, 200).replace(SWEAR, m => '*'.repeat(m.length)) : '';
const int = (v, lo, hi) => Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.trunc(v))) : lo;

/* Keep only fields the game knows, in ranges it can produce. */
function cleanSave(p) {
  if (!p || typeof p !== 'object' || p.v !== 1 || !p.own || typeof p.own !== 'object') return null;
  const own = {}; for (const k in p.own) if (DB[k] && !DB[k].token) { const n = int(p.own[k], 0, 999); if (n) own[k] = n; }
  const decks = (Array.isArray(p.decks) ? p.decks : []).slice(0, 60).filter(d => d && typeof d === 'object' && d.counts && typeof d.counts === 'object').map(d => {
    const counts = {}; for (const k in d.counts) if (DB[k] && !DB[k].token && DB[k].card_type !== 'Field') { const n = int(d.counts[k], 0, 4); if (n) counts[k] = n; }
    const o = { id: String(d.id || rid(6)).slice(0, 24), name: String(d.name || 'Deck').slice(0, 28), field: DB[d.field] && DB[d.field].card_type === 'Field' ? d.field : 'DL-F01', counts };
    if (d.cover && DB[d.cover]) o.cover = d.cover; return o; });
  const beaten = {}; if (p.beaten && typeof p.beaten === 'object') for (const k of Object.keys(p.beaten).slice(0, 60)) if (/^\w{1,16}$/.test(k)) beaten[k] = int(p.beaten[k], 0, 99999);
  const lessons = {}; if (p.lessons && typeof p.lessons === 'object') for (const k of Object.keys(p.lessons).slice(0, 30)) if (/^\w{1,16}$/.test(k)) lessons[k] = 1;
  const trades = Array.isArray(p.trades) ? p.trades.slice(0, 6).filter(t => t && DB[t.give] && DB[t.get]).map(t => ({ who: String(t.who).slice(0, 24), give: t.give, get: t.get, n: int(t.n, 1, 4), ...(t.done ? { done: true } : {}) })) : null;
  return {
    v: 1, name: String(p.name || 'Architect').slice(0, 18), avatar: AVATARS.has(p.avatar) ? p.avatar : 'DL-A03', coins: int(p.coins, 0, 9999999), own, decks,
    active: String(p.active || 'ARCHIVE').slice(0, 24), wins: int(p.wins, 0, 9999999), losses: int(p.losses, 0, 9999999), draws: int(p.draws, 0, 9999999), streak: int(p.streak, 0, 99999), best: int(p.best, 0, 99999), packs: int(p.packs, 0, 9999999),
    beaten, lessons, lessonPack: p.lessonPack ? 1 : 0, lastDaily: String(p.lastDaily || '').slice(0, 24), trades, tradeAt: int(p.tradeAt, 0, 99999999), grants: (Array.isArray(p.grants) ? p.grants : []).slice(-300).map(g => String(g).slice(0, 24)), created: int(p.created, 0, 9e15)
  };
}

const dmKey = (x, y) => 'dm:' + [x, y].sort().join(':');
class Accounts {
  constructor(store) { this.store = store; }
  get(id) { return this.store.get('acc:' + id); }
  save(a) { this.store.put('acc:' + a.id, a); }
  async create({ name, ident } = {}) {
    const a = { id: rid(9), name: cleanName(name), avatar: 'DL-A03', code: '', created: Date.now(), seen: Date.now(), idents: [], friends: [], reqIn: [], reqOut: [], blocked: [], sessions: [], hide: false,
      stats: {}, rating: 1000, peak: 1000, streak: 0, best: 0, history: [], daily: '', save: null, grants: [], unread: {}, chat: 'all' };
    for (let i = 0; i < 20; i++) { const c = friendCode(); if (!await this.store.get('code:' + c)) { a.code = c; break; } }
    this.store.put('code:' + a.code, a.id);
    if (ident) this.attach(a, ident);
    this.save(a); return a;
  }
  attach(a, ident) { a.idents = a.idents.filter(i => i.p !== ident.p); a.idents.push({ p: ident.p, sub: ident.sub, name: String(ident.name || '').slice(0, 40), at: Date.now() }); this.store.put(`idn:${ident.p}:${ident.sub}`, a.id); this.save(a); }
  async byIdent(p, sub) { const id = await this.store.get(`idn:${p}:${sub}`); return id ? this.get(id) : null; }
  async byCode(c) { c = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); if (c.length !== 8) return null; const id = await this.store.get('code:' + c); return id ? this.get(id) : null; }
  unlink(a, p) { const i = a.idents.find(x => x.p === p); if (!i) return false; if (a.idents.length + (a.login ? 1 : 0) < 2) return false; this.store.del(`idn:${p}:${i.sub}`); a.idents = a.idents.filter(x => x !== i); this.save(a); return true; }
  session(a) {
    const t = rid(32), h = sha(t); this.store.put('ses:' + h, { a: a.id, x: Date.now() + SESSION_MS });
    a.sessions = (a.sessions || []).concat(h); while (a.sessions.length > 8) this.store.del('ses:' + a.sessions.shift());
    this.save(a); return t;
  }
  async bySession(t) {
    if (typeof t !== 'string' || t.length < 20 || t.length > 100) return null;
    const k = 'ses:' + sha(t), s = await this.store.get(k); if (!s) return null;
    if (s.x < Date.now()) { this.store.del(k); return null; }
    if (s.x - Date.now() < SESSION_MS - 7 * 864e5) this.store.put(k, { ...s, x: Date.now() + SESSION_MS });
    return this.get(s.a);
  }
  async endSession(t) { const h = sha(String(t)), s = await this.store.get('ses:' + h); this.store.del('ses:' + h); if (s) { const a = await this.get(s.a); if (a) { a.sessions = a.sessions.filter(x => x !== h); this.save(a); } } }
  async remove(a) {
    for (const o of new Set([...a.friends, ...a.reqIn, ...a.reqOut])) { const b = await this.get(o); if (b) { for (const k of ['friends', 'reqIn', 'reqOut']) b[k] = b[k].filter(x => x !== a.id); this.save(b); } }
    for (const o of a.threads || []) { this.store.del(dmKey(a.id, o)); const b = await this.get(o); if (b) { b.threads = (b.threads || []).filter(x => x !== a.id); if (b.unread) delete b.unread[a.id]; this.save(b); } }
    for (const i of a.idents) this.store.del(`idn:${i.p}:${i.sub}`);
    for (const h of a.sessions) this.store.del('ses:' + h);
    if (a.login) this.store.del('usr:' + a.login.toLowerCase());
    this.store.del('code:' + a.code); this.store.del('acc:' + a.id); await this.store.flush();
  }
  stat(a, m) { return a.stats[m] = a.stats[m] || { w: 0, l: 0, d: 0 }; }
  totals(a) { const t = { w: 0, l: 0, d: 0 }; for (const m in a.stats) for (const k in t) t[k] += a.stats[m][k]; return t; }
}
/* cards won online: the same odds as the rest of the game, leaning towards cards the player lacks */
function rollCard(own, not) {
  const r = crypto.randomInt(1000) / 1000, R = r < .46 ? 'Common' : r < .78 ? 'Uncommon' : r < .94 ? 'Rare' : r < .988 ? 'Legendary' : 'Mythic';
  let L = COLLECT.filter(c => c.rarity === R && !not.includes(c.id)); const nw = L.filter(c => !own[c.id]); if (nw.length && crypto.randomInt(100) < 85) L = nw;
  return L[crypto.randomInt(L.length)].id;
}
module.exports = { dmKey, cleanChat, Accounts, cleanSave, cleanName, okName, rollCard, rid, sha, MODES, DB, AVATARS, D };
