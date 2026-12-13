import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const require=createRequire(import.meta.url), PC=require('../portfolio-currency.js');
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-8,`${x} != ${y}`);
const d0='2026-01-02',d1='2026-01-03',d2='2026-01-04',d3='2026-01-05';
const make=(id,type,date,fields={})=>({id,type,date,currency:'USD',...fields});
const action=(id,date,lotOps,assetFlow=0)=>make(id,'cockpitLots',date,{src:'cockpit',lotOps,assetFlow,symbol:lotOps[0].symbol});
const deposit=make('dep','deposit',d0,{amount:600});
const buy=make('purchase','buy',d0,{symbol:'DEMOA',qty:10,price:20});
const adjust=action('basis',d1,[{kind:'basis',symbol:'DEMOA',lot:'purchase',qty:4,basis:12,taxILS:48}]);
const split=action('spin',d2,[{kind:'allocate',symbol:'DEMOA',to:'DEMOB',lot:'basis|0',qty:4,childQty:2,fraction:.25},{kind:'allocate',symbol:'DEMOA',to:'DEMOB',lot:'purchase',qty:6,childQty:3,fraction:.25}]);
const input=action('in',d3,[{kind:'in',symbol:'DEMOA',qty:3,basis:45,acquired:d0,taxILS:180}],75);
const output=action('out',d3,[{kind:'out',symbol:'DEMOB',lot:'spin|0',qty:1}],-15);
const fx=(a,b)=>({value:a===b?1:a==='USD'?4:.25});
const quotes={DEMOA:{currency:'USD',price:30},DEMOB:{currency:'USD',price:12}};
const plan=[deposit,buy,adjust,split,input,output];
const app=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const c=vm.createContext({PortfolioCurrency:PC,cockpitSeparateBooks:txs=>txs.some(t=>t._pid!=null&&t.type==='cockpitLots'&&t.src==='cockpit'),num:Number,fxNow:()=>4,rateOn:()=>4,boiRate:()=>4,taxFx:()=>4,cpiKnown:()=>100,today:()=>d3,TAXD:{},taxRate:()=>.25,CASH_FLOW:{fee:-1}});
vm.runInContext(app.slice(app.indexOf('function sortedTxs('),app.indexOf('// ---------- tax reference data:')),c);
vm.runInContext(app.slice(app.indexOf('function lowerOf('),app.indexOf('function priceOf(')),c);
const native=c.computeLedger(plan), usd=PC.evaluate(plan,quotes,fx,'USD',d3), ils=PC.evaluate(plan,quotes,fx,'ILS',d3);
near(native.cash.USD,400);near(native.netDepUSD,660);near(native.pos.DEMOA.qty,13);near(native.pos.DEMOB.qty,4);
for(const s of ['DEMOA','DEMOB']){near(native.pos[s].avg*native.pos[s].qty,usd.positions[s].cost);near(ils.positions[s].cost,4*usd.positions[s].cost);}
near(usd.positions.DEMOA.cost,204);near(usd.positions.DEMOB.cost,41.5);near(usd.netDeposits,660);near(ils.netDeposits,2640);
const sell=make('sale','sell',d3,{symbol:'DEMOA',qty:2,price:30,ts:1});
near(c.computeLedger([...plan,sell]).pos.DEMOA.realized,25.5);near(PC.evaluate([...plan,sell],quotes,fx,'USD',d3).realized,25.5);
const tax=c.taxModel([...plan,sell]);near(tax.sales.sale.calc.cost,34.5);near(tax.sales.sale.calc.costILS,138);
const unknown=c.taxModel([deposit,buy,{...adjust,lotOps:[{...adjust.lotOps[0],taxILS:null}]},sell]);assert.equal(unknown.sales.sale.complete,false);assert.equal(unknown.sales.sale.plILS,null);
const session={};for(const d of [d0,d1,d2,d3]) PC.evaluate(plan.filter(t=>t.date===d),quotes,fx,'USD',d,session);
near(session.positions.DEMOA.lots.reduce((a,l)=>a+l.qty*l.unit,0),204);
const invalid=action('bad',d1,[{kind:'basis',symbol:'DEMOA',lot:'purchase',qty:6,basis:1},{kind:'basis',symbol:'DEMOA',lot:'purchase',qty:6,basis:1}]);
assert.equal(c.computeLedger([deposit,buy,invalid]).cockpitInvalid,true);
assert.equal(PC.evaluate([deposit,buy,invalid],quotes,fx,'USD',d3).equity,null);
console.log('PASS Cockpit partial basis, two-lot allocation, transfers, native/ILS/USD consistency, incremental replay, later sale and atomic invalid ops');

const owned=(rows,id)=>rows.map(t=>({...t,_pid:id}));
const aBook=[deposit,buy,adjust,make('loss','sell',d2,{symbol:'DEMOA',qty:2,price:18})];
const bBook=[make('b-dep','deposit',d0,{amount:600}),make('purchase','buy',d0,{symbol:'DEMOA',qty:5,price:10}),make('loss','sell',d3,{symbol:'DEMOA',qty:2,price:20})];
const combined=[...owned(aBook,'A'),...owned(bBook,'B')];
const one=c.taxModel(combined), ls=one.sales[JSON.stringify(['A','loss'])], gs=one.sales[JSON.stringify(['B','loss'])];near(ls.plILS,-40);near(gs.plILS,80);near(gs.used,10);near(gs.due,10);
const ex=PC.evaluateBooks(combined,quotes,fx,'USD',d3);near(ex.realized,10);near(ex.positions.DEMOA.qty,11);near(ex.positions.DEMOA.cost,196);
const groupedSession={};for(const d of [d0,d1,d2,d3]) {const r=PC.evaluateBooks(combined.filter(t=>t.date===d),quotes,fx,'USD',d,groupedSession);if(d===d3){near(r.realized,ex.realized);near(r.equity,ex.equity);}}
console.log('PASS per-book FIFO for same symbol, native and economic aggregate, incremental aggregate, existing chronological cross-book tax shield');

const fracCtx=vm.createContext({computeLedger:c.computeLedger,newLedger:c.newLedger,applyTx:c.applyTx,sortedTxs:c.sortedTxs,num:Number,daysBetween:(a,b)=>(Date.parse(b)-Date.parse(a))/86400000,state:{},isCrypto:()=>false,uid:()=>"auto",fmtQty:String,fmtDate:String});
vm.runInContext(app.slice(app.indexOf('function splitDupes('),app.indexOf('function closeFractions(')),fracCtx);
const low=[deposit,make('f-buy','buy',d0,{symbol:'DEMOA',qty:1,price:10}),make('f-split','split',d1,{symbol:'DEMOA',ratio:.5})];
assert.equal(fracCtx.fracCandidates(low).length,1);
assert.equal(fracCtx.fracCandidates(low.map(t=>t.type==='split'?{...t,src:'cockpit'}:t)).length,0);
console.log('PASS identical buy/sale IDs remain book-scoped; Cockpit fraction is retained while legacy fallback remains unchanged');

// CHANGE N uses only the audit snapshot date, native user-entered basis, and no statutory FX basis.
c.I18n={p:(id,text)=>text};
vm.runInContext(app.slice(app.indexOf('function irrPeriod('),app.indexOf('let returnMethod=')),c);
const opening=action('audit-opening',d0,[{kind:'in',symbol:'DEMOA',qty:4,basis:40,acquired:d0}],40);
const sale=make('audit-sale','sell',d2,{symbol:'DEMOA',qty:1,price:12});
const base=c.computeLedger([opening]);near(base.cash.USD,0);near(base.netDepUSD,40);near(base.pos.DEMOA.qty,4);near(base.pos.DEMOA.avg,10);
const first=PC.evaluate([opening],{DEMOA:{price:10,currency:'USD'}},fx,'USD',d0);
const final=PC.evaluate([opening,sale],{DEMOA:{price:12,currency:'USD'}},fx,'USD',d2);
const converted=PC.evaluate([opening],{DEMOA:{price:10,currency:'USD'}},fx,'ILS',d0);
near(first.cash.USD??0,0);near(first.netDeposits,40);near(first.equity,40);near(first.profit,0);
near(converted.netDeposits,160);near(converted.equity,160);near(converted.profit,0);
near(final.cash.USD,12);near(final.netDeposits,40);near(final.positions.DEMOA.cost,30);
const points=[{date:d0,u:first.equity,netDepU:first.netDeposits,fx:4},{date:d2,u:final.equity,netDepU:final.netDeposits,fx:4}];
for(const method of ['TWR','IRR']){const ret=c.portfolioPeriod(points,d0,d2,method,true);near(ret.gain,8);near(ret.pct,20);}
const stat=c.taxModel([opening,sale]).sales['audit-sale'];near(stat.calc.cost,10);assert.equal(stat.calc.costILS,null);assert.equal(stat.complete,false);assert.equal(stat.plILS,null);
console.log('PASS audit opening: no cash, native FIFO basis, non-cash deposits, TWR/IRR, no invented statutory USD tax basis');
