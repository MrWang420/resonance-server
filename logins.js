'use strict';
/* Accounts made inside the game: a username and a password, with a recovery code instead of an email address.
   Passwords are never stored. Only a slow, salted scrypt hash is kept, so they cannot be read back from the database. */
const crypto = require('crypto');
const { okName, sha } = require('./accounts.js');
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', COST = { N: 32768, r: 8, p: 2 };
const COMMON = new Set(['password', 'password1', 'passw0rd', '12345678', '123456789', '1234567890', '11111111', '00000000', 'qwertyui', 'qwerty123', 'iloveyou', 'abc12345', 'abcd1234', 'resonance', 'letmein1', 'sunshine', 'princess', 'football', 'baseball', 'superman']);
const okUser = u => typeof u === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{1,16}[A-Za-z0-9]$/.test(u) && okName(u);
const key = u => 'usr:' + String(u).toLowerCase();
const tidy = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const newCode = () => { let c = ''; for (let i = 0; i < 16; i++) c += LETTERS[crypto.randomInt(LETTERS.length)]; return c.replace(/(.{4})(?=.)/g, '$1-'); };
class Problem extends Error {}
const no = m => { throw new Problem(m); };
class Logins {
  constructor(accounts) { this.acc = accounts; this.store = accounts.store; this.claims = new Set(); this.fails = new Map(); this.line = Promise.resolve(); setInterval(() => { const n = Date.now(); for (const [k, f] of this.fails) if (n - f.t > 36e5) this.fails.delete(k); }, 6e5).unref(); }
  /* one at a time, so many sign-ins at once cannot use up the server's memory */
  hash(pass, salt, c = COST) { const run = () => new Promise((ok, bad) => crypto.scrypt(pass.normalize('NFKC'), salt, 32, { ...c, maxmem: 128 * 1024 * 1024 }, (e, h) => e ? bad(e) : ok(h.toString('base64url')))); const p = this.line.then(run, run); this.line = p.catch(() => {}); return p; }
  same(a, b) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); }
  wait(k, free, most) { const f = this.fails.get(k); if (!f || f.n < free) return 0; return Math.max(0, f.t + Math.min(most, 30e3 * 2 ** (f.n - free)) - Date.now()); }
  gate(u, from) { const w = Math.max(this.wait(`${key(u)}|${from}`, 5, 9e5), this.wait(key(u), 40, 3e5)); if (w) no(`Too many tries. Please wait ${w > 90e3 ? Math.ceil(w / 6e4) + ' minutes' : Math.ceil(w / 1000) + ' seconds'}.`); }
  miss(u, from) { for (const k of [`${key(u)}|${from}`, key(u)]) { const f = this.fails.get(k) || { n: 0 }; f.n++; f.t = Date.now(); this.fails.set(k, f); } }
  clear(u, from) { this.fails.delete(`${key(u)}|${from}`); }
  checkPass(p, u) { if (typeof p !== 'string' || p.length < 8) no('Passwords need at least 8 characters.'); if (p.length > 128) no('That password is too long.'); const l = p.toLowerCase(); if (COMMON.has(l) || l === String(u).toLowerCase() || /^(.)\1+$/.test(p)) no('That password is too easy to guess. Please choose another.'); }
  /* reserves the name while the slow hash runs, so two players can never get the same one */
  async claim(user, pass, work) {
    if (!okUser(user)) no('Usernames are 3 to 18 letters, numbers, dots, dashes or underscores. Please choose another.'); this.checkPass(pass, user); const k = key(user);
    if (this.claims.has(k)) no('That username is already taken.'); this.claims.add(k);
    try {
      if (await this.store.get(k)) no('That username is already taken.'); const s = crypto.randomBytes(16).toString('base64url'), h = await this.hash(pass, s), code = newCode(), a = await work();
      a.login = user; this.acc.save(a); this.store.put(k, { a: a.id, u: user, s, h, c: COST, r: sha(tidy(code)) }); return { a, recovery: code };
    } finally { this.claims.delete(k); }
  }
  async register(user, pass) { const { a, recovery } = await this.claim(user, pass, () => this.acc.create({ name: user })); return { token: this.acc.session(a), created: true, recovery }; }
  async add(a, user, pass) { if (a.login) no('This profile already has a username.'); return (await this.claim(user, pass, async () => a)).recovery; }
  async verify(user, pass, from) {
    if (typeof user !== 'string' || typeof pass !== 'string' || user.length > 40 || pass.length > 128) no('That username and password do not match.'); this.gate(user, from);
    const c = await this.store.get(key(user)), h = await this.hash(pass, c ? c.s : 'nobody', c ? c.c : COST), a = c && this.same(h, c.h) ? await this.acc.get(c.a) : null;
    if (!a) { this.miss(user, from); no('That username and password do not match.'); } this.clear(user, from); return { a, c };
  }
  async login(user, pass, from) { const { a } = await this.verify(user, pass, from); return { token: this.acc.session(a) }; }
  async setPass(a, c, pass, code) { const s = crypto.randomBytes(16).toString('base64url'), h = await this.hash(pass, s); this.store.put(key(c.u), { ...c, s, h, c: COST, ...(code ? { r: sha(tidy(code)) } : {}) }); }
  /* changing the password signs every other phone out */
  endOthers(a, token) { const keep = token ? sha(token) : ''; for (const h of a.sessions || []) if (h !== keep) this.store.del('ses:' + h); a.sessions = (a.sessions || []).filter(h => h === keep); this.acc.save(a); }
  async change(a, old, pass, token) { if (!a.login) no('Create a username first.'); this.checkPass(pass, a.login); const { c } = await this.verify(a.login, old, a.id); await this.setPass(a, c, pass); this.endOthers(a, token); }
  async freshCode(a, pass) { if (!a.login) no('Create a username first.'); const { c } = await this.verify(a.login, pass, a.id), code = newCode(); this.store.put(key(c.u), { ...c, r: sha(tidy(code)) }); return code; }
  async recover(user, code, pass, from) {
    if (typeof user !== 'string' || user.length > 40) no('That username and recovery code do not match.'); this.gate(user, from); const c = await this.store.get(key(user));
    if (!c || !this.same(sha(tidy(code)), c.r)) { this.miss(user, from); no('That username and recovery code do not match.'); } this.checkPass(pass, c.u); const a = await this.acc.get(c.a); if (!a) no('That profile no longer exists.');
    const next = newCode(); await this.setPass(a, c, pass, next); this.clear(user, from); this.endOthers(a); return { token: this.acc.session(a), recovery: next };
  }
}
module.exports = { Logins, Problem };
