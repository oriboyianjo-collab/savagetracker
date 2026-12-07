import fs from 'fs';import vm from 'vm';import assert from 'assert';
const src=fs.readFileSync(new URL('../sc-charts.js',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
function env(){
  const draws=[];let cur=null;
  const ctx=new Proxy({},{get(t,k){if(k==='measureText')return s=>({width:String(s).length*6});
    if(k==='fillText')return (s,x,y)=>{ if(cur&&t.textAlign==='right')cur.push({s:String(s),x,y,v:parseFloat(String(s).replace(/,/g,''))}); };
    if(k==='fillRect')return (x,y,w,h)=>{ if(x===0&&y===0){cur=[];draws.push(cur);} };
    if(k in t)return t[k];return ()=>{};},set(t,k,v){t[k]=v;return true;}});
  const mkEl=()=>({style:{},appendChild(){},addEventListener(){},remove(){},getContext:()=>ctx,getBoundingClientRect:()=>({width:400,height:300,left:0,top:0}),setPointerCapture(){}});
  const win={devicePixelRatio:1};
  const sb={window:win,document:{createElement:mkEl},ResizeObserver:class{observe(){}disconnect(){}},requestAnimationFrame:f=>0,cancelAnimationFrame(){},Math,Number,Date,Set,Map,String,Array,Object,Proxy,parseFloat,isFinite,console};
  vm.runInNewContext(src,sb);
  return {win,draws};
}
const PH=300-22;
function run(bars,{H=300,vol=false,fmt=null}={}){
  const {win,draws}=env();const el=mkElLike();
  const ch=win.SavageCharts.createChart(el,{layout:{background:{color:'#182235'},textColor:'#aab4c3'},localization:fmt?{priceFormatter:fmt}:{}});
  const cs=ch.addCandlestickSeries({});
  if(vol){const v=ch.addHistogramSeries({priceScaleId:''});v.priceScale().applyOptions({scaleMargins:{top:.8,bottom:0}});v.setData(bars.map((b,i)=>({time:1700000000+i*86400,value:1e6+i})));}
  cs.setData(bars.map((b,i)=>({time:1700000000+i*86400,open:b[0],high:b[1],low:b[2],close:b[3]})));
  ch.resize(400,H);
  const last=draws[draws.length-1];return {labels:last.filter(l=>Number.isFinite(l.v)&&l.x===392),ch,cs,ph:H-22};
}
function mkElLike(){return {appendChild(){},getBoundingClientRect:()=>({width:400,height:300}),style:{}};}
const mk=(lo,hi,n=40)=>Array.from({length:n},(_,i)=>{const t=lo+(hi-lo)*(i/(n-1));return [t,Math.min(hi,t+(hi-lo)*.03),Math.max(lo,t-(hi-lo)*.03),t];}).map((b,i,a)=>i==0?[lo,lo+(hi-lo)*.05,lo,lo+(hi-lo)*.02]:i==n-1?[hi-(hi-lo)*.02,hi,hi-(hi-lo)*.05,hi]:b);
function check(name,lo,hi,opts){
  const {labels,ph}=run(mk(lo,hi),opts);
  assert.ok(labels.length>=2,name+' labels '+labels.length);
  const mx=Math.max(...labels.map(l=>l.v)),mn=Math.min(...labels.map(l=>l.v));
  assert.ok(mx>=hi-1e-12,`${name}: top label ${mx} < data max ${hi}`);
  assert.ok(mn<=lo+1e-12,`${name}: bottom label ${mn} > data min ${lo}`);
  labels.forEach(l=>assert.ok(l.y>=7-1&&l.y<=ph-7+1,`${name}: label ${l.s} y=${l.y} outside plot`));
  console.log(`PASS ${name}: labels ${labels.map(l=>l.s).join(' ')}`);
}
check('100..218',100,218);
check('24,000..26,900',24000,26900);
check('0.0012..0.0019',0.0012,0.0019,{fmt:v=>v.toFixed(5)});
check('100..218 with overlay volume scale',100,218,{vol:true});
check('small plot height',100,218,{H:140});
{ // flat data
  const bars=Array.from({length:20},()=>[50,50,50,50]);const {labels}=run(bars);
  assert.ok(labels.length>=1);console.log('PASS flat 50.00: labels '+labels.map(l=>l.s).join(' '));}
{ // old behaviour reference: label list is not clipped when the axis is wide (1,000.00-style labels fit the measured width)
  const {labels}=run(mk(900,1010));assert.ok(labels.every(l=>l.x===392));assert.ok(Math.max(...labels.map(l=>l.v))>=1010);console.log('PASS 900..1010 top label >= data max');}
{ // overlay volume scale unaffected: volume series keeps its own scale (no extension applied to it)
  const {win,draws}=env();const ch=win.SavageCharts.createChart(mkElLike(),{});const v=ch.addHistogramSeries({priceScaleId:''});v.priceScale().applyOptions({scaleMargins:{top:.8,bottom:0}});
  const t=Array.from({length:10},(_,i)=>({time:1700000000+i*86400,value:100+i}));v.setData(t);ch.resize(400,300);
  const y0=v.priceToCoordinate(109);assert.ok(Math.abs(y0-278*.8)<1e-6,'overlay top margin y '+y0);console.log('PASS overlay-only scale keeps its margins (y='+y0+')');}
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=392);console.log('PASS sw.js v392');
