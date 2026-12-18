import fs from 'fs';import vm from 'vm';import assert from 'assert';
const rd=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8');
const html=rd('../index.html'),css=rd('../mini-ema.css'),sw=rd('../sw.js');
// --- minimal DOM ---
function mk(tag){const e={tag,children:[],className:'',hidden:false,style:{},attrs:{},_text:'',parent:null,
 classList:{contains:c=>(e.className||'').split(/\s+/).includes(c)},
 appendChild(c){c.parent=e;e.children.push(c);return c},remove(){if(e.parent)e.parent.children=e.parent.children.filter(x=>x!==e)},
 setAttribute(k,v){e.attrs[k]=v},addEventListener(){},
 querySelector(sel){const m=sel.match(/^:scope > \.(.+)$/);const n=m[1];return e.children.find(c=>c.className.split(/\s+/).includes(n))||null},
 before(n){if(n.parent)n.parent.children=n.parent.children.filter(x=>x!==n);const P=e.parent;P.children.splice(P.children.indexOf(e),0,n);n.parent=P},
 get previousElementSibling(){const P=e.parent;if(!P)return null;return P.children[P.children.indexOf(e)-1]||null},
 get nextElementSibling(){const P=e.parent;if(!P)return null;return P.children[P.children.indexOf(e)+1]||null},
 closest(sel){let x=e;const c=sel.replace('.','');while(x){if(x.classList.contains(c))return x;x=x.parent}return null},
 set textContent(v){e._text=v;if(v==='')e.children=[]},get textContent(){return e._text+e.children.map(c=>c.textContent).join('')}};return e}
const storage=new Map();const window={};const document={createElement:mk};
const ctx={window,document,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}};
storage.set('portfolioTracker.miniEMA.v1',JSON.stringify([{enabled:true,period:3},{enabled:true,period:5},{enabled:false,period:null},{enabled:false,period:null}]));
storage.set('portfolioTracker.miniSMA.v1',JSON.stringify([{enabled:true,period:4},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]));
vm.runInNewContext(rd('../mini-ema.js'),ctx);vm.runInNewContext(rd('../mini-sma.js'),ctx);
const closes=[1,2,3,4,5,6,7,8,9,10];
// lastValues: last finite point, colors from module config
const el=window.MiniEMA.lastValues(closes),sl=window.MiniSMA.lastValues(closes);
assert.deepEqual(el.map(x=>[x.period,x.color]),[[3,'#fbbf24'],[5,'#60a5fa']]);assert.deepEqual(sl.map(x=>[x.period,x.color]),[[4,'#22d3ee']]);
assert.equal(sl[0].value,8.5);assert.equal(window.MiniSMA.lastValues([1,2]).length,0);
console.log('PASS lastValues: enabled lines only, last finite value, module colors');
// legend (v2: previous sibling of the plot, never inside it)
const stage=mk('div');stage.className='stage';const chart=mk('div');chart.id='isChart';stage.appendChild(chart);
window.refreshMiniMaLegend(chart,closes);
const box=chart.previousElementSibling;
assert.ok(box&&box.className==='mini-ma-legend'&&!box.hidden&&box.dir==='ltr');
assert.equal(chart.children.length,0);assert.equal(box.nextElementSibling,chart);
assert.equal(box.children.length,2);
const txt=box.children.map(l=>l.textContent);
assert.equal(txt[0],'EMA(3,5)EMA3:9.00EMA5:8.00');
assert.equal(txt[1],'SMA(4)SMA4:8.50');
assert.deepEqual(box.children[0].children.slice(1).map(s=>s.style.color),['#fbbf24','#60a5fa']);
assert.equal(box.children[1].children[1].style.color,'#22d3ee');
window.refreshMiniMaLegend(chart,closes);assert.equal(stage.children.filter(c=>c.className==='mini-ma-legend').length,1);
console.log('PASS legend: previous sibling of #isChart, not a child, one box on rerun, two lines, values, colors, ltr');
// leftover overlay is removed
const old=mk('div');old.className='mini-ma-legend';chart.appendChild(old);window.refreshMiniMaLegend(chart,closes);assert.equal(chart.children.length,0);
console.log('PASS leftover overlay legend inside the plot is removed');
// decimals
window.refreshMiniMaLegend(chart,closes.map(v=>v/100));
assert.ok(/EMA3:0\.09\d\d?/.test(box.children[0].textContent),box.children[0].textContent);
window.refreshMiniMaLegend(chart,closes.map(v=>v/1000));
assert.ok(/EMA3:0\.00\d\d/.test(box.children[0].textContent));
console.log('PASS legend formats 2 decimals >=1, 3-4 decimals below 1');
// none -> hidden
window.refreshMiniMaLegend(chart,[1,2]);assert.equal(box.hidden,true);assert.equal(box.textContent,'');
console.log('PASS legend hidden and emptied when no line has a value');
// hosts
const pos=mk('div');pos.id='posChartEl';const ps=mk('div');ps.appendChild(pos);window.refreshMiniMaLegend(pos,closes);assert.equal(ps.children.length,1);assert.equal(pos.children.length,0);
const pc=mk('div');pc.className='pc-chart';const pcs=mk('div');pcs.appendChild(pc);window.refreshMiniMaLegend(pc,closes);assert.equal(pcs.children.length,2);assert.equal(pc.previousElementSibling.className,'mini-ma-legend');
const work=mk('div');work.className='ct-work';const cont=mk('div');cont.className='ct-content';work.appendChild(cont);const price=mk('div');price.className='ct-price';cont.appendChild(price);
window.refreshMiniMaLegend(price,closes);assert.equal(cont.children[0].className,'mini-ma-legend');assert.equal(cont.children[1],price);
const loose=mk('div');loose.className='ct-price';const ls=mk('div');ls.appendChild(loose);window.refreshMiniMaLegend(loose,closes);assert.equal(ls.children.length,1);
console.log('PASS hosts: #isChart, .pc-chart, .ct-work .ct-price (first child of .ct-content); #posChartEl and stray .ct-price untouched');
// --- index.html wiring ---
assert.ok(html.includes("if(!b&&!(el.id==='isChart'||el.classList.contains('pc-chart'))){b=document.createElement('button')"));
assert.ok(html.includes("b.addEventListener('click',e=>{e.stopPropagation();expandChart(el)})"));
const expand=html.slice(html.indexOf('async function expandChart('),html.indexOf('function mountExpand('));
assert.match(expand,/scopedPrefs\('large',ctx\.it\)/);
assert.match(expand,/await workspaceInstrument\(ctx\.it,range,iv,style,prefs\)/);
assert.match(expand,/open\(model\)/);
assert.ok(html.includes("MiniEMA.mountControls(el); MiniSMA.mountControls(el); ChartTools.mountExpand(el); }"));
assert.ok(html.includes("MiniSMA.mountControls(box.querySelector('[data-rci]')); ChartTools.mountExpand(box.querySelector('[data-rci]'));"));
assert.ok(/window.ChartTools=\{[^}]*install,mountExpand,expandChart,/.test(html));
assert.ok(html.includes('d="M9 3H4v5M15 3h5v5M9 21H4v-5M15 21h5v-5"'));
assert.ok(html.includes('I18n.p("ui-0007","הגדלת הגרף וכלי ניתוח")'));
assert.ok(!/\.ct-expand/.test(css));
assert.ok(html.includes("e.target.closest('.ct-expand')"));  // #posChartEl pill path untouched
console.log('PASS pill skipped only for #isChart/.pc-chart; expandChart extracted; mountExpand wired at both sites; #posChartEl keeps pill');
// idempotent mount (fake rows)
const row=mk('div');row.className='mini-ema-controls';const iv=mk('div');iv.id='isIv';const chips=mk('div');chips.className='mini-ma-chips';
const kids=[iv,chips];row.children=kids;kids.forEach(k=>k.parent=row);
const fnSrc=html.slice(html.indexOf('function mountExpand('),html.indexOf('function install(el,c)'));
Object.assign(row,{querySelector(sel){const n=sel.replace(':scope > .','');return row.children.find(c=>c.className===n)||null}});
Object.defineProperty(iv,'nextElementSibling',{get:()=>row.children[row.children.indexOf(iv)+1]||null});
iv.after=n=>{row.children=row.children.filter(x=>x!==n);row.children.splice(row.children.indexOf(iv)+1,0,n);n.parent=row};
iv.querySelector=()=>null;Object.defineProperty(iv,'parentElement',{get:()=>row});
const ex={I18n:{p:(k,h)=>h},document:{createElement:mk,getElementById:()=>null},expandChart:()=>{}};
vm.runInNewContext(fnSrc+';this.mountExpand=mountExpand',ex);
ex.mountExpand(iv);ex.mountExpand(iv);ex.mountExpand(iv);
assert.equal(row.children.filter(c=>c.className==='mini-expand-open').length,1);
assert.equal(row.children.indexOf(iv),0);assert.equal(row.children[1].className,'mini-expand-open');assert.equal(row.children[2].className,'mini-ma-chips');
console.log('PASS mountExpand idempotent, sits after interval segment and before the EMA/SMA chips');
// css
for(const r of ['.mini-ema-controls .ivseg{margin:0;max-width:calc(100% - 138px);min-width:0}','.mini-ma-chips{display:flex;flex:none;align-items:center;gap:8px;margin-inline-start:auto}','.mini-ma-legend{display:block;position:static;box-sizing:border-box;width:100%;max-width:100%;margin:2px 0 0;padding:0 0 4px;border:0;border-radius:0;background:none;','.ct-work .mini-ma-legend{flex:none;margin:0;padding:4px 10px 6px;font-size:11px;line-height:1.35}','.mini-ma-legend[hidden]{display:none}','.pc-ch-t{flex-wrap:wrap}','.mini-expand-open:focus-visible'])assert.ok(css.includes(r),r);
assert.ok(!css.includes('calc(100% - 92px)'));assert.ok(!/mini-ma-legend\{[^}]*(position:absolute|rgba\()/.test(css));
assert.ok(html.includes('A.data=data;A.values=a;if(window.refreshMiniMaLegend)window.refreshMiniMaLegend(priceEl,a);'));
assert.ok(!/ct-work[^;]*MiniEMA\.attach/.test(html));
console.log('PASS css rules per spec');
assert.ok(/portfolio-shell-v(\d+)/.test(sw)&&Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=388);
console.log('PASS sw.js bumped (>= v386)');
