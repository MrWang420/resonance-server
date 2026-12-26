'use strict';
/* Sign-in runs in the phone's own browser (never inside the app window), then returns to the app with a
   one-time code that only the app that started it can use (PKCE). Provider secrets stay on this server. */
const { rid, sha } = require('./accounts.js');
const E = process.env, u = (k, d) => E[k] || d;
const PROVIDERS = {
  google: {
    label: 'Google', id: E.GOOGLE_CLIENT_ID, secret: E.GOOGLE_CLIENT_SECRET, scope: 'openid profile', pkce: true, extra: { prompt: 'select_account' },
    authorize: u('GOOGLE_AUTHORIZE_URL', 'https://accounts.google.com/o/oauth2/v2/auth'), token: u('GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
    async who(t) { const j = await getJson(u('GOOGLE_USER_URL', 'https://openidconnect.googleapis.com/v1/userinfo'), t); return { sub: j.sub, name: j.given_name || j.name }; }
  },
  facebook: {
    label: 'Facebook', id: E.FACEBOOK_APP_ID, secret: E.FACEBOOK_APP_SECRET, scope: 'public_profile', pkce: false,
    authorize: u('FACEBOOK_AUTHORIZE_URL', `https://www.facebook.com/${u('FACEBOOK_API_VERSION', 'v23.0')}/dialog/oauth`), token: u('FACEBOOK_TOKEN_URL', `https://graph.facebook.com/${u('FACEBOOK_API_VERSION', 'v23.0')}/oauth/access_token`),
    async who(t) {
      const proof = require('crypto').createHmac('sha256', E.FACEBOOK_APP_SECRET).update(t).digest('hex');
      const j = await getJson(`${u('FACEBOOK_USER_URL', `https://graph.facebook.com/${u('FACEBOOK_API_VERSION', 'v23.0')}/me`)}?fields=id,name,first_name&appsecret_proof=${proof}`, t); return { sub: j.id, name: j.first_name || j.name };
    }
  },
  x: {
    label: 'X', id: E.X_CLIENT_ID, secret: E.X_CLIENT_SECRET, scope: 'users.read tweet.read', pkce: true, basic: true,
    authorize: u('X_AUTHORIZE_URL', 'https://x.com/i/oauth2/authorize'), token: u('X_TOKEN_URL', 'https://api.x.com/2/oauth2/token'),
    async who(t) { const j = await getJson(u('X_USER_URL', 'https://api.x.com/2/users/me'), t); return { sub: j.data && j.data.id, name: j.data && (j.data.name || j.data.username) }; }
  }
};
async function call(url, o) {
  const r = await fetch(url, { ...o, signal: AbortSignal.timeout(12000) }), t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* handled below */ }
  if (!r.ok || !j) throw Error(`${new URL(url).host} answered ${r.status}`); return j;
}
const getJson = (url, t) => call(url, { headers: { authorization: 'Bearer ' + t, accept: 'application/json' } });
class Pending { constructor(ms, max = 20000) { this.m = new Map(); this.ms = ms; this.max = max; } add(v) { const k = rid(24); if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value); this.m.set(k, { v, x: Date.now() + this.ms }); return k; } take(k) { const e = this.m.get(k); this.m.delete(k); return e && e.x > Date.now() ? e.v : null; } sweep() { const n = Date.now(); for (const [k, e] of this.m) if (e.x < n) this.m.delete(k); } }
class Auth {
  constructor(accounts) { this.acc = accounts; this.flows = new Pending(10 * 60e3); this.codes = new Pending(3 * 60e3); this.tickets = new Pending(10 * 60e3); setInterval(() => { this.flows.sweep(); this.codes.sweep(); this.tickets.sweep(); }, 60e3).unref(); }
  enabled() { return Object.keys(PROVIDERS).filter(k => PROVIDERS[k].id && PROVIDERS[k].secret); }
  label(p) { return PROVIDERS[p].label; }
  /* step 1: send the browser to the provider */
  begin(p, q, base) {
    const P = PROVIDERS[p]; if (!P || !P.id || !P.secret) return null;
    const web = q.get('m') === 'delete', challenge = q.get('c') || ''; if (!web && !/^[\w-]{43}$/.test(challenge)) return null;
    const verifier = rid(48), state = this.flows.add({ p, challenge, web, verifier, ticket: q.get('t') || null });
    const a = new URL(P.authorize); const s = { client_id: P.id, redirect_uri: `${base}/auth/${p}/callback`, response_type: 'code', scope: P.scope, state, ...(P.extra || {}) };
    if (P.pkce) Object.assign(s, { code_challenge: sha(verifier), code_challenge_method: 'S256' }); for (const k in s) a.searchParams.set(k, s[k]); return a.toString();
  }
  /* step 2: the provider sends the browser back */
  async finish(p, q, base) {
    const f = this.flows.take(q.get('state') || ''); if (!f || f.p !== p) return { error: 'This sign-in has expired. Go back to the game and try again.' };
    if (q.get('error')) return { error: 'Sign-in was cancelled.', back: !f.web }; const P = PROVIDERS[p], body = new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code') || '', redirect_uri: `${base}/auth/${p}/callback`, client_id: P.id });
    const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if (P.pkce) body.set('code_verifier', f.verifier); if (P.basic) headers.authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(P.id)}:${encodeURIComponent(P.secret)}`).toString('base64'); else body.set('client_secret', P.secret);
    let who; try { const t = await call(P.token, { method: 'POST', headers, body: body.toString() }); if (!t.access_token) throw Error('no token'); who = await P.who(t.access_token); if (!who.sub) throw Error('no user id'); }
    catch (e) { console.error('sign-in', p, e.message); return { error: `${P.label} could not confirm your account. Please try again.`, back: !f.web }; }
    const ident = { p, sub: String(who.sub).slice(0, 128), name: who.name };
    if (f.web) { const a = await this.acc.byIdent(p, ident.sub); return { remove: a ? this.codes.add({ remove: a.id }) : null }; }
    return { code: this.codes.add({ ident, challenge: f.challenge, ticket: f.ticket }) };
  }
  /* step 3: the app trades the code for a session */
  async exchange(code, verifier, take) {
    const c = this.codes.take(code); if (!c || !c.ident || typeof verifier !== 'string' || sha(verifier) !== c.challenge) return { error: 'This sign-in has expired. Please try again.' };
    const mine = c.ticket && !take ? this.tickets.take(c.ticket) : null, owner = await this.acc.byIdent(c.ident.p, c.ident.sub);
    if (mine) {
      const a = await this.acc.get(mine); if (!a) return { error: 'Please sign in again.' };
      if (owner && owner.id !== a.id) return { conflict: { name: owner.name, provider: c.ident.p, cards: owner.save ? Object.keys(owner.save.own).length : 0 }, again: this.codes.add({ ident: c.ident, challenge: c.challenge }) };
      if (!owner) { this.acc.attach(a, c.ident); if (/^Architect/.test(a.name) && c.ident.name) { a.name = require('./accounts.js').cleanName(c.ident.name); this.acc.save(a); } }
      return { linked: c.ident.p, id: a.id };
    }
    const a = owner || await this.acc.create({ name: c.ident.name, ident: c.ident }); return { token: this.acc.session(a), created: !owner };
  }
}
module.exports = { Auth };
