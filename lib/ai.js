/* Computer player. Chooses only from legal engine actions and judges positions from public information plus its own hand. */
(function(root){
'use strict';
const E=root.Engine||require('./engine.js');
const def=(s,i)=>E.db()[s.cards[i].id];
const fl=Math.floor;
function worth(s,i){const c=s.cards[i],d=def(s,i);
 if(d.card_type==='Artisan'){let v=.6+Math.max(0,c.int)*.85;const kw=E.kws(s,i);if(kw.includes('evasive'))v+=1.4+c.int*.12;if(kw.includes('breach'))v+=.8;if(kw.includes('siphon'))v+=1;if(kw.includes('sentinel'))v+=1;v+=E.armor(s,i)*1.8;for(const a of E.abil(s,i))v+=a.v!=null?a.v:a.trigger==='attune'?2.4:a.trigger==='would_break'?(c.once.wb?0:1.5):['weave_activation','core_damage','own_seal_success','opponent_leak','would_take_combat_damage'].includes(a.trigger)?.8:.2;return v}
 if(d.card_type==='Hypervisor')return 2+c.up*1.5;
 return d.av!=null?.6+d.av:1+d.cost*1.25}
function danger(s,p){ // expected damage to p on the other player's next attack
 const A=s.players[1-p].board.map(i=>({n:fl(s.cards[i].int/2),e:E.kws(s,i).includes('evasive')})).sort((a,b)=>b.n-a.n);
 let bl=s.players[p].board.filter(i=>!s.cards[i].tapped).length,t=0;for(const a of A){if(!a.e&&bl>0)bl--;else t+=a.n}return t}
function sealOdds(s,p,x){const P=s.players[p],O=s.players[1-p];
 switch(x.cond){case 'OPP_ATTACK_2':return x.ev?.97:O.board.length>=3?.45:O.board.length===2?.35:.12;
 case 'OWN_RELIC_4':return P.relics.length>=4?.97:P.relics.length===3?.72:P.relics.length===2?.4:.15;
 case 'OPP_CORE_LT15':return O.core<15?.96:O.core<=17?(P.board.length?.6:.3):P.board.length>=2?.4:.12;
 case 'OWN_ARTISAN_3':return P.board.length>=3?.85:P.board.length===2?.55:P.board.length===1?.3:.12}return .1}
const PV=[0,7,18,1000];
function side(s,p,me){const P=s.players[p];let v=0;
 v+=P.core*1.0-(P.core<8?(8-P.core)*1.1:0);
 for(const i of P.board)v+=worth(s,i);for(const i of P.perms)v+=worth(s,i);
 v+=Math.min(P.relics.length,5)*2.3+Math.max(0,P.relics.length-5)*.7-P.relics.filter(i=>s.cards[i].locked).length*1.1;
 v+=Math.min(P.hand.length,7)*1.35+Math.max(0,P.hand.length-7)*.1;const t=E.total(P.pool);v+=Math.min(t,10)*.22+Math.max(0,t-10)*.03;
 v+=PV[Math.min(3,P.proofs)];for(const x of P.seals)v+=sealOdds(s,p,x)*(PV[Math.min(3,P.proofs+1)]-PV[P.proofs]>100?26:8.5)-.4;
 if(P.exposed)v-=.7;const g=danger(s,p);v-=g*.55;if(g>=P.core)v-=p===me?45:14;return v}
function score(s,me){if(s.winner!==null)return s.winner===me?1e6:s.winner===2?-50:-1e6;return side(s,me,me)-side(s,1-me,me)}
function quickBlocks(s){const d=1-s.active;const free=E.blockers(s).slice(),out=[];const P=s.players[d];
 const A=s.combat.attacks.filter(a=>!E.kws(s,a.iid).includes('evasive')).sort((x,y)=>s.cards[y.iid].int-s.cards[x.iid].int);
 let inc=s.combat.attacks.filter(a=>a.tgt==='core').reduce((n,a)=>n+fl(s.cards[a.iid].int/2),0);
 for(const a of A){const x=s.cards[a.iid];let best=null,bv=0;for(const i of free){const y=s.cards[i];const dmgA=E.BEATS[x.res]===y.res?0:y.int,dmgB=E.BEATS[y.res]===x.res?0:x.int;const kill=dmgA>=x.int,die=dmgB>=y.int;let v=(kill?worth(s,a.iid):dmgA*.7)-(die?worth(s,i):dmgB*.7)+(a.tgt==='core'?fl(x.int/2)*(inc>=P.core?12:1):0);if(v>bv){bv=v;best=i}}
  if(best){out.push({iid:best,atk:a.iid});free.splice(free.indexOf(best),1);if(a.tgt==='core')inc-=fl(x.int/2)}}
 return out}
function auto(s){ // quick answers used while looking ahead
 const q=s.prompt,p=q.p,P=s.players[p];
 switch(q.kind){case 'priority':return{type:'pass',p};case 'block':return{type:'block',p,blocks:quickBlocks(s)};case 'prevent':return{type:'prevent',p,yes:true};
 case 'choose_resonance':{const cnt=r=>s.players[1-p].board.filter(i=>s.cards[i].res===E.BEATS[r]).length-s.players[1-p].board.filter(i=>E.BEATS[s.cards[i].res]===r).length;return{type:'choose',p,res:q.choices.slice().sort((a,b)=>cnt(b)-cnt(a))[0]}}
 case 'mulligan':{const r=P.hand.filter(i=>def(s,i).card_type==='Relic').length;return{type:P.mull<2&&(r<2||r>5)?'mulligan':'keep',p}}
 case 'discard':{const r=P.relics.length;const v=i=>{const d=def(s,i);return d.card_type==='Relic'?(r>=5?0:5-r):1+d.cost*.6-(d.cost>r+2?1.5:0)};return{type:'discard',p,cards:P.hand.slice().sort((a,b)=>v(a)-v(b)).slice(0,q.n)}}
 case 'overflow':{const lose={};const pool=Object.assign({},P.pool);for(let k=0;k<q.n;k++){let b='Seal';for(const t of E.TYPES)if(pool[t]>pool[b])b=t;pool[b]--;lose[b]=(lose[b]||0)+1}return{type:'overflow',p,lose}}}}
function look(s,a){const c=E.clone(s);try{E.apply(c,a);let g=0;while(c.prompt&&c.winner===null&&g++<40)E.apply(c,auto(c))}catch(e){if(e instanceof E.IllegalAction)return null;throw e}return c}
function list(s,p){ // every sensible non-attack action
 const P=s.players[p],out=[];const seen=new Set();const mainP=['weave','main1','main2'].includes(s.phase);
 for(const i of P.hand){const d=def(s,i);if(seen.has(d.id))continue;seen.add(d.id);
  if(d.card_type==='Relic'){if(!P.relicPlayed&&(s.phase==='channel'||(s.os&&mainP)))out.push({type:'relic',p,iid:i})}
  else if(mainP&&E.canAfford(P,d)&&(d.speed!=='interrupt'||d.target!=='spell')){if(d.target)for(const t of E.targets(s,p,d.target,i))out.push({type:'cast',p,iid:i,tgt:t});else out.push({type:'cast',p,iid:i})}
  if(mainP&&!P.sealed&&E.total(P.pool)>0&&P.seals.length<E.sealCap(s)&&E.sealable(d))for(const c in E.CONDS)if(!E.condTrue(s,p,c)&&!P.seals.some(x=>x.cond===c&&c!=='OPP_ATTACK_2'))out.push({type:'seal',p,iid:i,cond:c})}
 if(s.phase==='channel'||mainP)for(const i of P.relics)if(!s.cards[i].tapped&&(s.phase==='channel'||s.os))out.push({type:'tap',p,iid:i});
 if(mainP){for(const i of P.board){const ab=E.abil(s,i).find(a=>a.trigger==='weave_activation');if(ab&&s.cards[i].lim.oc!==s.turn){const t=Object.keys(ab.effect.pay)[0];const r=P.relics.filter(j=>s.cards[j].tapped&&!s.cards[j].locked).slice(0,2);if(P.pool[t]>0&&r.length===2)out.push({type:'overclock',p,iid:i,relics:r})}}
  for(const i of P.perms){const d=def(s,i);(d.hyper||[]).forEach((h,idx)=>{if(s.cards[i].lim.hy===s.turn||s.cards[i].up+h.delta<0)return;if(h.target)for(const t of E.targets(s,p,h.target))out.push({type:'hyper',p,iid:i,idx,tgt:t});else out.push({type:'hyper',p,iid:i,idx})})}}
 return out}
function attackPlans(s,p,hard){const P=s.players[p],O=s.players[1-p];const lim=E.attackLimit(s,p);const at=P.board.filter(i=>!s.cards[i].tapped&&s.cards[i].int>1).sort((a,b)=>s.cards[b].int-s.cards[a].int).slice(0,9);
 const core=i=>({iid:i,tgt:'core'}),plans=[];for(let n=1;n<=Math.min(at.length,lim);n++)plans.push(at.slice(0,n).map(core));for(const i of at){plans.push([core(i)]);if(at.length>2&&at.length-1<=lim)plans.push(at.filter(j=>j!==i).map(core))}
 const ev=at.filter(i=>E.kws(s,i).includes('evasive'));if(ev.length)plans.push(ev.slice(0,lim).map(core));
 if(s.os&&hard){const tg=[...O.board.slice(0,8),...O.perms.filter(i=>def(s,i).card_type==='Hypervisor')];for(const i of at)for(const t of tg)plans.push([{iid:i,tgt:t}])}
 return{plans,at,lim}}
function choose(s,p,level){level=level==null?1:level;
 if(s.prompt){if(s.prompt.p!==p)return null;const q=s.prompt;
  if(q.kind==='priority'){let best={type:'pass',p},b=-1e9;const base=look(s,best);b=base?score(base,p)+.8:b;for(const i of E.interrupts(s,p))for(const t of E.targets(s,p,def(s,i).target,i)){const a={type:'cast',p,iid:i,tgt:t},c=look(s,a);if(c){const v=score(c,p)-(level===0?Math.random()*3:0);if(v>b){b=v;best=a}}}return best}
  if(q.kind==='block'&&level>0){let cur=quickBlocks(s),c=look(s,{type:'block',p,blocks:cur}),b=c?score(c,p):-1e9;const e=look(s,{type:'block',p,blocks:[]});if(e&&score(e,p)>=b){cur=[];b=score(e,p)}
   const fr=E.blockers(s).slice(0,7),A=s.combat.attacks.filter(a=>!E.kws(s,a.iid).includes('evasive')).slice(0,7);for(let r=0;r<(level>1?3:1);r++){let imp=null;for(const i of fr)for(const a of A){const t=cur.filter(x=>x.iid!==i&&x.atk!==a.iid).concat({iid:i,atk:a.iid});const k=look(s,{type:'block',p,blocks:t});if(k&&score(k,p)>b+.01){b=score(k,p);imp=t}}if(!imp)break;cur=imp}
   return{type:'block',p,blocks:cur}}
  if(q.kind==='prevent'){const y=look(s,{type:'prevent',p,yes:true}),n=look(s,{type:'prevent',p,yes:false});return{type:'prevent',p,yes:!!(y&&n&&score(y,p)>score(n,p))}}
  return auto(s)}
 if(s.active!==p)return null;
 const P=s.players[p];
 if(s.phase==='channel'){const r=pickRelic(s,p);if(!P.relicPlayed&&r)return{type:'relic',p,iid:r};const t=P.relics.find(i=>!s.cards[i].tapped);return t?{type:'tap',p,iid:t}:{type:'weave',p}}
 if(!P.relicPlayed&&s.os){const r=pickRelic(s,p);if(r)return{type:'relic',p,iid:r}}
 const unt=s.os&&P.relics.find(i=>!s.cards[i].tapped);if(unt)return{type:'tap',p,iid:unt};
 const now=score(s,p),noise=()=>level===0?(Math.random()-.5)*6:level===1?(Math.random()-.5)*3.5:0;let best=null,b=now+.25;
 for(const a of list(s,p)){if(a.type==='relic')continue;if(a.type==='seal'&&level===0&&Math.random()<.6)continue;const c=look(s,a);if(!c)continue;let v=score(c,p)+noise();if(a.type==='seal')v-=Math.max(0,def(s,a.iid).cost<=P.relics.length+1&&def(s,a.iid).card_type!=='Relic'?.5:0);if(v>b){b=v;best=a}}
 if(best)return best;
 if(!P.attacked&&(s.phase==='main1'||s.phase==='weave')){
  const end=s.os?null:look(s,{type:'end',p});let ab=s.os?now+.1:(end?score(end,p):now),plan=null;const{plans,at,lim}=attackPlans(s,p,level>0);
  for(const x of plans){const c=look(s,{type:'attack',p,attacks:x});if(c){const v=score(c,p)+noise();if(v>ab){ab=v;plan=x}}}
  if(plan&&level>1&&plan.length<lim){for(const i of at){if(plan.some(x=>x.iid===i)||plan.length>=lim)continue;const tg=['core',...(s.os?s.players[1-p].board.filter(t=>!plan.some(x=>x.tgt===t)).slice(0,6):[])];let add=null;for(const t of tg){const x=plan.concat({iid:i,tgt:t});const c=look(s,{type:'attack',p,attacks:x});if(c){const v=score(c,p);if(v>ab+.01){ab=v;add=x}}}if(add)plan=add}}
  if(plan)return{type:'attack',p,attacks:plan}}
 return{type:'end',p}}
function pickRelic(s,p){const P=s.players[p];const R=P.hand.filter(i=>def(s,i).card_type==='Relic');if(!R.length)return null;const have={};for(const i of P.relics){const r=def(s,i).resonance;have[r]=(have[r]||0)+1}
 const want={};for(const i of P.hand){const d=def(s,i);if(d.card_type!=='Relic')want[d.resonance]=(want[d.resonance]||0)+1}
 return R.sort((a,b)=>{const f=i=>{const r=def(s,i).resonance;return(have[r]||0)*2-(want[r]||0)-(have[r]?0:3)};return f(a)-f(b)})[0]}
const api={choose,score,list,auto};root.GameAI=api;if(typeof module!=='undefined')module.exports=api;
})(globalThis);
