import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import adapters from '../scripts/net-assets-extra.cjs';

const date='2026-12-21', {parseDirexion,parseProShares,extraNetAssets}=adapters;
const dxHeader='"TradeDate","AccountTicker","StockTicker","SecurityDescription","Shares","Price","MarketValue","Cusip","HoldingsPercent"';
const dxRow=(value,weight,id='123456789',ticker='SOXL',day='12/21/2026',name='Example, Inc.')=>
  `"${day} 12:00:00 AM","${ticker}","EX","${name}","100","50","${value}","${id}","${weight}"`;
const dx=(...lines)=>['Direxion Daily Semiconductor Bull 3X ETF','SOXL','Shares Outstanding:400000000','','',dxHeader,...lines].join('\r\n');
const rowA=dxRow('200000000','1.0000000000'), rowB=dxRow('400000000','2.0000000000','234567890');
assert.deepEqual(parseDirexion(dx(rowA,rowB), 'SOXL',date),{v:20e9,asOf:date,issuer:'Direxion',src:'https://www.direxion.com/holdings/SOXL.csv',currency:'USD',method:'issuer-weight-implied'});
for(const t of [dx(rowA),dx(rowA,rowA),dx(rowA,dxRow('500000000','2.0000000000','234567890')),
  dx(rowA,dxRow('400000000','2.0000000000','234567890','SOXS')),
  dx(rowA,dxRow('400000000','2.0000000000','234567890','SOXL','12/20/2026')),
  dx(rowA,dxRow('400000000','2.0000000000','234567890','SOXL','12/21/2026','Index swap')),
  dx(rowA,rowB).replaceAll('12/21/2026','12/22/2026'),dx(rowA,rowB).replaceAll('12/21/2026','11/31/2026')]) assert.equal(parseDirexion(t,'SOXL',date),null);
const psHeader='Date,ProShares Name,Ticker,NAV,Prior NAV,NAV Change (%),NAV Change ($),Shares Outstanding (000),Assets Under Management';
const ps=`${psHeader}\n12/17/2026,ProShares UltraPro QQQ,TQQQ,10,9,11,1,200,2000000\n12/18/2026,ProShares UltraPro QQQ,TQQQ,11,10,10,1,200,2200000\n12/22/2026,ProShares UltraPro QQQ,TQQQ,12,11,9,1,200,2400000`;
assert.equal(parseProShares(ps,'TQQQ',date).v,2200000);
assert.equal(parseProShares(ps,'SQQQ',date),null);
assert.equal(parseProShares(ps.replace('Assets Under Management','Price'),'TQQQ',date),null);
const requested=[]; const get=async url=>{requested.push(url);return url.includes('TQQQ')?ps:dx(rowA,rowB);};
const names=[['SOXL','Direxion Daily Semiconductor Bull 3X ETF',1],['TQQQ','ProShares UltraPro QQQ',1],['SOXS','Direxion Daily Semiconductor Bear 3X ETF',0]];
assert.deepEqual(Object.keys(await extraNetAssets(get,names,{SOXL:{v:1,asOf:'2026-12-01'}},()=>{},date)),['TQQQ'],'Do not replace a directly sourced issuer value with a weight estimate');
assert.equal(requested.length,1);
assert.deepEqual(await extraNetAssets(async()=>{throw Error('HTTP 403');},names,{},()=>{},date),{});
assert.deepEqual(await extraNetAssets(get,names,{SOXL:{method:'issuer-weight-implied',asOf:'2026-12-22'},TQQQ:{asOf:'2026-12-19'}},()=>{},date),{},'Do not regress the issuer date');

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function slice(a,b){ const i=html.indexOf(a),j=html.indexOf(b,i);assert.ok(i>=0&&j>i,a);return html.slice(i,j); }
const line=s=>slice(s,'\n');
const vendor=[{symbol:'MDA-CA',currencyCode:'CAD',mktcapView:'7.706B',last:'47.52'},
  {symbol:'ASML-NL',currencyCode:'EUR',mktcapView:'502.807B',last:'1,295.40'},
  {symbol:'SHEL-GB',currencyCode:'GBp',mktcapView:'209.695B',last:'3,722.50'},
  {symbol:'SOXL',currencyCode:'USD',last:'42.55'}].map(q=>({...q,code:0,type:'STOCK'}));
let requestedSymbols;
const c=vm.createContext({
  isCrypto:()=>false,isTaseSec:s=>s.endsWith('.TA'),isTaIndex:()=>false,asiaMk:()=>null,
  offhEligible:()=>false,isUsTreasuryYield:()=>false,israelIndexMeta:()=>null,parseTs:()=>0,
  PLK_IDX:new Set(),iclAll:()=>({}),dlkAll:()=>({}),dlkSave:()=>{}, I18n:{language:'en',p:(_id,s)=>s},detItem:()=>null,fmtDate:s=>s,
  DET_DASH:'--',issData:{netAssets:{SOXL:parseDirexion(dx(rowA,rowB),'SOXL',date),OKLL:{v:36633245,asOf:'2026-12-18'}}},
  fetchJSON:async url=>{requestedSymbols=new URL(url).searchParams.get('symbols');return {FormattedQuoteResult:{FormattedQuote:vendor}};}
});
vm.runInContext([line('function num('),line('const CUR_SYM ='),line('Object.assign(CUR_SYM'),line('const EU_SFX ='),line('const FXQ ='),line('function cnbcSymbol('),line('function euCur('),line('function isEuSec('),line('function marketOf('),slice('function parseCap(','// v339: off-hours daily pair'),slice('function naInfo(','// Official issuer fund metrics'),slice('function companyCapText(','function companyCapHtml(')].join('\n'),c);
assert.equal(c.marketOf('MDA.TO'),'global');
assert.equal(c.cnbcSymbol('XYZ.V'),'XYZ-V');
assert.equal(c.cnbcSymbol('TEVA.TA'),'TEVA-IL');
assert.equal(c.cnbcSymbol('BRK.B'),'BRK.B');
const q=await c.cnbcQuotes(['MDA.TO','MDA-CA','ASML-NL','SHEL-GB','SOXL'],{raw:true});
assert.equal(requestedSymbols,'MDA-CA|ASML-NL|SHEL-GB|SOXL');
assert.equal(q['MDA.TO'].hsym,'MDA.TO');
assert.equal(q['MDA-CA'].hsym,'MDA-CA');
assert.equal(q['MDA.TO'].mcap,7706000000);
assert.equal(q['MDA-CA'].mcap,q['MDA.TO'].mcap);
assert.equal(q['SHEL-GB'].price,37.225);
assert.equal(q['SHEL-GB'].mcap,209695000000,'Pence conversion applies to price, not to pound-denominated cap');
const sec=(sym,type='stock')=>({sec:true,sym,type,cur:'USD'});
assert.match(c.detCapValue(sec('MDA.TO'),q['MDA.TO'],'USD').text,/^C\$7\.71B$/);
assert.match(c.companyCapText(sec('ASML-NL'),q['ASML-NL']),/^€502\.81B$/);
assert.equal(c.detCapValue(sec('MDA.TO'),{cur:'CAD'},'USD',q['MDA.TO']).cur,'CAD');
assert.equal(c.detCapValue(sec('MDA.TO'),{mcap:NaN},'USD').text,'--');
assert.match(c.capCell(sec('SOXL','etf'),q.SOXL,'USD')[0],/^≈20\.0B/);
assert.match(c.capCell(sec('SOXL','etf'),q.SOXL,'USD')[1],/Estimate · holdings file: 2026-12-21/);
assert.match(c.capCell(sec('OKLL','etf'),{mcap:12},'USD')[0],/^36\.6M/);
assert.equal(c.detCapValue(sec('UNSOURCED','etf'),{mcap:25e9,cur:'USD'},'USD').text,'--','Exchange market cap is not ETF net assets');
assert.equal(c.detCapValue(sec('STOCK_TYPED_ETF'),{mcap:25e9,cur:'USD',etf:true},'USD').text,'--');
console.log('PASS: Canadian aliases and currency, EUR/GBP display units, issuer precedence, dated SOXL estimate, and no generic ETF quote fallback');
