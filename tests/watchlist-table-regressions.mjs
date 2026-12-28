import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const part=(a,b)=>{const i=html.indexOf(a),j=html.indexOf(b,i);assert.ok(i>=0&&j>i,a);return html.slice(i,j);};
const q=new Map(),saved=new Map(),av30={},av3m={};
const ctx=vm.createContext({I18n:{language:'en'},localStorage:{getItem:()=>null,setItem:(k,v)=>saved.set(k,v)},iq:it=>q.get(it.sym),av30,av3m,
  fundFor:()=>null,isVixSym:()=>false,isFundDet:it=>it.type==='etf',DET_DASH:'--',
  wlDayView:(it,d)=>({pct:d?.prev?(d.price/d.prev-1)*100:null,extO:d?.ext}),
  fmtInst:(it,n)=>it.cur+n,fmtPrice:(n,cur)=>cur+n,dispCur:()=> 'USD',displayBase:c=>c,convertCur:(n,from,to)=>from===to?n:n/4,
  detFmtBig:n=>n>=1e6?n/1e6+'M':String(n),detFmtN:(n,d)=>n.toFixed(d),
  detCapValue:(it,q,cur)=>({value:q?.mcap,text:q?.mcap?String(q.mcap):'--',cur}),
  detFmtDate:v=>typeof v==='string'?v:'--',detNextEarnings:(it,q)=>q?.x?.ne,esc:x=>String(x),
  drawWatch:()=>{},wlSortMenu:null,wlEditing:null});
vm.runInContext([
  part('const POS_TABLE_GROUPS =','const POS_TABLE_DEFAULT'),
  part('const ptLabel=','function posTableRow('),
  part('const WL_TABLE_KEY=','let wlTableIssuerLoading=')
].join('\n'),ctx);
const run=s=>vm.runInContext(s,ctx),plain=x=>JSON.parse(JSON.stringify(x));
assert.deepEqual(plain(run('wlTablePrefs.cols')),['spark','dayPct','price','mcap','earn','beta','yh','av30']);
assert.equal(run("['qty','cost','avg','value','gainAmt','gainPct','pct'].some(k=>Object.hasOwn(WL_TABLE_COLS,k))"),false);
assert.deepEqual(plain(run("wlTableValidate({view:'full',cols:['price','symbol','price','qty','spark','earn'],sort:{valid:{key:'earn',dir:'asc'},invalid:{key:'qty',dir:'asc'},spark:{key:'spark',dir:'desc'}}})")),{view:'full',cols:['price','spark','earn'],sort:{valid:{key:'earn',dir:'asc'}}});
run("wlTableSetSort({id:'sample'},'earn')");assert.deepEqual(plain(run("wlTableSort({id:'sample'})")),{key:'earn',dir:'asc'});
run("wlTableSetSort({id:'sample'},'earn')");assert.deepEqual(plain(run("wlTableSort({id:'sample'})")),{key:'earn',dir:'desc'});
assert.deepEqual(plain(run("wlTableSort({id:'other'})")),{key:'dayPct',dir:'desc'});
assert.equal(JSON.parse(saved.get('portfolioTracker.watchTable.v1')).sort.sample.dir,'desc');
run("wlTableSave(wlTableValidate({cols:['price']}))");assert.deepEqual(plain(run("wlTableSort({id:'sample'})")),{key:'symbol',dir:'asc'});
q.set('ACME',{price:102,prev:100,cur:'ILS',mcap:400,ext:{kind:'after',price:104,pct:1.96},x:{ne:'27.01.2027',yh:120,beta:0,vol:0}});av30.ACME=40e6;
const row=plain(run("wlTableRow({sym:'ACME',cur:'ILS'},['symbol','dayPct','price','mcap','earn','beta','yh','vol','av30'])"));
assert.deepEqual(row.cells.price,{v:26,text:'ILS104'});assert.deepEqual(row.cells.mcap,{v:100,text:'400'});
assert.deepEqual(row.cells.earn,{v:20270127,text:'Jan 27'});assert.deepEqual(row.cells.yh,{v:30,text:'ILS120'});
assert.deepEqual(row.cells.beta,{v:0,text:'0.00'});assert.deepEqual(row.cells.vol,{v:null,text:''});
assert.deepEqual(row.cells.av30,{v:40e6,text:'40M'});assert.ok(Math.abs(row.day-2)<1e-9);assert.equal(row.ext.kind,'after');
const empty=plain(run("wlTableRow({sym:'NO',type:'etf',cur:'USD'},['dayPct','price','mcap','earn','beta','yh','av30'])"));
Object.values(empty.cells).forEach(c=>assert.deepEqual(c,{v:null,text:''}));
assert.equal(empty.priceText,'');assert.equal(empty.day,null);
const rendered=run("ptHeader(['symbol','spark','dayPct'],{key:'dayPct',dir:'desc'},wlTableCol,'data-wl-table-sort')");
assert.match(rendered,/aria-sort="descending"[^>]*><button[^>]*dayPct/);assert.match(rendered,/<span>Day<\/span><span class="pt-sort-arrow"/);assert.doesNotMatch(rendered,/data-wl-table-sort="spark"/);
assert.match(html,/wl-header-actions[^\n]+id="wlColumns"[^\n]+id="wlNew"/);
assert.match(html,/prefix:'wlTable'[^\n]+pinned:true/);
console.log('PASS Watchlist table defaults, safe preferences, per-list sort, blank/mixed-currency/session cells, header and shared Columns picker');

// The global expanded-chart capture listener must not claim the table's spark tap.
const tablePaint=part('function wlTablePaint(', 'function wlTableEditor(');
assert.match(tablePaint,/data-wl-spark=/,'Watchlist table sparks still have their own refresh hook');
assert.doesNotMatch(tablePaint,/data-spark=/,'Watchlist table sparks must delegate to their row instead of the global expanded-chart handler');

// Run the actual delegated click handler against targets nested in a Watchlist table.
const actions=[];
const list={id:'sample',items:[{sym:'ACME'},{sym:'SECOND'}]};
let onListClick;
const listClicks=vm.createContext({
  $:id=>{assert.equal(id,'wlLists');return {addEventListener:(type,fn)=>{assert.equal(type,'click');onListClick=fn;}};},
  wlPendingHtml:null,wlList:id=>id===list.id?list:null,wlEditing:null,
  secInst:item=>({symbol:item.sym}),openInstSheet:(item,range)=>actions.push(['open',item.symbol,range]),
  wlTableSetSort:(l,key)=>actions.push(['sort',l.id,key])
});
vm.runInContext(part("$('wlLists').addEventListener('click'","document.addEventListener('touchstart', ()=>{ wlGesture"),listClicks);
const el=(tag,attr={},dataset={},parent=null)=>({dataset,closest(selector){
  return selector.split(',').some(s=>{
    const [,name,key]=/^([\w-]*)(?:\[([\w-]+)\])?$/.exec(s)||[];
    return s==='.wls'?attr.class==='wls':name!==undefined&&(!name||tag===name)&&(!key||Object.hasOwn(attr,key));
  })?this:parent?.closest(selector)||null;
}});
const click=target=>onListClick({target});
const section=el('section',{class:'wls'},{l:list.id});
const rowEl=el('tr',{'data-wl-table-row':''},{wlTableRow:'SECOND'},section);
const dayCell=el('td',{}, {},rowEl);
click(el('b',{}, {},dayCell));
assert.deepEqual(actions.splice(0),[['open','SECOND','1D']],'clicking Day text in a non-Symbol cell opens that row’s stock sheet');
click(el('path',{}, {},el('svg',{}, {},dayCell)));
assert.deepEqual(actions.splice(0),[['open','SECOND','1D']],'nested chart SVG targets open the same stock sheet');
click(el('button',{}, {},dayCell));
assert.deepEqual(actions.splice(0),[],'unrelated interactive controls must not open the stock sheet');
click(el('span',{}, {},el('button',{'data-wl-details':''},{wlDetails:'SECOND'},rowEl)));
assert.deepEqual(actions.splice(0),[['open','SECOND','1D']],'the Symbol button still opens stock details exactly once');
click(el('span',{}, {},el('button',{'data-wl-table-sort':''},{wlTableSort:'dayPct'},section)));
assert.deepEqual(actions.splice(0),[['sort','sample','dayPct']],'sort takes priority and does not open stock details');
listClicks.wlPendingHtml='staged';
click(dayCell);
assert.deepEqual(actions,[],'rows awaiting a staged list swap stay inert');
console.log('PASS delegated Watchlist row/Chart clicks, Symbol activation, control isolation, sort priority and staged swap guard');
