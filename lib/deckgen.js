/* Builds a legal 60-card deck around two Resonances from any pool of cards. */
(function(root){
const E=root.Engine||require('./engine.js');
function build(cards,opt={}){const R=opt.rnd||Math.random;const T=E.TYPES;const have=opt.have||null;let res=opt.res;if(!res){const a=T[Math.floor(R()*6)];let b;do b=T[Math.floor(R()*6)];while(b===a);res=[a,b]}
 const cap=c=>Math.min(E.copyLimit(c),have?(have[c.id]||0):9);const ok=cards.filter(c=>!c.token&&c.card_type!=='Field'&&res.includes(c.resonance)&&cap(c)>0);
 const counts={};let n=0;const add=(f,want,per)=>{const l=ok.filter(f).map(c=>[c,rate(c)+R()*(opt.spread||4)]).sort((a,b)=>b[1]-a[1]);let k=0;for(const [c] of l){const m=Math.min(per(c),cap(c)-(counts[c.id]||0),want-k);if(m>0){counts[c.id]=(counts[c.id]||0)+m;k+=m;n+=m}if(k>=want)break}return k};
 const rate=c=>{const L={Common:0,Uncommon:.6,Rare:1.2,Legendary:2,Mythic:2.4}[c.rarity]||0;return L+(c.card_type==='Artisan'?(c.integrity/(c.cost+.6))*.9+c.kw.length*.8+c.abilities.length*.5-Math.max(0,c.cost-4)*.9:c.card_type==='Relic'?(c.enters_tapped?-1:1):-Math.max(0,c.cost-3)*.8)};
 for(const r of res)add(c=>c.card_type==='Relic'&&c.resonance===r,12,()=>4);
 for(const [lo,hi,w] of [[0,2,9],[3,3,8],[4,4,5],[5,9,3]])add(c=>c.card_type==='Artisan'&&c.cost>=lo&&c.cost<=hi,w,()=>1+Math.floor(R()*3));
 add(c=>c.card_type==='Script'&&(c.speed==='interrupt'||c.target),7,()=>2);add(c=>['Library','Policy','Hat','Hypervisor'].includes(c.card_type)&&c.cost<=5,4,()=>1);
 if(n<60)add(c=>c.card_type==='Artisan',60-n,()=>4);if(n<60)add(c=>c.card_type!=='Relic',60-n,()=>4);if(n<60)add(()=>true,60-n,()=>4);
 const fs=cards.filter(c=>c.card_type==='Field'&&(!have||have[c.id]));const field=(opt.field||fs[Math.floor(R()*fs.length)].id);
 return{counts,field,resonances:res}}
root.DeckGen={build};if(typeof module!=='undefined')module.exports={build};
})(globalThis);
