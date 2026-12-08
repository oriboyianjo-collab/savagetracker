import fs from 'fs';import vm from 'vm';import assert from 'assert';
const src=fs.readFileSync(new URL('../sc-charts.js',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const FS=11;
function env(){
  const draws=[];let cur=null;
  const ctx=new Proxy({},{get(t,k){if(k==='measureText')return s=>({width:String(s).length*6});
    if(k==='fillText')return (s,x,y)=>{if(cur&&t.textAlign==='right'&&x===392)cur.labels.push({s:String(s),y,v:parseFloat(String(s).replace(/,/g,''))});};
    if(k==='moveTo')return (x,y)=>{if(cur&&x===0&&Math.abs(y%1-.5)<1e-9)cur.pendingGrid=y;};
    if(k==='lineTo')return (x,y)=>{if(cur&&cur.pendingGrid!==undefined&&y===cur.pendingGrid&&x>300)cur.grid.push(y);cur&&(cur.pendingGrid=undefined);};
    if(k==='fillRect')return (x,y)=>{if(x===0&&y===0){cur={labels:[],grid:[]};draws.push(cur);}};
    if(k in t)return t[k];return ()=>{};},set(t,k,v){t[k]=v;return true;}});
  const mkEl=()=>({style:{},appendChild(){},addEventListener(){},remove(){},getContext:()=>ctx,getBoundingClientRect:()=>({width:400,height:300,left:0,top:0}),setPointerCapture(){}});
  const win={devicePixelRatio:1};
  const sb={window:win,document:{createElement:mkEl},ResizeObserver:class{observe(){}disconnect(){}},requestAnimationFrame:f=>0,cancelAnimationFrame(){},Math,Number,Date,Set,Map,String,Array,Object,Proxy,parseFloat,isFinite,console,RegExp};
  vm.runInNewContext(src,sb);return {win,draws};
}
const TS=i=>1700000000+i*86400;
function candles(lo,hi,n){return Array.from({length:n},(_,i)=>{const f=i/(n-1),c=lo+(hi-lo)*(0.5+0.5*Math.sin(i*1.3))*0.9+(hi-lo)*0.05;return {time:TS(i),open:c-1,high:Math.min(hi,c+(hi-lo)*.08),low:Math.max(lo,c-(hi-lo)*.08),close:c};}).map((b,i,a)=>{if(i===0)b.low=lo;if(i===1)b.high=hi;return b;});}
function run(bars,{cost=null,lines=[],lastVisible=true,H=300}={}){
  const {win,draws}=env();const ch=win.SavageCharts.createChart({appendChild(){},getBoundingClientRect:()=>({width:400,height:300}),style:{}},{layout:{background:{color:'#182235'},textColor:'#aab4c3'}});
  const cs=ch.addCandlestickSeries({lastValueVisible:lastVisible});cs.setData(bars);
  const dlo=Math.min(...bars.map(b=>b.low)),dhi=Math.max(...bars.map(b=>b.high));
  for(const [name,val] of lines){const l=ch.addLineSeries({lastValueVisible:false,priceLineVisible:false});l.__ctName=name;l.setData(bars.map(b=>({time:b.time,value:val})));}
  if(cost!==null)cs.createPriceLine({price:cost,axisLabelVisible:true,title:'Cost'});
  ch.resize(400,H);const ph=H-22;const d=draws[draws.length-1];
  const pills=[];if(cost!==null)pills.push(Math.min(Math.max(cs.priceToCoordinate(cost),8),ph-8));
  if(lastVisible)pills.push(Math.min(Math.max(cs.priceToCoordinate(bars[bars.length-1].close),8),ph-8));
  return {labels:d.labels.filter(l=>Number.isFinite(l.v)),grid:d.grid,pills,ph,cs,dlo,dhi};
}
const covered=(y,pills)=>pills.some(yc=>y+FS/2>yc-10&&y-FS/2<yc+10);
function common(name,r){
  assert.ok(r.labels.length>=2,name+': labels');
  r.labels.forEach(l=>assert.ok(!covered(l.y,r.pills),`${name}: label ${l.s} at y=${l.y} overlaps a pill`));
  assert.ok(Math.max(...r.labels.map(l=>l.v))>=r.dhi-1e-9,`${name}: no drawn label above data max ${r.dhi}: ${r.labels.map(l=>l.s)}`);
  assert.ok(Math.min(...r.labels.map(l=>l.v))<=r.dlo+1e-9,`${name}: no drawn label below data min ${r.dlo}: ${r.labels.map(l=>l.s)}`);
}
const MA=[['EMA 20',350],['EMA 50',344],['EMA 200',315],['SMA 50',344.7],['SMA 100',333],['SMA 150',322]];
{ const r=run(candles(339.8,360,22),{cost:100,lines:MA});common('Month 1D',r);
  const fill=(r.cs.priceToCoordinate(r.dlo)-r.cs.priceToCoordinate(r.dhi))/r.ph;assert.ok(fill>=.45,'Month 1D: candles fill only '+(fill*100).toFixed(0)+'% of the plot');
  console.log('PASS Month 1D: EMA/SMA do not stretch the scale (candles fill '+(fill*100).toFixed(0)+'%), no label under a pill, labels '+r.labels.map(l=>l.s).join(' ')); }
{ const r=run(candles(345,357,5),{cost:100,lines:MA});common('Week 1D',r);
  const fill=(r.cs.priceToCoordinate(r.dlo)-r.cs.priceToCoordinate(r.dhi))/r.ph;assert.ok(fill>=.45,'Week 1D fill '+fill);
  console.log('PASS Week 1D: labels '+r.labels.map(l=>l.s).join(' ')+' (candles fill '+(fill*100).toFixed(0)+'%)'); }
{ const r=run(candles(339.8,360,22),{cost:100});
  assert.ok(r.labels.some(l=>l.v<r.dlo),'(a) expected a drawn label below the low: '+r.labels.map(l=>l.s));common('(a)',r);
  console.log('PASS (a) Cost pinned at the bottom hides the lowest tick, a drawn label below the low exists (335)'); }
{ const bars=candles(100,218,40);bars[bars.length-1].close=218;bars[bars.length-1].high=218;const r=run(bars,{});
  assert.ok(r.labels.some(l=>l.v===240),'(b) expected a drawn 240 label above 218: '+r.labels.map(l=>l.s));common('(b)',r);
  console.log('PASS (b) last price at the high hides the 220 tick, a drawn label above 218 exists (240)'); }
{ const r=run(candles(339.8,360,22),{cost:350});const near=r.labels.filter(l=>l.v===350);assert.equal(near.length,0,'(c) 350 label should be skipped');
  const y350=r.cs.priceToCoordinate(350);assert.ok(r.grid.some(g=>Math.abs(g-y350)<1.5),'(c) grid line at 350 must stay: '+r.grid+' vs '+y350);common('(c)',r);
  console.log('PASS (c) Cost line at 350 inside the range: 350 label skipped, grid line still drawn'); }
{ const r=run(candles(100,218,40),{lastVisible:false});assert.equal(r.labels.map(l=>l.s).join(' '),'100.0 120.0 140.0 160.0 180.0 200.0 220.0');
  console.log('PASS no pills: labels identical to CHANGE H ('+r.labels.map(l=>l.s).join(' ')+')'); }
{ // untagged line (benchmark) still widens the scale
  const r=run(candles(100,120,20),{lines:[['benchmark',160]],lastVisible:false});assert.ok(Math.max(...r.labels.map(l=>l.v))>=160,'untagged line must widen scale');console.log('PASS untagged line still widens the scale'); }
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=394);console.log('PASS sw.js v394');
