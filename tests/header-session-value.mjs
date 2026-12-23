import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createContext, runInContext} from 'node:vm';

// Exercise the actual header renderer and currency valuation with a synthetic ledger.
const {evaluate}=createRequire(import.meta.url)('../portfolio-currency.js');
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function block(first,next){
 const start=html.indexOf(`function ${first}(`), end=html.indexOf(`function ${next}(`,start+1);
 assert.ok(start>=0&&end>start,`missing ${first} block`);
 return html.slice(start,end);
}
const date='2026-12-11', rate=3.5;
const txs=[{type:'deposit',amount:100},{type:'buy',symbol:'SYNTH',qty:2,price:10}]
 .map(t=>({...t,currency:'USD',date}));
const quotes={SYNTH:{price:15,currency:'USD'}};
const els=new Map();
let cur='ILS', fxPending=false, fx=rate;
const presentationRates={EUR:0.9,INR:85,PLN:4};
const state={txs,quotes:{},fx:{}};
const ctx=createContext({
 state, today:()=>date, dispCur:()=>cur, fxNow:()=>fx, fxx:{},
 renderHeaderButtons(){},displayFx:{rate:(_from,to)=>({value:presentationRates[to]??null})},
 datedFx:{rate:(from,to)=>({value:from==='EUR'?({USD:1.2,ILS:4.8}[to]??null):null})},
 currencyEconomic:base=>evaluate(state.txs,quotes,ctx.accountingRate,base,date),
 economicDaily:(_sym,qty,base)=>({amount:qty*(base==='USD'?1:rate),previous:qty*14*(base==='USD'?1:rate)}),
 $:id=>{if(!els.has(id))els.set(id,{setAttribute(){},removeAttribute(){}});return els.get(id);},
 I18n:{language:'en',p:(_id,s)=>s}, esc:String, morph:(el,html)=>{el.innerHTML=html;},
 fmtMoney:(v,c,d)=>v==null?'—':`${c} ${v.toFixed(d)}`, fmtSigned:String, fmtPct:String,
 fmtW:String, cls:()=>'', extSessMark(){}, extAny:()=>false, fxHeld:()=>fxPending,
 chosenRet:()=>null, renderEye(){}, flash(){}, hidden:()=>false, lastEquity:null, lastEquityCurrency:null,
});
runInContext([
 block('displayBase','hidden'),block('accountingRate','cashExecutionEvidence'),block('applyCurrencyResult','commission'),
 block('hdrVals','missTxt'),block('sessionHeaderValue','cashOpen').split('const CASH_KEY')[0],
 block('sessionLast','displayEconomicPosition'),
].join('\n'),ctx);

const row={sym:'SYNTH',cur:'USD',qty:2,price:15};
function render(positions){
 const S=ctx.applyCurrencyResult({positions,L:{cash:{ILS:0,USD:80}},TM:{outstanding:null}});
 ctx.renderHeader(S);
 const text=id=>els.get(id).textContent;
 return {S,total:text('hTotal'),daily:[text('hDay'),text('hDayPct')],partial:els.get('hPartial')};
}
const regular=render([{...row,prePrice:18}]); // an inactive print must be ignored
assert.equal(regular.total,'ILS 385');
assert.equal(regular.S.sessionDeltaILS,0);
assert.equal(regular.S.sessionEquity,regular.S.equity);
assert.equal(regular.partial.hidden,true);
for(const pre of ['pre','after','night']){
 const active=render([{...row,pre,prePrice:18}]);
 assert.equal(active.S.equity,385);
 assert.equal(active.S.sessionDeltaILS,row.qty*(18-row.price)*rate);
 assert.equal(active.S.sessionEquity,406);
 assert.equal(active.total,'ILS 406');
 assert.deepEqual(active.daily,regular.daily);
 for(const k of ['dayILS','dayPct','dayUSD','dayPctUSD'])assert.equal(active.S[k],regular.S[k]);
}
cur='USD';
const usd=render([{...row,pre:'pre',prePrice:18}]);
assert.equal(usd.total,'USD 116');
assert.deepEqual(usd.daily,render([{...row}]).daily);
fx=0;
const usdNoILS=render([{...row,pre:'pre',prePrice:18}]);
assert.equal(usdNoILS.S.sessionEquity,null);
assert.equal(usdNoILS.total,'USD 116'); // native total needs no ILS rate
fx=rate;
// EUR uses dated FX while USD/ILS uses live FX. Revalue only the session holding,
// not the part of the USD cash total derived from EUR.
state.txs=[...txs,{type:'deposit',currency:'EUR',date,amount:100}];
assert.equal(render([{...row}]).total,'USD 230');
assert.equal(render([{...row,pre:'pre',prePrice:18}]).total,'USD 236');

state.txs=[...txs,{...txs[1],symbol:'MISSING',qty:1,price:5}];
// A fallback row may have a session print even when accounting excludes its symbol.
const positions=()=>[{...row,pre:'pre',prePrice:18},{sym:'MISSING',cur:'USD',qty:1,price:5,pre:'pre',prePrice:99}];
for(const [currency,expected] of [['ILS','388.50'],['USD','111.00']]){
 cur=currency;
 const partial=render(positions());
 assert.equal(partial.S.sessionEquity,null);
 assert.equal(partial.total,'—');
 assert.equal(partial.partial.hidden,false);
 assert.ok(partial.partial.innerHTML.includes(`Partial value <b><bdi>${currency} ${expected}</bdi>`));
 assert.match(partial.partial.innerHTML,/<bdi>1\/2<\/bdi> positions.*Excluded: <bdi>MISSING<\/bdi>/);
}
state.txs=txs;
const selected=[['EUR','EUR 104','EUR 99'],['INR','INR 9860','INR 9350'],['PLN','PLN 464','PLN 440']];
for(const [currency,extended,regularTotal] of selected){
 cur=currency;const normal=render([row]);
 assert.equal(normal.total,regularTotal);
 assert.equal(render([{...row,pre:'pre',prePrice:18}]).total,extended);
 assert.equal(normal.daily[1],regular.daily[1]);
 assert.equal(ctx.displayAmount(null,cur),null);
 assert.equal(ctx.displayAmount(0,cur),0);
}
cur='PLN';delete presentationRates.PLN;
const missing=render([row]);assert.equal(missing.total,'—');assert.equal(missing.daily[1],regular.daily[1]);
assert.equal(els.get('hTotal').title,'Display exchange rate unavailable');
cur='ILS'; fxPending=true;
assert.equal(render(positions()).partial.hidden,true);
console.log('PASS header session value: regular, pre/after/night, all daily metrics unchanged, USD with/without ILS FX, mixed rates, partial exclusions, all presentation currencies, pending and missing FX');
