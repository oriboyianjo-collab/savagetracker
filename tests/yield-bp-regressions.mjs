import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const part=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i);assert.ok(i>=0&&j>i,a);return html.slice(i,j);};

// --- Watchlist table row model: yields carry the signed bp change, stocks and funds stay blank
const q=new Map(),saved=new Map(),av30={},av3m={};
const ctx=vm.createContext({I18n:{language:'en',p:(id,he)=>he},localStorage:{getItem:()=>null,setItem:(k,v)=>saved.set(k,v)},
  iq:it=>q.get(it.sym),av30,av3m,fundFor:()=>null,isVixSym:()=>false,isFundDet:it=>it.type==='etf',DET_DASH:'--',
  wlDayView:(it,d)=>({pct:d?.prev?(d.price/d.prev-1)*100:null,extO:d?.ext}),
  fmtInst:(it,n)=>it.cur+n,fmtPrice:(n,cur)=>cur+n,dispCur:()=>'USD',displayBase:c=>c,convertCur:(n,from,to)=>from===to?n:n/4,
  detFmtBig:n=>n>=1e6?n/1e6+'M':String(n),detFmtN:(n,d)=>n.toFixed(d),
  detCapValue:(it,quote,cur)=>({value:quote?.mcap,text:quote?.mcap?String(quote.mcap):'--',cur}),
  detFmtDate:v=>typeof v==='string'?v:'--',detNextEarnings:(it,quote)=>quote?.x?.ne,esc:x=>String(x),
  fmtPct:v=>v==null?'—':v.toFixed(2)+'%',
  drawWatch:()=>{},wlSortMenu:null,wlEditing:null});
vm.runInContext([
  part('function chgInst(','// ---- bars ----'),
  part('const POS_TABLE_GROUPS =','const POS_TABLE_DEFAULT'),
  part('const ptLabel=','function posTableRow('),
  part('const WL_TABLE_KEY=','let wlTableIssuerLoading=')
].join('\n'),ctx);
const run=s=>vm.runInContext(s,ctx),plain=x=>JSON.parse(JSON.stringify(x));

q.set('US10Y',{price:4.512,prev:4.518,cur:'USD'});
const tenYear=plain(run("wlTableRow({sym:'US10Y',y:1,dp:3,cur:'USD'},['dayPct','price'])"));
assert.equal(tenYear.bp,'<bdi dir="ltr">-0.6</bdi> נ״ב','yield row carries the signed bp change');
assert.ok(tenYear.day<0,'the % pill keeps its own negative value');
q.set('US30Y',{price:4.9,prev:4.87,cur:'USD'});
assert.equal(plain(run("wlTableRow({sym:'US30Y',y:1,dp:3,cur:'USD'},['dayPct'])")).bp,'<bdi dir="ltr">+3.0</bdi> נ״ב');
q.set('US10Y',{price:4.512,cur:'USD'});
assert.equal(plain(run("wlTableRow({sym:'US10Y',y:1,dp:3,cur:'USD'},['dayPct'])")).bp,'','no prev close means no bp line');
q.set('ACME',{price:102,prev:100,cur:'USD'});
assert.equal(plain(run("wlTableRow({sym:'ACME',cur:'USD'},['dayPct','price'])")).bp,'','stock rows keep an empty bp field');
q.set('SPY',{price:500,prev:495,cur:'USD'});
assert.equal(plain(run("wlTableRow({sym:'SPY',type:'etf',cur:'USD'},['dayPct'])")).bp,'','ETF rows keep an empty bp field');
console.log('PASS Watchlist table row: bp only for yields with a prev close; blank for stocks, ETFs and missing prev');

// --- Both tables render the line between the % pill and the price, and patch it live
const paint=part('function wlTablePaint(','function wlTableEditor(');
assert.match(paint,/<small class="ybp \$\{cls\(day\)\}" data-f="hb">\$\{bp\}<\/small>/,'Watchlist table renders the bp line between pill and price');
assert.ok(paint.indexOf('data-f="hd"')<paint.indexOf('data-f="hb"')&&paint.indexOf('data-f="hb"')<paint.indexOf('data-f="hp"'),'Watchlist order: pill, bp, price');

const patch=part('function patchPosTableRows(','function tableColumnsEditor(');
assert.match(patch,/\$\{f\('hb','small'\)\}/,'Positions table renders the bp line');
assert.ok(patch.indexOf("f('hd')")<patch.indexOf("f('hb','small')")&&patch.indexOf("f('hb','small')")<patch.indexOf("f('hp','span')"),'Positions order: pill, bp, price');
assert.match(patch,/if\(k==='hb'\)\{if\(el\.innerHTML!==text\)el\.innerHTML=text;\}/,'Positions live update patches the bp line as HTML (it holds a <bdi> number)');

const card=part('function cardFields(','// ---------- splits');
assert.match(card,/isUsTreasuryYield\(original\.sym\) && original\.price!=null && original\.prev>0 \? chgInst\(\{y:1\}, original\.price, original\.prev\) : null/,'positions use chgInst for the bp text');
assert.match(card,/hb:\[ybp \? ybp\.sub : '', 'ybp '\+cls\(original\.dayPct\)\]/,'the bp field is always present so the in-place update never sees an undefined field');

assert.match(html,/\.pos-table \.pt-dayPct \.pc-d \.ybp\{[^}]*text-align:center[^}]*white-space:nowrap[^}]*tabular-nums/,'bp line is centred, single-line and tabular');
assert.match(html,/\.pos-table \.pt-dayPct \.pc-d \.ybp:empty\{display:none\}/,'an empty bp line takes no room');

// --- Version trio
assert.match(html,/const APP_VER = 503;/);
assert.match(readFileSync(new URL('../sw.js',import.meta.url),'utf8'),/const CACHE = 'portfolio-shell-v503';/);
const wn=JSON.parse(readFileSync(new URL('../whatsnew.json',import.meta.url),'utf8'));
assert.equal(wn.v503.he.length,1);assert.equal(wn.v503.en.length,1);
assert.ok(wn.v503.he[0].length<=45&&wn.v503.en[0].length<=45,'whatsnew lines stay within the 45-character banner limit');
assert.ok(wn.v502&&wn.v501,'earlier release notes are kept');
console.log('PASS Yield bp line: both tables render and patch it, CSS centres it, v503 version trio in sync');
