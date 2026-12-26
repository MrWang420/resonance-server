/* Resonance: OS Warfare - deterministic rules engine.
   Card effects are data, resolved by the fixed list of operations in OPS. Nothing on a card is ever run as code. */
(function(root){
'use strict';
const VERSION='rows-1';
const TYPES=['Seal','Veil','Mark','Pair','Key','Proof'];
const BEATS={Seal:'Veil',Veil:'Mark',Mark:'Pair',Pair:'Key',Key:'Proof',Proof:'Seal'};
const CONDS={
 OPP_ATTACK_2:'Opponent attacks with two or more Artisans in one Conflict',
 OWN_RELIC_4:'You control four or more Relics',
 OPP_CORE_LT15:'Opponent\'s Core is below 15',
 OWN_ARTISAN_3:'You control three or more Artisans'};
const PERM=['Library','Policy','Hypervisor'];
class IllegalAction extends Error{}
const no=m=>{throw new IllegalAction(m)};

/* ---- SHA-256 (synchronous, so replays are exact) ---- */
const K=[];{let n=2;const f=x=>((x-Math.floor(x))*4294967296)|0;while(K.length<64){let p=true;for(let i=2;i*i<=n;i++)if(n%i===0){p=false;break}if(p)K.push(f(Math.cbrt(n)));n++}}
const H0=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
function sha256(str){
 const b=Array.from(unescape(encodeURIComponent(str)),c=>c.charCodeAt(0));const L=b.length*8;b.push(128);while(b.length%64!==56)b.push(0);
 for(let i=7;i>=0;i--)b.push(i>3?0:(L>>>(i*8))&255);
 const h=H0.map(x=>x|0),w=new Int32Array(64),r=(x,n)=>(x>>>n)|(x<<(32-n));
 for(let o=0;o<b.length;o+=64){
  for(let i=0;i<16;i++)w[i]=(b[o+i*4]<<24)|(b[o+i*4+1]<<16)|(b[o+i*4+2]<<8)|b[o+i*4+3];
  for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2];w[i]=(w[i-16]+(r(x,7)^r(x,18)^(x>>>3))+w[i-7]+(r(y,17)^r(y,19)^(y>>>10)))|0}
  let [A,B,C,D,E,F,G,H]=h;
  for(let i=0;i<64;i++){const t=(H+(r(E,6)^r(E,11)^r(E,25))+((E&F)^(~E&G))+K[i]+w[i])|0,u=((r(A,2)^r(A,13)^r(A,22))+((A&B)^(A&C)^(B&C)))|0;H=G;G=F;F=E;E=(D+t)|0;D=C;C=B;B=A;A=(t+u)|0}
  [A,B,C,D,E,F,G,H].forEach((v,i)=>h[i]=(h[i]+v)|0)}
 return h.map(x=>(x>>>0).toString(16).padStart(8,'0')).join('')}

/* ---- setup ---- */
let DB={};
function load(cards){DB={};for(const c of cards)DB[c.id]=c}
const def=(s,i)=>DB[s.cards[i].id];
function rnd(s){let t=s.rng=(s.rng+0x6D2B79F5)|0;t=Math.imul(t^(t>>>15),1|t);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296}
function shuffle(s,a){for(let i=a.length-1;i>0;i--){const j=Math.floor(rnd(s)*(i+1));[a[i],a[j]]=[a[j],a[i]]}}
const blankPool=()=>({Seal:0,Veil:0,Mark:0,Pair:0,Key:0,Proof:0});
function mkCard(s,id,owner,iid,extra){const d=DB[id];s.cards[iid]=Object.assign({iid,id,owner,tapped:false,int:d.integrity,max:d.integrity,res:d.resonance,up:d.uptime||0,tapTurn:0,tapN:0,lim:{},once:{},locked:false},extra);return iid}
/* cfg: {seed, ruleset:'os'|'classic', names, decks:[{counts,field},..], first?} */
function newGame(cfg){
 const s={v:VERSION,cfg,os:cfg.ruleset!=='classic',rng:cfg.seed|0,gid:'G'+(cfg.seed>>>0).toString(16),turn:0,active:0,phase:'setup',players:[],cards:{},log:[],ev:[],prompt:null,tasks:[],stack:[],combat:null,winner:null,why:'',n:0,receipts:{},done:{}};
 for(let p=0;p<2;p++){
  const P={name:cfg.names[p],core:20,deck:[],hand:[],board:[],relics:[],perms:[],discard:[],exile:[],seals:[],pool:blankPool(),proofs:0,field:cfg.decks[p].field,exposed:false,mull:0,relicPlayed:false,sealed:false,attacked:false,sealWins:0,guard:0,gen:0,everGen:false,dry:0};
  s.players.push(P);
  for(const id of Object.keys(cfg.decks[p].counts).sort())for(let i=1;i<=cfg.decks[p].counts[id];i++)P.deck.push(mkCard(s,id,p,`P${p}:${id}:${String(i).padStart(2,'0')}`));
  shuffle(s,P.deck);P.hand=P.deck.splice(0,7)}
 s.active=cfg.first!=null?cfg.first:(rnd(s)<.5?0:1);s.first=s.active;
 log(s,-1,`${s.players[s.active].name} goes first.`);
 s.tasks=[{t:'startTurn'},{t:'mull',p:1-s.active},{t:'mull',p:s.active}];
 run(s);return s}
function log(s,p,m,priv){s.log.push({t:s.turn,p,m,priv:!!priv});if(s.log.length>400)s.log.shift()}
const ev=(s,k,o)=>s.ev.push(Object.assign({k},o));
const other=p=>1-p;
const fields=s=>new Set([s.players[0].field,s.players[1].field]);
const sealCap=s=>{let c=Infinity;for(const f of fields(s))for(const a of DB[f].abilities)if(a.effect.op==='set_pending_seal_cap')c=Math.min(c,a.effect.amount);return c};
/* an Artisan's abilities and keywords, including any Hats it wears */
const abil=(s,i)=>{const d=def(s,i),h=(s.cards[i]&&s.cards[i].hats)||[];return h.length?d.abilities.concat(...h.map(j=>def(s,j).grant.abilities||[])):d.abilities};
const kws=(s,i)=>{const d=def(s,i),h=(s.cards[i]&&s.cards[i].hats)||[];return h.length?d.kw.concat(...h.map(j=>def(s,j).grant.kw||[])):d.kw};
const armor=(s,i)=>{const d=def(s,i),c=s.cards[i];if(d.card_type!=='Artisan')return 0;return(d.armor||0)+(c.hats||[]).reduce((a,j)=>a+(def(s,j).grant.armor||0),0)+statics(s,c.owner,'ally_armor')};
const total=pl=>TYPES.reduce((a,t)=>a+pl[t],0);
const MINS={attack_limit:1};
const statics=(s,p,k)=>{let v=0;const add=o=>{const x=o&&o[k];if(x)v=MINS[k]?(v?Math.min(v,x):x):v+x};for(const i of s.players[p].perms)add(def(s,i).statics);const f=s.players.map(P=>DB[P.field]);add(f[0].statics);if(f[1]!==f[0])add(f[1].statics);return v};
const enterMod=(s,p,i)=>statics(s,other(p),'enemy_enter')+statics(s,p,'enter_'+s.cards[i].res)+statics(s,p,'ally_enter_int');

/* ---- primitive changes ---- */
function win(s,p,why){if(s.winner!==null)return;s.winner=p;s.why=why;s.tasks=[];s.stack=[];s.prompt=null;s.phase='over';log(s,-1,p===2?'The match is a draw. '+why:`${s.players[p].name} wins. ${why}`);ev(s,'win',{p})}
function draw(s,p,n){for(let i=0;i<n&&s.winner===null;i++){const P=s.players[p];if(!P.deck.length)return win(s,other(p),`${P.name} had no cards left to draw.`);const c=P.deck.shift();P.hand.push(c);ev(s,'draw',{p,iid:c});log(s,p,`${P.name} drew ${P.exposed?def(s,c).name:'a card'}.`)}}
function gain(s,p,res,n,src,cause){const P=s.players[p];P.pool[res]+=n;P.gen+=n;P.everGen=true;ev(s,'gain',{p,res,n,iid:src});log(s,p,`${P.name} gained ${n} ${res} (${cause}).`)}
function pay(s,p,cost,res,alloc){ // validates fully before changing anything
 const P=s.players[p];alloc=alloc||autoPay(P.pool,res,cost);if(!alloc)no('Not enough Resonance.');
 let sum=0;for(const t in alloc){if(!TYPES.includes(t)||!Number.isInteger(alloc[t])||alloc[t]<0||alloc[t]>P.pool[t])no('That payment is not available.');sum+=alloc[t]}
 if(sum!==cost)no('Payment must equal the cost.');if(res&&cost>0&&!(alloc[res]>0))no(`At least one ${res} Resonance is required.`);
 return()=>{for(const t in alloc)P.pool[t]-=alloc[t]}}
function autoPay(pool,res,cost){ // keep the scarcest types where possible
 const a={},left=Object.assign({},pool);const take=t=>{a[t]=(a[t]||0)+1;left[t]--};
 if(cost>0&&res){if(!left[res])return null;take(res);cost--}
 while(cost-->0){let b=null;for(const t of TYPES)if(left[t]>0&&(!b||left[t]>left[b]))b=t;if(!b)return null;take(b)}
 return a}
function leak(s,p){const P=s.players[p];P.exposed=true;ev(s,'leak',{p});log(s,p,`${P.name} Leaked. Their hand is revealed until their next turn.`);
 for(const i of s.players[other(p)].board.slice())fire(s,i,'opponent_leak',{})}
function tapRelic(s,p,i){const c=s.cards[i];c.tapped=true;if(c.tapTurn!==s.turn){c.tapTurn=s.turn;c.tapN=0}c.tapN++;ev(s,'tap',{iid:i});{const d=def(s,i),pl=s.players[p].pool;gain(s,p,d.dual?(pl[d.dual[0]]<=pl[d.dual[1]]?d.dual[0]:d.dual[1]):c.res,1,i,d.name)}if(c.tapN>=2)leak(s,p)}
function heal(s,p,n){const P=s.players[p];const m=Math.min(n,Math.max(0,30-P.core));if(m>0){P.core+=m;ev(s,'heal',{p,n:m});log(s,p,`${P.name}'s Core recovered ${m}.`)}}
function hurtCore(s,p,n){const P=s.players[p];if(n<=0)return 0;const g=statics(s,p,'core_guard');if(g&&P.guard!==s.turn){P.guard=s.turn;n=Math.max(0,n-g);log(s,p,`Firewall Bastion filtered up to ${g} damage.`)}
 P.core-=n;ev(s,'core',{p,n});log(s,p,`${P.name}'s Core took ${n} damage (${P.core}).`);return n}
function checkCore(s){const a=s.players[0].core<=0,b=s.players[1].core<=0;if(a&&b)win(s,2,'Both Cores failed together.');else if(a)win(s,1,`${s.players[0].name}'s Core reached 0.`);else if(b)win(s,0,`${s.players[1].name}'s Core reached 0.`)}
function hurt(s,i,n){if(n<=0||!s.cards[i])return;const ar=armor(s,i);if(ar){n=Math.max(0,n-ar);if(!n){ev(s,'save',{iid:i});return}}s.cards[i].int-=n;ev(s,'dmg',{iid:i,n});log(s,s.cards[i].owner,`${def(s,i).name} took ${n} damage.`)}
function removeFrom(s,i){const c=s.cards[i],P=s.players[c.owner];for(const z of ['hand','board','relics','perms','discard','deck','exile']){const k=P[z].indexOf(i);if(k>=0){P[z].splice(k,1);return z}}return null}
const inPlay=(s,i)=>{const c=s.cards[i];if(!c)return false;const P=s.players[c.owner];return P.board.includes(i)||P.relics.includes(i)||P.perms.includes(i)};
function resetCard(s,i){const c=s.cards[i],d=def(s,i);c.tapped=false;c.int=c.max=d.integrity;c.res=d.resonance;c.up=d.uptime||0;c.locked=false}
function toZone(s,i,z){removeFrom(s,i);const c=s.cards[i];if(c.hats){for(const h of c.hats){s.players[s.cards[h].owner].discard.push(h)}delete c.hats}if(def(s,i).token&&z!=='board'){delete s.cards[i];return}resetCard(s,i);s.players[c.owner][z].push(i);ev(s,'move',{iid:i,z})}
/* break anything at 0 Integrity, with replacements first */
function breaks(s){
 const dead=[];for(const p of [s.active,other(s.active)])for(const i of s.players[p].board)if(s.cards[i].int<=0)dead.push(i);
 const fall=[];for(const i of dead){const c=s.cards[i],r=abil(s,i).find(a=>a.trigger==='would_break');
  if(r&&!c.once.wb){c.once.wb=true;c.int=r.effect.remaining_integrity;ev(s,'save',{iid:i});log(s,c.owner,`${def(s,i).name} refused to break.`);gain(s,c.owner,r.effect.gain.resonance,r.effect.gain.amount,i,def(s,i).name)}else fall.push(i)}
 const trig=[];for(const i of fall){const d=def(s,i),c=s.cards[i],ab=abil(s,i);ev(s,'break',{iid:i});log(s,c.owner,`${d.name} broke.`);toZone(s,i,'discard');for(const a of ab)if(a.trigger==='break')trig.push([a,c.owner,i])}
 for(const [a,p,i] of trig)if(s.winner===null)doOp(s,a.effect,{p,src:i});
 if(s.players.some(P=>P.board.some(i=>s.cards[i].int<=0)))breaks(s)}
function settleState(s){breaks(s);if(s.winner===null)checkCore(s);for(const P of s.players)for(const i of P.perms.slice())if(def(s,i).card_type==='Hypervisor'&&s.cards[i].up<=0){log(s,s.cards[i].owner,`${def(s,i).name} shut down.`);ev(s,'break',{iid:i});toZone(s,i,'discard')}}

/* ---- allow-listed effects ---- */
const OPS={
 gain:(s,e,x)=>gain(s,x.p,e.resonance,e.amount,x.src,nm(s,x.src)),
 draw:(s,e,x)=>draw(s,x.p,e.amount),
 sequence:(s,e,x)=>{for(const a of e.actions)if(s.winner===null)doOp(s,a,x)},
 choose_resonance:(s,e,x)=>{s.tasks.push({t:'choose',p:x.p,iid:x.src,choices:e.choices})},
 heal:(s,e,x)=>heal(s,x.p,e.amount),
 create:(s,e,x)=>{for(let k=0;k<e.amount;k++){if(s.players[x.p].board.length>=14)break;const i=mkCard(s,e.card,x.p,`T${++s.n}:${e.card}`);const c=s.cards[i];if(e.int)c.int=c.max=e.int;if(e.res)c.res=e.res;s.players[x.p].board.push(i);c.tapped=true;ev(s,'enter',{iid:i});c.int+=enterMod(s,x.p,i)}log(s,x.p,`${s.players[x.p].name} created ${e.amount} ${DB[e.card].name}${e.amount>1?'s':''}.`)},
 self_damage:(s,e,x)=>hurt(s,x.src,e.amount),
 force_leak:(s,e,x)=>leak(s,other(x.p)),
 damage_core:(s,e,x)=>{hurtCore(s,other(x.p),e.amount)},
 lock_relics:(s,e,x)=>{const o=s.players[other(x.p)];const r=o.relics.filter(i=>!s.cards[i].locked).sort((a,b)=>s.cards[a].tapped-s.cards[b].tapped).slice(0,e.amount);for(const i of r){s.cards[i].tapped=true;s.cards[i].locked=true;ev(s,'lock',{iid:i})}if(r.length)log(s,x.p,`${r.length} of ${o.name}'s Relics locked.`)},
 return_self_once:(s,e,x)=>{const c=s.cards[x.src];if(c&&!c.once.ret&&s.players[c.owner].discard.includes(x.src)){c.once.ret=true;toZone(s,x.src,'hand');log(s,x.p,`${nm(s,x.src)} returned to hand.`)}},
 damage:(s,e,x)=>{const sd=x.src&&DB[idOf(x.src)]&&DB[idOf(x.src)].card_type==='Script'?statics(s,x.p,'script_damage'):0;if(sd)e={amount:e.amount+sd};if(x.tgt.startsWith('core')){hurtCore(s,+x.tgt[4],e.amount)}else hurt(s,x.tgt,e.amount)},
 counter:(s,e,x)=>{const k=s.stack.findIndex(o=>o.iid===x.tgt);if(k>=0){const o=s.stack.splice(k,1)[0];s.players[s.cards[o.iid].owner].discard.push(o.iid);ev(s,'counter',{iid:o.iid});log(s,x.p,`${nm(s,o.iid)} was cancelled.`)}},
 buff:(s,e,x)=>{const c=s.cards[x.tgt];c.int+=e.amount;c.max=Math.max(c.max,c.int);ev(s,'buff',{iid:x.tgt,n:e.amount})},
 buff_all:(s,e,x)=>{for(const i of s.players[x.p].board)OPS.buff(s,e,{tgt:i})},
 recover:(s,e,x)=>{toZone(s,x.tgt,'hand');log(s,x.p,`${nm(s,x.tgt)} returned to hand.`)},
 damage_all:(s,e,x)=>{for(const P of s.players)for(const i of P.board)hurt(s,i,e.amount)},
 damage_viruses:(s,e,x)=>{for(const i of s.players[other(x.p)].board)if(def(s,i).subtype==='Virus')hurt(s,i,e.amount)},
 quarantine:(s,e,x)=>{const o=s.cards[x.tgt].owner;log(s,x.p,`${nm(s,x.tgt)} was quarantined.`);ev(s,'exile',{iid:x.tgt});toZone(s,x.tgt,'exile');draw(s,o,1)},
 quarantine_enemies:(s,e,x)=>{for(const i of s.players[other(x.p)].board.slice()){ev(s,'exile',{iid:i});toZone(s,i,'exile')}},
 drain_pool:(s,e,x)=>{s.players[other(x.p)].pool=blankPool();log(s,x.p,`${s.players[other(x.p)].name} lost all held Resonance.`)},
 takeover:(s,e,x)=>{const P=s.players[x.p];if(P.relics.length>=5&&P.board.length>=3)win(s,x.p,'Dominance: Kernel Takeover.');else log(s,x.p,'Kernel Takeover failed: not enough of the system is yours.')},
 destroy:(s,e,x)=>{log(s,x.p,`${nm(s,x.tgt)} was broken.`);ev(s,'break',{iid:x.tgt});toZone(s,x.tgt,'discard')},
 draw_if_low:(s,e,x)=>{if(s.players[x.p].hand.length<=e.max)draw(s,x.p,e.amount)},
 add_proof:(s,e,x)=>{const P=s.players[x.p];P.proofs++;ev(s,'proof',{p:x.p});log(s,x.p,`${P.name} completed a Proof (${P.proofs} of 3).`);if(P.proofs>=3)win(s,x.p,'Three Proofs completed.')}};
const idOf=i=>String(i).split(':')[1];
const COUNT={relics:(s,p)=>s.players[p].relics.length,artisans:(s,p)=>s.players[p].board.length,proofs:(s,p)=>s.players[p].proofs,hand:(s,p)=>s.players[p].hand.length,opp_artisans:(s,p)=>s.players[other(p)].board.length,opp_relics:(s,p)=>s.players[other(p)].relics.length,viruses:(s,p)=>s.players[p].board.filter(i=>def(s,i).subtype==='Virus').length,dump:(s,p)=>Math.floor(s.players[p].discard.length/3)};
const pick=(s,a)=>a[Math.floor(rnd(s)*a.length)];
Object.assign(OPS,{
 per:(s,e,x)=>{const n=Math.min(e.max||6,COUNT[e.count](s,x.p));if(n>0)doOp(s,Object.assign({},e.effect,{amount:n}),x)},
 damage_random:(s,e,x)=>{const b=s.players[other(x.p)].board.filter(i=>s.cards[i].int>0);if(b.length)hurt(s,pick(s,b),e.amount)},
 damage_enemies:(s,e,x)=>{for(const i of s.players[other(x.p)].board)hurt(s,i,e.amount)},
 drain:(s,e,x)=>{const n=hurtCore(s,other(x.p),e.amount);if(n>0)heal(s,x.p,n)},
 discard_random:(s,e,x)=>{const o=other(x.p),P=s.players[o];for(let k=0;k<e.amount&&P.hand.length;k++){const i=pick(s,P.hand);log(s,o,`${P.name} discarded ${nm(s,i)}.`);toZone(s,i,'discard')}},
 bounce:(s,e,x)=>{log(s,x.p,`${nm(s,x.tgt)} was returned to hand.`);toZone(s,x.tgt,'hand')},
 tap_target:(s,e,x)=>{const c=s.cards[x.tgt];c.tapped=true;if(e.hold)c.locked=true;ev(s,'lock',{iid:x.tgt})},
 tap_random:(s,e,x)=>{const b=s.players[other(x.p)].board.filter(i=>!s.cards[i].tapped);for(let k=0;k<e.amount&&b.length;k++){const i=pick(s,b);b.splice(b.indexOf(i),1);s.cards[i].tapped=true;ev(s,'lock',{iid:i})}},
 buff_self:(s,e,x)=>{if(s.cards[x.src]&&s.players[x.p].board.includes(x.src))OPS.buff(s,e,{tgt:x.src})},
 buff_random:(s,e,x)=>{const b=s.players[x.p].board.filter(i=>i!==x.src);if(b.length)OPS.buff(s,e,{tgt:pick(s,b)})},
 recover_random:(s,e,x)=>{for(let k=0;k<e.amount;k++){const b=s.players[x.p].discard.filter(i=>def(s,i).card_type==='Artisan'&&i!==x.src);if(b.length)OPS.recover(s,e,{p:x.p,tgt:pick(s,b)})}},
 crack_seal:(s,e,x)=>{const P=s.players[other(x.p)];const q=P.seals.shift();if(q){P.discard.push(q.iid);ev(s,'sealfail',{p:other(x.p),iid:q.iid});log(s,x.p,`${P.name}'s oldest Seal was cracked: ${nm(s,q.iid)}.`)}},
 ready_self:(s,e,x)=>{const c=s.cards[x.src];if(c)c.tapped=false},
 change_res:(s,e,x)=>{const c=s.cards[x.tgt];c.res=e.resonance;log(s,x.p,`${nm(s,x.tgt)} became ${e.resonance}.`)}});
const nm=(s,i)=>s.cards[i]?def(s,i).name:DB[i]?DB[i].name:(DB[String(i).split(':')[1]]||{name:'A card'}).name;
function doOp(s,e,x){if(s.winner!==null)return;const f=Object.prototype.hasOwnProperty.call(OPS,e.op)&&OPS[e.op];if(!f)no('Unknown effect: '+e.op);f(s,e,x)}
function fire(s,i,trigger){if(s.winner!==null||!s.cards[i])return;const c=s.cards[i];
 abil(s,i).forEach((a,ix)=>{if(a.trigger!==trigger||s.winner!==null)return;const lk=ix?trigger+ix:trigger;if(a.effect.limit==='once_per_turn'){if(c.lim[lk]===s.turn)return;c.lim[lk]=s.turn}ev(s,'trigger',{iid:i});doOp(s,a.effect,{p:c.owner,src:i})})}
function fireAll(s,p,trigger){for(const i of [...s.players[p].board,...s.players[p].perms])fire(s,i,trigger)}
function enter(s,p,i,free){const d=def(s,i),P=s.players[p],c=s.cards[i];
 if(d.card_type==='Relic'){P.relics.push(i);c.tapped=!!d.enters_tapped}
 else if(d.card_type==='Artisan'){P.board.push(i);c.tapped=!d.kw.includes('quickboot');c.int+=enterMod(s,p,i);for(const j of [...P.board,...P.perms])if(j!==i)s.tasks.push({t:'fire',iid:j,tr:'ally_enter'})}
 else P.perms.push(i);
 ev(s,'enter',{iid:i});log(s,p,`${P.name} brought ${d.name} into play${free?' from a Seal':''}.`)}

/* ---- targets and costs ---- */
function targets(s,p,kind,self){const o=other(p),out=[];
 if(kind==='artisan'||kind==='any')out.push(...s.players[0].board,...s.players[1].board);
 if(kind==='any')out.push('core0','core1');
 if(kind==='enemy_artisan')out.push(...s.players[o].board);
 if(kind==='own_artisan')out.push(...s.players[p].board);
 if(kind==='own_dump')out.push(...s.players[p].discard.filter(i=>def(s,i).card_type==='Artisan'));
 if(kind==='tech')for(const q of [o,p])out.push(...s.players[q].relics,...s.players[q].perms);
 if(kind==='spell')out.push(...s.stack.filter(x=>x.iid!==self).map(x=>x.iid));
 return out}
const canAfford=(P,d)=>!!autoPay(P.pool,d.resonance,d.cost);
const condTrue=(s,p,c)=>{const P=s.players[p],O=s.players[other(p)];return c==='OWN_RELIC_4'?P.relics.length>=4:c==='OPP_CORE_LT15'?O.core<15:c==='OWN_ARTISAN_3'?P.board.length>=3:false};
const sealable=d=>['Relic','Artisan','Library','Policy'].includes(d.card_type);
function interrupts(s,p){return s.players[p].hand.filter(i=>{const d=def(s,i);return d.speed==='interrupt'&&canAfford(s.players[p],d)&&targets(s,p,d.target,i).length})}

/* ---- task runner ---- */
const unstable=s=>s.players.some(P=>P.core<=0||P.board.some(i=>s.cards[i].int<=0)||P.perms.some(i=>def(s,i).card_type==='Hypervisor'&&s.cards[i].up<=0));
function run(s){let g=0;const st=()=>{let k=0;while(s.winner===null&&unstable(s)&&k++<50)settleState(s)};st();while(s.winner===null&&!s.prompt&&s.tasks.length){if(++g>5000)throw new Error('loop');step(s,s.tasks.pop());st()}}
function step(s,k){
 const P=k.p!=null?s.players[k.p]:null;
 switch(k.t){
 case 'mull':s.prompt={kind:'mulligan',p:k.p,next:P.mull===0?7:P.mull===1?6:5};break;
 case 'startTurn':{
  if(s.turn>0)s.active=other(s.active);s.turn++;const p=s.active,A=s.players[p];s.phase='attune';
  A.exposed=false;A.relicPlayed=A.sealed=A.attacked=false;A.gen=0;A.sealWins=0;s.players[other(p)].sealWins=0;
  ev(s,'turn',{p});log(s,p,`Turn ${s.turn}: ${A.name}.`);
  for(const i of [...A.relics,...A.board,...A.perms]){const c=s.cards[i];if(c.locked)c.locked=false;else c.tapped=false}
  if(s.os&&A.board.length>=10)return win(s,p,'Dominance: ten Artisans under your control.');
  if(s.os){for(const f of fields(s))for(const a of DB[f].abilities)if(a.trigger==='attune')doOp(s,a.effect,{p,src:f});if(s.winner!==null)return;fireAll(s,p,'attune');settleState(s);if(s.winner!==null)return;for(const i of A.relics)if(!s.cards[i].tapped)tapRelic(s,p,i)}
  if(s.turn>1)draw(s,p,1);if(s.winner!==null)return;
  s.phase=s.os?'main1':'channel';break}
 case 'choose':if(s.cards[k.iid]&&inPlay(s,k.iid))s.prompt={kind:'choose_resonance',p:k.p,iid:k.iid,choices:k.choices};break;
 case 'priority':if(interrupts(s,k.p).length)s.prompt={kind:'priority',p:k.p,window:!s.stack.length,why:k.why||''};else passed(s,k.p,!s.stack.length);break;
 case 'resolveTop':resolveTop(s);break;
 case 'check':settleState(s);break;
 case 'fx':doOp(s,k.e,{p:k.p,src:k.src});settleState(s);break;
 case 'fire':if(inPlay(s,k.iid))fire(s,k.iid,k.tr);settleState(s);break;
 case 'blocks':{const d=other(s.active);s.combat.attacks=s.combat.attacks.filter(a=>inPlay(s,a.iid));if(s.combat.attacks.length&&blockers(s).length)s.prompt={kind:'block',p:d};break}
 case 'combat':combat(s);break;
 case 'prevent':{const e=s.combat.dmg.find(x=>x.to===k.iid);const c=s.cards[k.iid];if(e&&c&&s.players[c.owner].pool.Veil>0)s.prompt={kind:'prevent',p:c.owner,iid:k.iid,n:e.n};break}
 case 'applyCombat':applyCombat(s);break;
 case 'endCombat':s.combat=null;s.phase=s.os?'main2':'settle';if(!s.os)s.tasks.push({t:'settle'});break;
 case 'settle':{s.phase='settle';const p=s.active,A=s.players[p];s.tasks.push({t:'endTurn'},{t:'overflow',p},{t:'discard',p},{t:'periodic',p});
  const due=A.seals.filter(x=>x.turn<s.turn).map(x=>({t:'reveal',p,id:x.id,ok:x.cond==='OPP_ATTACK_2'?x.ev:condTrue(s,p,x.cond)}));s.tasks.push(...due.reverse());break}
 case 'periodic':fireAll(s,k.p,'settle');settleState(s);break;
 case 'reveal':reveal(s,k.p,k.id,k.ok);break;
 case 'discard':{const m=7+statics(s,k.p,'hand_size');if(P.hand.length>m)s.prompt={kind:'discard',p:k.p,n:P.hand.length-m};break}
 case 'overflow':{const cap=P.relics.reduce((a,i)=>a+(def(s,i).capacity||0),0),x=total(P.pool)-cap;if(x>0)s.prompt={kind:'overflow',p:k.p,n:x};break}
 case 'endTurn':{const A=s.players[s.active];if(s.os){if(A.gen===0&&A.everGen)A.dry++;else A.dry=0;if(A.dry>=3)return win(s,other(s.active),`Dominance: ${A.name} generated no Resonance for three turns.`)}ev(s,'end',{p:s.active});s.tasks.push({t:'startTurn'});break}
 default:throw new Error('task '+k.t)}}
function passed(s,p,win){ // p declines to respond; the newest item on the Command Line resolves
 if(s.stack.length){s.tasks.push({t:'resolveTop'})}}
function resolveTop(s){
 const o=s.stack.pop();if(!o)return;const d=def(s,o.iid),P=s.players[o.p];
 if(s.stack.length)s.tasks.push({t:'priority',p:other(s.stack[s.stack.length-1].p)});
 if(d.card_type==='Script'){
  P.discard.push(o.iid);ev(s,'resolve',{iid:o.iid,tgt:o.tgt});
  if(d.target&&!targets(s,o.p,d.target,o.iid).includes(o.tgt)){log(s,o.p,`${d.name} had no target and failed.`);return}
  log(s,o.p,`${d.name} resolved.`);
  for(const e of d.effects)if(s.winner===null)doOp(s,e,{p:o.p,src:o.iid,tgt:o.tgt});settleState(s)
 }else if(d.card_type==='Hat'){
  if(!P.board.includes(o.tgt)){P.discard.push(o.iid);log(s,o.p,`${d.name} had no one to wear it.`);return}
  const c=s.cards[o.tgt],g=d.grant;(c.hats=c.hats||[]).push(o.iid);if(g.int){c.int+=g.int;c.max+=g.int}if(g.res)c.res=g.res;ev(s,'buff',{iid:o.tgt,n:g.int||0});log(s,o.p,`${nm(s,o.tgt)} now wears ${d.name}.`);settleState(s)
 }else{enter(s,o.p,o.iid);fire(s,o.iid,'enter');settleState(s)}}

/* ---- Seals ---- */
const commitHash=(s,x)=>sha256(JSON.stringify([VERSION,s.gid,x.p,x.id,x.iid,x.cond,x.turn,x.salt]));
function reveal(s,p,id,ok){
 const P=s.players[p],k=P.seals.findIndex(x=>x.id===id);if(k<0||s.receipts[id])return;const x=P.seals.splice(k,1)[0],i=x.iid,d=def(s,i);
 if(commitHash(s,x)!==x.hash){P.discard.push(i);ev(s,'sealfail',{p,iid:i});log(s,p,`Seal ${id} did not match its commitment. ${d.name} was discarded.`);return}
 if(!ok){P.discard.push(i);ev(s,'sealfail',{p,iid:i});log(s,p,`Seal failed: ${d.name}. "${CONDS[x.cond]}" was not true.`);for(const j of P.board.slice())fire(s,j,'own_seal_failed');return}
 s.receipts[id]=x.hash;P.proofs++;P.sealWins++;ev(s,'sealwin',{p,iid:i});log(s,p,`Seal opened: ${d.name}. Proof ${P.proofs} of 3.`);
 enter(s,p,i,true);gain(s,p,d.resonance,2,i,'Seal');
 if(P.proofs>=3)return win(s,p,'Three Seals opened true. The Proof is complete.');
 if(P.sealWins===1)for(const f of fields(s))for(const a of DB[f].abilities)if(a.trigger==='first_successful_seal_per_player_turn'&&s.winner===null)doOp(s,a.effect,{p,src:f});
 const w=P.board.filter(j=>j!==i);fire(s,i,'enter');fire(s,i,'self_revealed_success');for(const j of w)fire(s,j,'own_seal_success');settleState(s)}

/* ---- combat ---- */
function blockers(s){const d=other(s.active);const tg=s.combat.attacks.map(a=>a.tgt);if(!s.combat.attacks.some(a=>!kws(s,a.iid).includes('evasive')))return[];return s.players[d].board.filter(i=>!s.cards[i].tapped&&!tg.includes(i))}
function attackLimit(s,p){return s.os&&statics(s,other(p),'attack_limit')||Infinity}
function combat(s){
 const C=s.combat,dmg=[],core=[];const add=(to,n)=>{const e=dmg.find(x=>x.to===to);e?e.n+=n:dmg.push({to,n})};
 const atk=other(s.active);const bonus=statics(s,s.active,'core_bonus');
 for(const a of C.attacks){if(!inPlay(s,a.iid))continue;const A=s.cards[a.iid],ai=A.int;
  let f=null;if(a.block){if(inPlay(s,a.block))f=a.block;else continue}
  else if(a.tgt!=='core'){if(!inPlay(s,a.tgt))continue;if(def(s,a.tgt).card_type==='Hypervisor'){core.push({hv:a.tgt,n:Math.floor(ai/2),src:a.iid});continue}f=a.tgt}
  if(f){const B=s.cards[f],bi=B.int;if(BEATS[A.res]!==B.res)add(a.iid,bi);if(BEATS[B.res]!==A.res)add(f,ai);
   if(kws(s,a.iid).includes('breach')&&a.block&&BEATS[B.res]!==A.res&&ai>bi)core.push({n:Math.floor((ai-bi)/2),src:a.iid});ev(s,'clash',{a:a.iid,b:f})}
  else{core.push({n:Math.floor(ai/2)+bonus,src:a.iid,hit:true});ev(s,'clash',{a:a.iid,b:'core'+atk})}}
 C.dmg=dmg;C.core=core;s.tasks.push({t:'applyCombat'});
 for(const e of dmg){const c=s.cards[e.to];if(abil(s,e.to).some(a=>a.trigger==='would_take_combat_damage')&&c.lim.guard!==s.turn&&s.players[c.owner].pool.Veil>0)s.tasks.push({t:'prevent',iid:e.to})}}
function applyCombat(s){const C=s.combat,d=other(s.active);
 for(const e of C.dmg)hurt(s,e.to,e.n);
 let sum=0;const hit=[];for(const e of C.core){if(e.hv){s.cards[e.hv].up-=e.n;ev(s,'dmg',{iid:e.hv,n:e.n});log(s,d,`${nm(s,e.hv)} lost ${e.n} uptime.`)}else{sum+=e.n;if(e.hit&&e.n>0)hit.push(e.src)}}
 const dealt=hurtCore(s,d,sum);breaks(s);if(s.winner===null)checkCore(s);if(s.winner!==null)return;
 if(dealt>0){let h=0;for(const e of C.core)if(!e.hv&&s.cards[e.src]&&kws(s,e.src).includes('siphon'))h+=e.n;if(h)heal(s,s.active,Math.min(h,dealt))}
 if(dealt>0)for(const i of hit)if(inPlay(s,i))fire(s,i,'core_damage');settleState(s)}

/* ---- player actions ---- */
function apply(s,a){
 if(s.winner!==null)no('The match is over.');if(a.id!=null){if(s.done[a.id])no('Already done.')}
 const p=a.p,P=s.players[p];if(!P)no('Unknown player.');
 if(s.prompt){if(s.prompt.p!==p)no('Waiting for the other player.');answer(s,a,p,P)}
 else{if(p!==s.active)no('It is not your turn.');act(s,a,p,P)}
 if(a.id!=null)s.done[a.id]=1;run(s);return s}
const main=s=>['weave','main1','main2'].includes(s.phase);
function cast(s,a,p,P){
 if(!P.hand.includes(a.iid))no('That card is not in your hand.');const d=def(s,a.iid);if(d.card_type==='Relic')no('Relics are not cast.');
 if(d.target&&!targets(s,p,d.target,a.iid).includes(a.tgt))no('Choose a legal target.');
 if(PERM.includes(d.card_type)&&P.perms.length>=7)no('You already control seven Libraries, Policies and Hypervisors.');if(d.card_type==='Artisan'&&P.board.length>=14)no('Your board is full.');
 const commit=pay(s,p,d.cost,d.resonance,a.pay);commit();P.hand.splice(P.hand.indexOf(a.iid),1);
 ev(s,'cast',{p,iid:a.iid,tgt:a.tgt});log(s,p,`${P.name} ${d.card_type==='Script'?'ran':'played'} ${d.name}.`);
 s.stack.push({iid:a.iid,p,tgt:a.tgt});if(d.card_type==='Script')for(const j of [...P.board,...P.perms])fire(s,j,'cast_script');if(s.winner!==null)return;if(s.os)s.tasks.push({t:'priority',p:other(p)});else s.tasks.push({t:'resolveTop'})}
function act(s,a,p,P){
 switch(a.type){
 case 'relic':{if(!(s.phase==='channel'||(s.os&&main(s))))no(s.os?'Relics are played in a Main phase.':'Relics are played during Channel.');if(P.relicPlayed)no('You have already played a Relic this turn.');if(!P.hand.includes(a.iid)||def(s,a.iid).card_type!=='Relic')no('That is not a Relic in your hand.');
  P.hand.splice(P.hand.indexOf(a.iid),1);P.relicPlayed=true;enter(s,p,a.iid);if(s.os&&!s.cards[a.iid].tapped)tapRelic(s,p,a.iid);fire(s,a.iid,'enter');if(s.winner===null)settleState(s);break}
 case 'tap':if(!(s.phase==='channel'||(s.os&&main(s))))no('Relics are tapped during Channel.');if(!P.relics.includes(a.iid))no('You do not control that Relic.');if(s.cards[a.iid].tapped)no('That Relic is already tapped.');tapRelic(s,p,a.iid);break;
 case 'weave':if(s.phase!=='channel')no('Not in Channel.');s.phase='weave';log(s,p,`${P.name} began to Weave.`);break;
 case 'cast':{if(!main(s))no(s.os?'Play cards in a Main phase.':'Artisans are played during Weave.');cast(s,a,p,P);break}
 case 'overclock':{if(!main(s))no('Overclock is used during your main step.');if(!P.board.includes(a.iid))no('You do not control that Artisan.');const ab=abil(s,a.iid).find(x=>x.trigger==='weave_activation');if(!ab)no('No such ability.');const c=s.cards[a.iid];if(c.lim.oc===s.turn)no('Already used this turn.');
  const r=[...new Set(a.relics||[])];if(!r.length||r.length>ab.effect.max||r.length!==a.relics.length)no('Choose one or two different Relics.');for(const i of r)if(!P.relics.includes(i)||!s.cards[i].tapped||s.cards[i].locked)no('Choose tapped Relics you control.');
  const t=Object.keys(ab.effect.pay)[0];if(P.pool[t]<ab.effect.pay[t])no(`Overclock costs 1 ${t}.`);P.pool[t]-=ab.effect.pay[t];c.lim.oc=s.turn;ev(s,'trigger',{iid:a.iid});log(s,p,`${def(s,a.iid).name} Overclocked.`);for(const i of r){s.cards[i].tapped=false;tapRelic(s,p,i)}break}
 case 'hyper':{if(!main(s))no('Use this in a Main phase.');if(!P.perms.includes(a.iid))no('You do not control that.');const d=def(s,a.iid),h=(d.hyper||[])[a.idx],c=s.cards[a.iid];if(!h)no('No such ability.');if(c.lim.hy===s.turn)no('Already used this turn.');if(c.up+h.delta<0)no('Not enough uptime.');if(h.target&&!targets(s,p,h.target).includes(a.tgt))no('Choose a legal target.');
  c.up+=h.delta;c.lim.hy=s.turn;ev(s,'trigger',{iid:a.iid});log(s,p,`${d.name}: ${h.text}`);for(const e of h.effects)if(s.winner===null)doOp(s,e,{p,src:a.iid,tgt:a.tgt});if(s.winner===null)settleState(s);break}
 case 'seal':{if(!main(s))no('Seals are committed during your main step.');if(!P.hand.includes(a.iid))no('That card is not in your hand.');if(!sealable(def(s,a.iid)))no('That card type cannot be Sealed.');if(!CONDS[a.cond])no('Unknown condition.');if(P.sealed)no('You may commit one Seal each turn.');if(P.seals.length>=sealCap(s))no('You already have the maximum number of pending Seals.');if(condTrue(s,p,a.cond))no('That condition is already true.');
  const commit=pay(s,p,1,null,a.pay);commit();P.hand.splice(P.hand.indexOf(a.iid),1);P.sealed=true;
  let salt='';for(let k=0;k<4;k++)salt+=Math.floor(rnd(s)*4294967296).toString(16).padStart(8,'0');
  const x={id:`S${p}-${++s.n}`,p,iid:a.iid,cond:a.cond,turn:s.turn,salt,ev:false};x.hash=commitHash(s,x);P.seals.push(x);ev(s,'seal',{p,iid:a.iid});log(s,p,`${P.name} committed a Seal: "${CONDS[a.cond]}" [${x.hash.slice(0,10)}…]`);
  for(const j of P.board.slice())fire(s,j,'own_seal_committed');break}
 case 'attack':{if(!(s.phase==='weave'||s.phase==='main1'))no('You cannot attack now.');if(P.attacked)no('You have already attacked.');const L=a.attacks||[];if(!L.length)no('Choose at least one attacker.');if(L.length>attackLimit(s,p))no(`Rate Limit: at most ${attackLimit(s,p)} attackers.`);
  const seen=new Set(),O=s.players[other(p)];for(const x of L){if(!P.board.includes(x.iid)||s.cards[x.iid].tapped||seen.has(x.iid))no('That Artisan cannot attack.');seen.add(x.iid);if(x.tgt!=='core'){if(!s.os)no('Attacks strike the Core.');if(seen.has(x.tgt))no('Only one attacker may target each card.');if(!O.board.includes(x.tgt)&&!(O.perms.includes(x.tgt)&&def(s,x.tgt).card_type==='Hypervisor'))no('That cannot be attacked.');seen.add(x.tgt)}}
  P.attacked=true;s.phase='conflict';for(const x of L){if(!kws(s,x.iid).includes('sentinel'))s.cards[x.iid].tapped=true}s.combat={attacks:L.map(x=>({iid:x.iid,tgt:x.tgt,block:null}))};ev(s,'attack',{p,n:L.length});log(s,p,`${P.name} attacked with ${L.map(x=>def(s,x.iid).name).join(', ')}.`);
  if(L.length>=2)for(const q of O.seals)if(q.cond==='OPP_ATTACK_2')q.ev=true;
  s.tasks.push({t:'endCombat'},{t:'combat'});if(s.os)s.tasks.push({t:'priority',p:other(p),why:'after'},{t:'priority',p,why:'after'});s.tasks.push({t:'blocks'});if(s.os)s.tasks.push({t:'priority',p:other(p),why:'before'});for(const x of L.slice().reverse())if(abil(s,x.iid).some(z=>z.trigger==='attacks'))s.tasks.push({t:'fire',iid:x.iid,tr:'attacks'});break}
 case 'end':if(!(main(s)||s.phase==='channel'))no('You cannot end the turn now.');s.tasks.push({t:'settle'});break;
 default:no('Unknown action.')}}
function answer(s,a,p,P){const q=s.prompt;
 switch(q.kind){
 case 'mulligan':if(a.type==='keep'){s.prompt=null;log(s,p,`${P.name} kept ${P.hand.length} cards.`)}else if(a.type==='mulligan'){if(P.mull>=3)no('You must keep.');s.prompt=null;const n=q.next;P.mull++;P.deck.push(...P.hand);P.hand=[];shuffle(s,P.deck);P.hand=P.deck.splice(0,n);log(s,p,`${P.name} redrew to ${n}.`);if(P.mull<3)s.tasks.push({t:'mull',p})}else no('Keep or redraw.');break;
 case 'priority':if(a.type==='pass'){s.prompt=null;passed(s,p)}else if(a.type==='cast'){if(def(s,a.iid).speed!=='interrupt')no('Only Interrupts can be used now.');const w=q.window;s.prompt=null;try{if(w)s.tasks.push({t:'priority',p,why:q.why});cast(s,a,p,P)}catch(e){if(w)s.tasks.pop();s.prompt=q;throw e}}else no('Respond or pass.');break;
 case 'block':{if(a.type!=='block')no('Declare blockers.');const B=a.blocks||[],ok=blockers(s),u=new Set();for(const b of B){const t=s.combat.attacks.find(x=>x.iid===b.atk);if(!t||!ok.includes(b.iid)||u.has(b.iid)||u.has(b.atk))no('That block is not legal.');if(kws(s,b.atk).includes('evasive'))no(`${def(s,b.atk).name} cannot be blocked.`);u.add(b.iid);u.add(b.atk)}
  for(const b of B)s.combat.attacks.find(x=>x.iid===b.atk).block=b.iid;s.prompt=null;ev(s,'block',{n:B.length});log(s,p,B.length?`${P.name} blocked with ${B.map(b=>def(s,b.iid).name).join(', ')}.`:`${P.name} did not block.`);break}
 case 'prevent':if(a.type!=='prevent')no('Choose.');s.prompt=null;if(a.yes){P.pool.Veil--;s.cards[q.iid].lim.guard=s.turn;const e=s.combat.dmg.find(x=>x.to===q.iid);e.n=Math.max(0,e.n-2);log(s,p,`${def(s,q.iid).name} prevented 2 damage.`)}break;
 case 'choose_resonance':if(a.type!=='choose'||!q.choices.includes(a.res))no('Choose a listed Resonance.');s.cards[q.iid].res=a.res;s.prompt=null;log(s,p,`${def(s,q.iid).name} became ${a.res}.`);break;
 case 'discard':{const c=[...new Set(a.cards||[])];if(a.type!=='discard'||c.length!==q.n||c.some(i=>!P.hand.includes(i)))no(`Choose ${q.n} card${q.n>1?'s':''} to discard.`);s.prompt=null;for(const i of c){toZone(s,i,'discard');log(s,p,`${P.name} discarded ${def(s,i).name}.`)}break}
 case 'overflow':{if(a.type!=='overflow')no('Choose Resonance to lose.');let n=0;for(const t in a.lose){if(!TYPES.includes(t)||!Number.isInteger(a.lose[t])||a.lose[t]<0||a.lose[t]>P.pool[t])no('Not available.');n+=a.lose[t]}if(n!==q.n)no(`Choose exactly ${q.n}.`);for(const t in a.lose)P.pool[t]-=a.lose[t];s.prompt=null;log(s,p,`${P.name} lost ${n} Resonance over capacity.`);break}
 }}
const clone=s=>{const {log,ev,...r}=s;const c=JSON.parse(JSON.stringify(r));c.log=[];c.ev=[];return c};
function checkDeck(d,ruleset){const e=[],w=[];let n=0,r=0;for(const id in d.counts){const c=DB[id],k=d.counts[id];if(!c||c.card_type==='Field'||c.token){e.push('Contains a card that cannot be in a deck.');continue}n+=k;if(c.card_type==='Relic')r+=k;const m=copyLimit(c);if(k>m)e.push(`${c.name}: at most ${m}.`)}
 if(n<60)e.push(`${60-n} more card${n===59?'':'s'} needed (minimum 60).`);if(!DB[d.field]||DB[d.field].card_type!=='Field')e.push('Choose a Field.');const pct=n?r/n:0;if(n>=60&&(pct<.33||pct>.45))w.push(`${r} Relics in ${n} cards. Around 24 per 60 plays best.`);
 return{ok:!e.length,errors:e,warnings:w,n,relics:r}}
const copyLimit=c=>c.rarity==='Mythic'?1:c.rarity==='Legendary'?2:4;
const api={abil,kws,armor,OPS,COUNT,VERSION,TYPES,BEATS,CONDS,IllegalAction,sha256,load,newGame,apply,run,clone,targets,autoPay,canAfford,condTrue,sealCap,sealable,interrupts,blockers,attackLimit,checkDeck,copyLimit,total,commitHash,statics,other,mkCard,db:()=>DB,_:{leak,tapRelic,settleState,hurt,reveal,doOp}};
root.Engine=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
