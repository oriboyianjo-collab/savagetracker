import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const cut=(a,b)=>{const i=html.indexOf(a);assert.ok(i>=0,a);const j=html.indexOf(b,i);assert.ok(j>=0,b);return html.slice(i,j+b.length);};
const src=cut('function idxStockTile(x){',"\nfunction sparkSvg");
let ses='pre';
const sb={preOf:q=>q&&q.pre?Object.assign({kind:'pre'},q.pre):null,fmtPct:v=>(v>0?'+':'')+v.toFixed(2)+'%',fmtLvl:v=>v.toFixed(2)};
vm.runInNewContext(src.replace(/\nfunction sparkSvg[\s\S]*$/,''),sb);
const T=(k,s,type)=>({k,s,sym:s,type});
assert.equal(sb.idxStockTile(T('sec:SOXX','SOXX','etf')),true);
assert.equal(sb.idxStockTile(T('sec:NVDA','NVDA','stock')),true);
assert.equal(sb.idxStockTile(T('sec:FUND','VTSAX','fund')),true);
for(const [k,s,t] of [['spx','.SPX','stock'],['ndx','.NDX','stock'],['sec:ILS=','ILS=','stock'],['sec:.DXY','.DXY','index'],['sec:@GC.1','@GC.1','future'],['sec:BTC','BTC.CM=','crypto'],['sec:US10Y','US10Y','index'],['sec:TEVA.TA','TEVA.TA','stock'],['sec:EURILS=','EURILS=','index']])assert.equal(sb.idxStockTile(T(k,s,t)),false,s);
const q={pre:{price:132.68,pct:0.62,ts:1}};
const h=sb.idxExtLine(T('sec:SOXX','SOXX','etf'),q);
assert.ok(/is-pre/.test(h)&&/\+0\.62%/.test(h)&&/132\.68/.test(h)&&/idx-f/.test(h)&&/pos/.test(h));
assert.equal(sb.idxExtLine(T('sec:SOXX','SOXX','etf'),{}),'');          // regular hours: no line
assert.equal(sb.idxExtLine(T('sec:ILS=','ILS=','stock'),q),'');          // currency tile: unchanged
assert.equal(sb.idxExtLine(T('spx','.SPX','stock'),q),'');                // index tile: its own futures line
assert.ok(/const xe = pr && !idxStockTile\(x\)/.test(html),'no name-row pre badge on stock tiles');
assert.ok(/\$\{sessionLine \? futLine\(x\.k\) : idxExtLine\(x,q\)\}/.test(html),'render wiring');
console.log('PASS stock/fund tile phase line: stocks and funds only, hidden outside extended hours, other tiles unchanged');
