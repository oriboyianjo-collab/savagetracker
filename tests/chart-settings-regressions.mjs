import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const read = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
const asJSON = value => JSON.parse(JSON.stringify(value));
const key='portfolioTracker.chartPrefs.v1';
const definitions=[{id:'xsma',p:[['n','Period',50]]},{id:'xema',p:[['n','Period',50]]}];
function load(saved){
 const window={}, storage=new Map(saved!==undefined?[[key,saved]]:[]);
 const I18n={language:'en',messages:{},registerIds(ids){Object.assign(this.messages,ids);},p(id,he){return this.language==='en'?(this.messages[id]??he):he;}};
 vm.runInNewContext(read('chart-prefs.js'),{window,I18n,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
 window.ChartPrefs.setCatalog(definitions);
 return {prefs:window.ChartPrefs,storage,I18n};
}
{
 const {prefs,storage,I18n}=load('not JSON');
 const small=prefs.read('small',{volume:false}),large=prefs.read('large',{cost:false});
 assert.equal(small.range,'YTD');assert.equal(small.style,'candle');assert.equal(small.previous,true);assert.equal(small.extended,false);
 assert.equal(large.previous,false);assert.equal(small.volume,false);assert.equal(large.volume,true);assert.equal(large.cost,false);assert.equal(large.scale,'linear');
 assert.equal(storage.get(key),'not JSON');assert.equal(prefs.tr('title'),'Charts');I18n.language='he';assert.equal(prefs.tr('title'),'גרפים');
 console.log('PASS legacy preferences, safe default recovery and bilingual labels');
}
{
 const config={small:{range:'3M',style:'line',enabled:{sma20:false,ema20:true},custom:[{id:'xema',p:{n:13}},{id:'xema',p:{n:20}},{id:'unknown',p:{n:13}}]},large:{range:'6M',scale:'log',volume:false}};
 const {prefs,storage}=load(JSON.stringify(config));
 const preferred=prefs.inheritedMA([{enabled:true,period:20},{enabled:true,period:50}],[{enabled:true,period:20}]);
 const small=prefs.read('small',{enabled:preferred}),large=prefs.read('large');
 assert.equal(small.range,'3M');assert.equal(small.style,'line');assert.equal(large.range,'6M');assert.equal(large.scale,'log');assert.equal(large.volume,false);
 assert.equal(small.scale,'linear');assert.equal(small.enabled.sma20,false);assert.equal(small.enabled.sma50,true);
 assert.equal(prefs.useLegacyMA(small,'SMA',20),false);assert.equal(prefs.useLegacyMA(small,'SMA',50),true);
 assert.equal(prefs.useLegacyMA(small,'EMA',20),false);assert.equal(prefs.useLegacyMA(small,'EMA',13),false);
 assert.deepEqual(asJSON(prefs.studies(small)),[{id:'xema',p:{n:20}},{id:'xema',p:{n:13}}]);
 small.custom[0].p.n=3;large.volume=true;assert.equal(prefs.read('small').custom[0].p.n,13);assert.equal(prefs.read('large').volume,false);
 assert.equal(storage.get(key),JSON.stringify(config));
 console.log('PASS separate scopes, explicit override of legacy chart MA, custom deduplication and session copy isolation');
}
{
 const calls={labels:[],colored:[]};
 const ctx=new Proxy({},{get(t,k){if(k==='measureText')return s=>({width:String(s).length*6});
   if(k==='fillText')return s=>calls.labels.push(String(s));
   if(k==='fill')return ()=>calls.colored.push(t.fillStyle);
   return k in t?t[k]:()=>{};}});
 const el=()=>({style:{},appendChild(){},addEventListener(){},remove(){},getContext:()=>ctx,getBoundingClientRect:()=>({width:390,height:420})});
 const env={window:{devicePixelRatio:1},document:{createElement:el},ResizeObserver:class{observe(){}disconnect(){}},requestAnimationFrame:()=>0};
 vm.runInNewContext(read('sc-charts.js'),env);
 const chart=env.window.SavageCharts.createChart(el(),{}), prices=chart.addCandlestickSeries({});
 prices.setData([10,20,40,80].map((v,i)=>({time:1700000000+i*86400,open:v,high:v*1.01,low:v*.99,close:v,...(i===2?{color:'#a78bfa'}:{})})));
 const vol=chart.addHistogramSeries({priceScaleId:'vol',volumePane:{priceBottom:.2}});vol.priceScale().applyOptions({scaleMargins:{top:.82,bottom:0}});vol.setData([0,100,200,400].map((value,i)=>({time:1700000000+i*86400,value})));
 chart.resize(390,420);const before=vol.priceToCoordinate(200);
 chart.priceScale('right').applyOptions({mode:1});chart.resize(390,420);
 const y=v=>prices.priceToCoordinate(v),roundtrip=v=>prices.coordinateToPrice(y(v));
 assert.ok(Math.abs((y(10)-y(20))-(y(20)-y(40)))<1e-9);assert.ok(Math.abs(roundtrip(27.5)-27.5)<1e-9);
 assert.equal(chart.priceScale('right').options().mode,1);assert.equal(vol.priceToCoordinate(200),before);assert.ok(calls.colored.includes('#a78bfa'));
 chart.priceScale('right').applyOptions({mode:0});chart.resize(390,420);assert.ok(Math.abs((y(20)-y(30))-(y(30)-y(40)))<1e-9);
 let drawn=0;const scratch=chart.addLineSeries({lastValueVisible:false});scratch.attachPrimitive({paneViews:()=>[{renderer:()=>({draw(target){target.useMediaCoordinateSpace(({mediaSize})=>{if(mediaSize.width>0)drawn++;});}})}]});
 chart.resize(390,420);assert.equal(drawn,1);chart.removeSeries(scratch);chart.resize(390,420);assert.equal(drawn,1);
 console.log('PASS true price-space log transform/round-trip, unaffected volume scale, extended candle colors and removable study primitives');
}
const releases=JSON.parse(read('whatsnew.json')), notes=releases.v472;
assert.ok(releases.v471?.en?.some(note=>note.includes('Footnote')), 'AZ release entry is preserved');
assert.match(read('index.html'),/const APP_VER = 472;/);assert.match(read('sw.js'),/portfolio-shell-v472/);
for(const phrase of [...notes.he,...notes.en])assert.ok([...phrase].length<=45);
console.log('PASS coordinated v472 app/cache and short bilingual release note');
