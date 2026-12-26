'use strict';
const crypto = require('crypto');
const E = require('./lib/engine.js'), AI = require('./lib/ai.js'), DG = require('./lib/deckgen.js');
const { viewFor, eventsFor, actionFrom } = require('./view.js');
const { rollCard, rid, DB, D } = require('./accounts.js');
E.load(D.cards);
const CLOCK = { std: { turn: 90e3, prompt: 30e3, mull: 45e3 }, blitz: { turn: 35e3, prompt: 15e3, mull: 25e3 } };
const GRACE = +process.env.GRACE_MS || 60e3, LAG = 2500, MAX_MISSES = 3;
if (process.env.TEST_CLOCK) for (const k in CLOCK) for (const j in CLOCK[k]) CLOCK[k][j] = +process.env.TEST_CLOCK;
const REWARD = { casual: [120, 40, 60], ranked: [160, 50, 80], blitz: [110, 40, 60], classic: [110, 40, 60], shuffle: [120, 40, 60] };
/* Decks are checked here, never trusted from the phone. */
function deckFor(mode, deck, acc) {
  if (mode === 'shuffle') { const d = DG.build(D.cards, { spread: 7, rnd: () => crypto.randomInt(2 ** 40) / 2 ** 40 }); return { counts: d.counts, field: d.field, name: d.resonances.join(' and ') }; }
  if (mode === 'classic') { const d = D.decks.find(x => x.classic && deck && x.id === deck.id) || D.decks.find(x => x.classic); return { counts: d.counts, field: d.field, name: d.name }; }
  if (!deck || typeof deck !== 'object' || !deck.counts || typeof deck.counts !== 'object' || Object.keys(deck.counts).length > 400) return { error: 'Choose a deck first.' };
  const counts = {}; let n = 0; for (const k of Object.keys(deck.counts)) { const v = deck.counts[k]; if (!Object.prototype.hasOwnProperty.call(DB, k) || !Number.isInteger(v) || v < 1 || v > 4) return { error: 'That deck contains something this server does not know. Update the game.' }; counts[k] = v; n += v; }
  if (n > 250) return { error: 'Online decks can have up to 250 cards.' };
  const out = { counts, field: String(deck.field), name: String(deck.name || 'Deck').slice(0, 28) };
  const c = E.checkDeck(out); if (!c.ok) return { error: c.errors[0] };
  const pre = D.decks.some(p => p.field === out.field && Object.keys(p.counts).length === Object.keys(counts).length && Object.keys(counts).every(k => p.counts[k] === counts[k]));
  if (!pre && acc.save) for (const k in counts) if ((acc.save.own[k] || 0) < counts[k]) return { error: `Your saved collection has ${acc.save.own[k] || 0} of ${DB[k].name}. Sync your profile and try again.` };
  return out;
}
const themes = d => { const n = {}; for (const k in d.counts) if (DB[k].resonance) n[DB[k].resonance] = (n[DB[k].resonance] || 0) + d.counts[k]; return Object.keys(n).sort((a, b) => n[b] - n[a]).slice(0, 2).map(x => x.toLowerCase()); };
class Match {
  constructor(hub, mode, seats, friendly) {
    this.hub = hub; this.mode = mode; this.id = rid(8); this.friendly = !!friendly; this.start = Date.now(); this.seq = 0; this.over = false; this.clock = CLOCK[mode === 'blitz' ? 'blitz' : 'std'];
    this.seats = seats.map(x => ({ id: x.acc.id, name: x.acc.name, avatar: x.acc.avatar, rating: x.acc.rating, deck: x.deck, themes: themes(x.deck), gone: 0, used: 0, miss: 0, moves: 0 }));
    this.s = E.newGame({ seed: crypto.randomInt(2 ** 32) | 0, ruleset: mode === 'classic' ? 'classic' : 'os', names: this.seats.map(x => x.name), decks: this.seats.map(x => ({ counts: x.deck.counts, field: x.deck.field })) });
    this.s.ev = []; this.key = null; this.turnLeft = 0; this.retime();
  }
  seatOf(id) { return this.seats.findIndex(x => x.id === id); }
  holder() { return this.s.prompt ? this.s.prompt.p : this.s.active; }
  retime() {
    const s = this.s, now = Date.now(), pr = s.prompt; if (this.main) this.turnLeft = Math.max(0, this.until - now);
    if (this.turnNo !== s.turn) { this.turnNo = s.turn; this.turnLeft = this.clock.turn; }
    if (pr) { this.main = false; this.until = now + (pr.kind === 'mulligan' ? this.clock.mull : this.clock.prompt) + LAG; }
    else { this.main = true; this.until = now + Math.max(this.turnLeft, Math.min(8000, this.clock.turn)) + LAG; }
  }
  time() { return { who: this.holder(), left: Math.max(0, this.until - Date.now()) }; }
  packet(me, ev) {
    const t = this.time(), op = this.seats[1 - me], my = this.seats[me];
    return { mid: this.id, seq: this.seq, mode: this.mode, clock: { mine: t.who === me, left: t.left }, away: !!op.gone, view: viewFor(this.s, me, { cfg: { ruleset: this.s.os ? 'os' : 'classic', names: [my.name, op.name], themes: [...op.themes, ...my.themes] } }), ev: ev ? eventsFor(ev, me) : [], rival: { id: op.id, name: op.name, avatar: op.avatar, rating: op.rating }, deck: my.deck.name };
  }
  send(me, t, ev) { this.hub.sendTo(this.seats[me].id, { t, ...this.packet(me, ev) }); }
  broadcast(ev) { this.seq++; for (const i of [0, 1]) this.send(i, 'upd', ev); }
  /* one validated move; the whole position is restored if anything unexpected happens */
  move(me, raw, auto) {
    if (this.over) return 'The match is over.'; const s = this.s, a = auto ? { ...raw, p: me } : actionFrom(raw, me); if (!a || !a.type) return 'Unknown move.';
    const seat = this.seats[me];
    if (!auto) { seat.miss = 0; seat.moves++; }
    const keep = JSON.stringify(s), log = s.log;
    try {
      if (a.type === 'tapall') { if (s.prompt || s.active !== me) return 'It is not your turn.'; for (const i of s.players[me].relics.slice()) if (!s.cards[i].tapped) E.apply(s, { type: 'tap', p: me, iid: i }); }
      else E.apply(s, a);
    } catch (e) {
      if (!(e instanceof E.IllegalAction)) { console.error('engine', this.id, JSON.stringify(a), e); }
      this.s = JSON.parse(keep); this.s.log = log; return e instanceof E.IllegalAction ? e.message : 'That move could not be played.';
    }
    const ev = s.ev; s.ev = []; this.retime(); this.broadcast(ev);
    if (s.winner !== null) this.finish(s.winner, s.why); return null;
  }
  tick(now) {
    if (this.over) return;
    for (const i of [0, 1]) { const x = this.seats[i]; if (x.gone && x.used + now - x.gone > GRACE) return this.forfeit(i, `${x.name} lost connection.`); }
    if (now < this.until) return;
    const me = this.holder(), seat = this.seats[me]; if (++seat.miss >= MAX_MISSES) return this.forfeit(me, `${seat.name} ran out of time.`);
    const a = this.s.prompt ? AI.auto(this.s) : { type: 'end' }; const err = this.move(me, a, true); if (err) { console.error('timeout move failed', this.id, err); this.forfeit(me, `${seat.name} ran out of time.`); }
  }
  forfeit(me, why) { if (this.over) return; this.s.winner = 1 - me; this.s.why = why; this.s.prompt = null; this.finish(1 - me, why, me); }
  drop(id) { const x = this.seats[this.seatOf(id)]; if (x && !x.gone) { x.gone = Date.now(); this.note(id, true); } }
  back(id) { const x = this.seats[this.seatOf(id)]; if (x && x.gone) { x.used += Date.now() - x.gone; x.gone = 0; this.note(id, false); } }
  note(id, away) { const o = this.seats[1 - this.seatOf(id)]; this.hub.sendTo(o.id, { t: 'away', mid: this.id, away, left: Math.max(0, GRACE - this.seats[this.seatOf(id)].used) }); }
  emote(id, k) { const x = this.seats[this.seatOf(id)], n = Date.now(); if (n - (x.said || 0) < 2500) return; x.said = n; this.hub.sendTo(this.seats[1 - this.seatOf(id)].id, { t: 'emote', k }); }
  async finish(w, why, quitter) {
    if (this.over) return; this.over = true; this.hub.ended(this); const acc = await Promise.all(this.seats.map(x => this.hub.acc.get(x.id)));
    const ranked = this.mode === 'ranked' && acc[0] && acc[1], delta = [0, 0];
    if (ranked) { const exp = 1 / (1 + 10 ** ((acc[1].rating - acc[0].rating) / 400)), sc = w === 0 ? 1 : w === 1 ? 0 : .5; delta[0] = Math.round(32 * (sc - exp)); if (w === 0) delta[0] = Math.max(1, delta[0]); if (w === 1) delta[0] = Math.min(-1, delta[0]); delta[1] = -delta[0]; }
    const short = this.s.turn < 4;                       // very short games pay nothing, so nobody can farm quick losses
    for (const i of [0, 1]) {
      const a = acc[i]; if (!a) continue; const r = w === 2 ? 'd' : w === i ? 'w' : 'l', st = this.hub.acc.stat(a, this.mode); st[r]++;
      if (r === 'w') { a.streak++; a.best = Math.max(a.best, a.streak); } else if (r === 'l') a.streak = 0;
      if (ranked) { a.rating = Math.max(100, a.rating + delta[i]); a.peak = Math.max(a.peak, a.rating); }
      const o = this.seats[1 - i]; a.history = [{ m: this.mode, r, o: o.name, t: Date.now(), n: this.s.turn, ...(this.friendly ? { f: 1 } : {}) }, ...a.history].slice(0, 20);
      const pay = REWARD[this.mode], g = { id: rid(8), coins: 0, cards: [], notes: [], t: Date.now() };
      if (this.friendly) { g.coins = short ? 0 : 20; if (g.coins) g.notes.push('Friendly match: 20'); }
      else if (i !== quitter && !(short && r !== 'w')) {
        g.coins = pay[r === 'w' ? 0 : r === 'l' ? 1 : 2]; g.notes.push(`${r === 'w' ? 'Victory' : r === 'l' ? 'For playing' : 'Draw'}: ${g.coins}`); if (r === 'w' && short) { g.coins = Math.round(g.coins / 4); g.notes = [`Short match: ${g.coins}`]; }
        const day = new Date().toISOString().slice(0, 10); if (r === 'w' && a.daily !== day) { a.daily = day; g.coins += 100; g.notes.push('First online win today: 100'); }
        if (r === 'w' && !short) { const own = a.save ? a.save.own : {}; const c = rollCard(own, []); g.cards = [c, rollCard(own, [c])]; }
      }
      if (g.coins || g.cards.length) a.grants = a.grants.concat(g).slice(-50);
      this.hub.acc.save(a); this.hub.rank(a);
      this.hub.sendTo(a.id, { t: 'over', mid: this.id, mode: this.mode, result: r, why, friendly: this.friendly, grant: g.coins || g.cards.length ? g : null, rating: ranked ? { now: a.rating, delta: delta[i] } : null, rival: { id: o.id, name: o.name, avatar: o.avatar }, view: viewFor(this.s, i, { cfg: { ruleset: this.s.os ? 'os' : 'classic', names: [this.seats[i].name, o.name], themes: [] } }), me: this.hub.selfCard(a) });
      this.hub.presence(a.id);
    }
  }
}
module.exports = { Match, deckFor };
