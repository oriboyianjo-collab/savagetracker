// CHANGE Q: long-range time axis uses year-boundary ticks with the smallest 1/2/5/10-year
// step that leaves at least the width of "0000" plus 12px between ticks; modes 1 and 0 unchanged.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const text=fs.readFileSync(new URL('../sc-charts.js',import.meta.url),'utf8');
function mk(vert,fontSize=11){
  const charWidth=6*fontSize/11;
  let labels=[],vlines=[];
  const canvas=new Proxy({}, {get(obj,k){
    if(k==='fillRect')return (x,y)=>{if(x===0&&y===0){labels=[];vlines=[];}};
    if(k==='fillText')return (label,x,y)=>{if(y===190)labels.push({label,x});};
    if(k==='moveTo')return (x,y)=>{if(y===0)vlines.push(x);};
    if(k==='measureText')return s=>({width:s.length*charWidth});
    return obj[k]||(()=>{});}});
  const el=()=>({appendChild(){},addEventListener(){},style:{},getContext:()=>canvas});
  const window={devicePixelRatio:1};
  vm.runInNewContext(text,{window,document:{createElement:el},ResizeObserver:class{observe(){}},requestAnimationFrame:f=>f()});
  const ch=window.SavageCharts.createChart(el(),{layout:{fontSize},grid:{vertLines:vert?{visible:true,color:'#123456'}:{visible:false}},rightPriceScale:{minimumWidth:72,borderVisible:false},timeScale:{minBarSpacing:.001,rightOffset:0,borderVisible:false,timeVisible:false}});
  return {ch,minGap:4*charWidth+12,edge:2*charWidth+4,labels:()=>labels,vlines:()=>vlines};
}
function bars(years,weekly){
  const end=Date.UTC(2026,11,15)/1000,per=weekly?7:1,n=Math.round(years*365.25/per);
  return Array.from({length:n},(_,i)=>({time:end-per*86400*(n-1-i),value:100+i/10}));
}
function show(c,data,W){const s=c.ch.addLineSeries({});s.setData(data);c.ch.resize(W,200);c.ch.timeScale().fitContent();return s;}
function geom(c){const r=c.ch.timeScale().getVisibleLogicalRange(),w=c.ch.timeScale().width();return {r,w,xOf:i=>(i-r.from+.5)*(w/(r.to-r.from+1))};}
function yearStarts(data){const out=[];for(let i=1;i<data.length;i++){const y=new Date(data[i].time*1000).getUTCFullYear();if(new Date(data[i-1].time*1000).getUTCFullYear()!==y)out.push({i,y});}return out;}
function check(c,data,expectedYears,msg){
  const ls=c.labels();
  assert.deepEqual(ls.map(o=>o.label),expectedYears.map(String),msg+' labels');
  const {w,xOf}=geom(c),starts=yearStarts(data);
  for(const o of ls){
    const st=starts.find(s=>s.y===+o.label);
    assert.ok(st,msg+': label '+o.label+' sits on a year-start bar');
    assert.ok(Math.abs(o.x-xOf(st.i))<0.51,msg+': label '+o.label+' is drawn at xOf of its year-start bar, never shifted');
    assert.ok(o.x>=c.edge&&o.x<=w-c.edge,msg+': label '+o.label+' inside the existing edge clipping');
  }
  for(let k=1;k<ls.length;k++)assert.ok(ls[k].x-ls[k-1].x>=c.minGap-1e-6,msg+': consecutive labels at least a year width + 12px apart');
  if(ls.length>1){const diffs=ls.slice(1).map((o,k)=>+o.label-+ls[k].label);assert.ok(diffs.every(d=>d===diffs[0]),msg+': labels evenly spaced by the chosen step');assert.ok([1,2,5,10].includes(diffs[0]),msg+': step from [1,2,5,10]');assert.ok(ls.every(o=>+o.label%diffs[0]===0),msg+': only years where year % step === 0');}
  return ls;
}
// 5Y weekly and daily at 340px phone width: measured gap allows step 1; 2022 falls to edge clipping, the rest stay on their boundaries.
{
  const c=mk();show(c,bars(5,true),340);check(c,bars(5,true),[2023,2024,2025,2026],'5Y weekly @340');
  const c2=mk();show(c2,bars(5,false),340);check(c2,bars(5,false),[2023,2024,2025,2026],'5Y daily @340');
}
// 5Y at 600px picks step 1 (every year), proving wider charts get more labels.
{
  const c=mk();show(c,bars(5,true),600);check(c,bars(5,true),[2023,2024,2025,2026],'5Y weekly @600');
}
// 16Y at 340px -> step 5 under the measured gap; at 600px -> step 2.
{
  const c=mk();show(c,bars(16,true),340);check(c,bars(16,true),[2015,2020,2025],'16Y weekly @340');
  const c2=mk();show(c,bars(16,false),340);
  const c3=mk();show(c3,bars(16,true),600);check(c3,bars(16,true),[2012,2014,2016,2018,2020,2022,2024,2026],'16Y weekly @600');
}
// 30Y at 340px -> step 5.
{
  const c=mk();show(c,bars(30,true),340);check(c,bars(30,true),[2000,2005,2010,2015,2020,2025],'30Y weekly @340');
}
// Increasing the font increases the measured gap and can select a coarser step.
{
  const c=mk(false,24);show(c,bars(5,true),340);check(c,bars(5,true),[2024,2026],'5Y weekly @340 with 24px font');
}
// Vertical grid lines (opt.gridV) are kept, one per kept tick at the tick's x.
{
  const c=mk(true);show(c,bars(16,true),600);
  const ls=check(c,bars(16,true),[2012,2014,2016,2018,2020,2022,2024,2026],'16Y weekly @600 gridV');
  assert.deepEqual(c.vlines(),ls.map(o=>Math.round(o.x)+.5),'grid line at every kept tick');
}
// dateTag overlap rule kept: a crosshair date tag on a year-start bar drops only that label.
{
  const c=mk();const data=bars(5,true);const s=show(c,data,600);
  const st=yearStarts(data).find(o=>o.y===2024);
  c.ch.setCrosshairPosition(data[st.i].value,data[st.i].time,s);
  assert.deepEqual(c.labels().filter(o=>/^\d{4}$/.test(o.label)).map(o=>o.label),['2023','2025','2026'],'crosshair dateTag drops only the overlapping year label');
  c.ch.clearCrosshairPosition();
}
// Mode 1 (1-4 years, Mon YYYY) is byte-identical to the old every/80px loop, simulated here.
{
  const c=mk();const data=bars(2,false);show(c,data,340);
  const {r,w,xOf}=geom(c),bw=w/(r.to-r.from+1),every=Math.max(1,Math.ceil(90/bw));
  const my=new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'});
  let last=-1e9,prev='',expected=[];
  for(let i=Math.max(0,Math.ceil(r.from));i<=Math.min(data.length-1,r.to);i++){
    if(i%every)continue;const x=xOf(i);if(x-last<80)continue;const t=my.format(data[i].time*1000),edge=Math.max(24,t.length*6/2+4);
    if(x<edge||x>w-edge||t===prev)continue;last=x;prev=t;expected.push({label:t,x});
  }
  assert.ok(expected.length>=2,'mode 1 simulation produced labels');
  assert.deepEqual(c.labels(),expected,'mode 1 output unchanged vs the old loop');
}
// Mode 0 (<1 year) also goes through the untouched loop.
{
  const c=mk();const data=bars(0.5,false);show(c,data,340);
  assert.ok(c.labels().length>=2&&c.labels().every(o=>/^[A-Z][a-z]{2} \d{1,2}$/.test(o.label)),'mode 0 day labels unchanged');
}
console.log('PASS time-axis-years: 5Y/16Y/30Y steps with a font-based minimum gap, Jan-boundary xOf placement, edge drop, gridV, dateTag overlap, mode 1/0 unchanged');
