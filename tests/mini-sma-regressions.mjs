import fs from 'fs';import vm from 'vm';import assert from 'assert';
const storage=new Map();const window={};const ls={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
const load=p=>vm.runInNewContext(fs.readFileSync(new URL(p,import.meta.url),'utf8'),{window,localStorage:ls});
load('../mini-sma.js');let M=window.MiniSMA;
assert.equal(JSON.stringify(M.config),JSON.stringify(Array.from({length:4},()=>({enabled:false,period:null}))));
assert.equal(JSON.stringify(M.values([1,2,3,4,5],3)),'[null,null,2,3,4]');
assert.equal(JSON.stringify(M.values([1,2,null,4,5,6,7],3)),'[null,null,null,null,null,5,6]');
assert.equal(JSON.stringify(M.values([2,4],1)),'[2,4]');
assert.equal(M.lines([1,2,3]).length,0);
console.log('PASS empty defaults, SMA sliding window, gap reset, period 1, insufficient history');
// Persistence: only portfolioTracker.miniSMA.v1 is read; the EMA key does not leak in.
storage.set('portfolioTracker.miniEMA.v1',JSON.stringify([{enabled:true,period:9},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]));
load('../mini-sma.js');M=window.MiniSMA;assert.equal(JSON.stringify(M.config),JSON.stringify(Array.from({length:4},()=>({enabled:false,period:null}))));
storage.set('portfolioTracker.miniSMA.v1',JSON.stringify([{enabled:true,period:50},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]));
load('../mini-sma.js');M=window.MiniSMA;assert.equal(JSON.stringify(M.config.map(x=>[x.enabled,x.period])),'[[true,50],[false,null],[false,null],[false,null]]');
load('../mini-ema.js');assert.equal(JSON.stringify(window.MiniEMA.config.map(x=>[x.enabled,x.period])),'[[true,9],[false,null],[false,null],[false,null]]');
console.log('PASS separate storage keys (miniSMA.v1 vs miniEMA.v1), no cross-talk');
// Warm-up: 49 prefix closes + visible bars -> SMA 50 finite at the first visible candle.
let all=[];function series(o){let data=[];const s={__opts:o,setData(d){data=d;},update(d){if(data.at(-1)?.time===d.time)data[data.length-1]=d;else data.push(d);},data(){return data;}};all.push(s);return s;}
const chart={addLineSeries:series,addAreaSeries:series,addCandlestickSeries:series,removeSeries(s){all=all.filter(x=>x!==s)},remove(){all=[]}};
const el={id:'warm'};M.attach(el,chart);M.setPrefix(el,Array.from({length:49},(_,i)=>i+1));
let primary=chart.addCandlestickSeries();primary.setData(Array.from({length:11},(_,i)=>({time:i,close:50+i})));
let sma=all.find(s=>s.__ctName==='SMA 50');assert.ok(sma);assert.equal(sma.data()[0].time,0);assert.equal(sma.data()[0].value,25.5);assert.equal(sma.data().length,11);assert.equal(sma.__opts.color,'#22d3ee');assert.equal(sma.__opts.lineWidth,1);assert.equal(sma.__opts.priceLineVisible,false);assert.equal(sma.__opts.lastValueVisible,false);assert.equal(sma.__opts.crosshairMarkerVisible,false);
console.log('PASS warm-up: SMA 50 finite from the first visible candle, cyan width-1 plain line');
// EMA 20 and SMA 50 together: two extra line series, correct colors, neither removes the other on refresh.
storage.set('portfolioTracker.miniEMA.v1',JSON.stringify([{enabled:true,period:20},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]));
storage.set('portfolioTracker.miniSMA.v1',JSON.stringify([{enabled:true,period:50},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]));
load('../mini-ema.js');load('../mini-sma.js');const E=window.MiniEMA;M=window.MiniSMA;
all=[];const chart2={addLineSeries:series,addAreaSeries:series,addCandlestickSeries:series,removeSeries(s){all=all.filter(x=>x!==s)},remove(){all=[]}};
const el2={id:'both'};E.attach(el2,chart2);M.attach(el2,chart2);
primary=chart2.addCandlestickSeries();primary.setData(Array.from({length:60},(_,i)=>({time:i,close:100+i})));
let ema=all.find(s=>s.__ctName==='EMA 20');sma=all.find(s=>s.__ctName==='SMA 50');
assert.ok(ema&&sma);assert.equal(ema.__opts.color,'#fbbf24');assert.equal(sma.__opts.color,'#22d3ee');assert.equal(all.length,3);
primary.update({time:59,close:200});
assert.equal(all.filter(s=>s.__ctName==='EMA 20').length,1);assert.equal(all.filter(s=>s.__ctName==='SMA 50').length,1);assert.equal(all.length,3);
chart2.remove();assert.equal(all.length,0);
console.log('PASS EMA 20 + SMA 50 coexist (#fbbf24 / #22d3ee), refresh keeps both, cleanup on remove');
// #perfChart isolation.
let calls=0;const perf={addLineSeries:()=>calls++};M.attach({id:'perfChart'},perf);perf.addLineSeries();assert.equal(calls,1);
console.log('PASS #perfChart never gets a MiniSMA attach');
// Source wiring.
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
assert.ok(html.includes('<script src="./mini-sma.js"></script>'));assert.ok(html.includes('href="./mini-sma.css"'));
assert.ok(html.includes("MiniEMA.attach(el,c,period=>el.__legacyChartMA('EMA',period));MiniSMA.attach(el,c,period=>el.__legacyChartMA('SMA',period));ChartTools.install(el,c);"));
assert.equal(html.split('setMiniPrefix(el').length-1,5);assert.equal(html.split('MiniEMA.setPrefix(').length-1,1);
assert.equal(html.split('MiniSMA.mountControls(el)').length-1,1);
assert.ok(html.includes("MiniEMA.mountControls(box.querySelector('[data-rci]')); MiniSMA.mountControls(box.querySelector('[data-rci]'));"));
assert.ok(html.includes('MiniEMA.setRedraw(redrawMinis); MiniSMA.setRedraw(redrawMinis);'));
const ml=html.slice(html.indexOf('function maxLookbackBars'),html.indexOf('function warmupNeeded'));assert.ok(ml.includes('MiniEMA.config')&&ml.includes('MiniSMA.config')&&ml.includes('ChartTools.lookback'));
assert.ok(html.includes("id:'xsma'"));
assert.ok(!html.includes('data-mini-sma'));
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
assert.ok(sw.includes("'./mini-sma.js'")&&sw.includes("'./mini-sma.css'"));assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=384);assert.ok(!sw.includes('portfolio-shell-v383'));
const smaSrc=fs.readFileSync(new URL('../mini-sma.js',import.meta.url),'utf8');assert.ok(!smaSrc.includes('data-mini-sma'));assert.ok(!smaSrc.includes('spark'));
const emaCss=fs.readFileSync(new URL('../mini-ema.css',import.meta.url),'utf8');assert.ok(emaCss.includes('calc(100% - 138px)')&&emaCss.includes('.mini-ma-chips'));
console.log('PASS index.html/sw.js wiring, chips on both rows, shared redraw, xsma untouched, no SMA in sparks, precache v384');
