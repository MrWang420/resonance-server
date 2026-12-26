'use strict';
/* What one player is allowed to see, always drawn with that player as player 0.
   The opponent's hand, both decks, sealed cards, the random seed and seal salts never leave the server. */
const flipCore = (v, f) => v === 'core0' ? 'core' + f(0) : v === 'core1' ? 'core' + f(1) : v;
const flip = me => p => p === 0 || p === 1 ? (me === 0 ? p : 1 - p) : p;
function viewFor(s, me, extra) {
  const f = flip(me), op = 1 - me, see = new Set(), cards = {};
  const pub = P => { for (const z of ['board', 'relics', 'perms', 'discard', 'exile']) for (const i of P[z]) see.add(i); };
  s.players.forEach(pub);
  for (const i of s.players[me].hand) see.add(i);
  if (s.players[op].exposed) for (const i of s.players[op].hand) see.add(i);
  for (const x of s.players[me].seals) see.add(x.iid);
  for (const o of s.stack) see.add(o.iid);
  for (const i of [...see]) { const c = s.cards[i]; if (c && c.hats) c.hats.forEach(h => see.add(h)); }
  for (const i of see) { const c = s.cards[i]; if (c) cards[i] = { ...c, owner: f(c.owner) }; }
  const pl = p => {
    const P = s.players[p], mine = p === me, o = { ...P };
    o.deck = Array(P.deck.length).fill('x');
    if (!mine && !P.exposed) o.hand = Array(P.hand.length).fill('x');
    o.seals = P.seals.map(x => ({ id: x.id, p: f(x.p), cond: x.cond, turn: x.turn, ev: x.ev, hash: x.hash, iid: mine ? x.iid : 'hidden' }));
    return o;
  };
  const pr = s.prompt ? (s.prompt.p === me ? { ...s.prompt, p: 0 } : { kind: 'other', p: 1 }) : null;
  return {
    v: s.v, os: s.os, turn: s.turn, active: f(s.active), first: f(s.first), phase: s.phase,
    players: [pl(me), pl(op)], cards, prompt: pr, tasks: [],
    stack: s.stack.map(o => ({ iid: o.iid, p: f(o.p), tgt: flipCore(o.tgt, f) })),
    combat: s.combat ? { attacks: s.combat.attacks, dmg: s.combat.dmg, core: s.combat.core } : null,
    winner: f(s.winner), why: s.why, log: s.log.slice(-60).map(l => ({ t: l.t, p: f(l.p), m: l.m })), ev: [], ...extra
  };
}
function eventsFor(ev, me) {
  const f = flip(me);
  return ev.map(e => {
    const o = { ...e };
    if ('p' in o) o.p = f(o.p);
    for (const k of ['a', 'b', 'tgt']) if (k in o) o[k] = flipCore(o[k], f);
    if ((o.k === 'draw' || o.k === 'seal') && o.p === 1) delete o.iid;
    return o;
  });
}
/* Turns a client's message into an engine action. Only known fields with sane shapes get through. */
const str = (v, n = 60) => typeof v === 'string' && v.length <= n ? v : undefined;
const list = (v, n, g) => Array.isArray(v) && v.length <= n ? v.map(g) : undefined;
const amounts = v => { if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined; const o = {}; for (const t of ['Seal', 'Veil', 'Mark', 'Pair', 'Key', 'Proof']) if (v[t] !== undefined) o[t] = v[t]; return o; };
function actionFrom(a, me) {
  if (!a || typeof a !== 'object') return null;
  const f = flip(me), t = v => flipCore(str(v), f);
  const o = { type: str(a.type, 20), p: me };
  if (a.iid !== undefined) o.iid = str(a.iid);
  if (a.tgt !== undefined) o.tgt = t(a.tgt);
  if (a.cond !== undefined) o.cond = str(a.cond, 20);
  if (a.res !== undefined) o.res = str(a.res, 10);
  if (a.idx !== undefined) o.idx = Number.isInteger(a.idx) ? a.idx : -1;
  if (a.yes !== undefined) o.yes = !!a.yes;
  if (a.pay !== undefined) o.pay = amounts(a.pay);
  if (a.lose !== undefined) o.lose = amounts(a.lose) || {};
  if (a.cards !== undefined) o.cards = list(a.cards, 60, x => str(x)) || [];
  if (a.relics !== undefined) o.relics = list(a.relics, 4, x => str(x)) || [];
  if (a.attacks !== undefined) o.attacks = list(a.attacks, 20, x => ({ iid: str(x && x.iid), tgt: str(x && x.tgt) })) || [];
  if (a.blocks !== undefined) o.blocks = list(a.blocks, 20, x => ({ iid: str(x && x.iid), atk: str(x && x.atk) })) || [];
  return o;
}
module.exports = { viewFor, eventsFor, actionFrom };
