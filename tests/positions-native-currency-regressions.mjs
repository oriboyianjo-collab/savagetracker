import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';

// Runs entirely on localhost against the real app, without market requests or personal data.
const root = fileURLToPath(new URL('../', import.meta.url));
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const html=await readFile(join(root,'index.html'),'utf8');
const anchor='window.__portfolio = {';
assert.ok(html.includes(anchor));
const testHtml=html.replace(anchor,'window.runPositionsFixture = source => eval(source); '+anchor);
const server = createServer(async (req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname;
  if(!/^\/[\w.-]+$/.test(name)){res.writeHead(404).end();return;}
  try{const body=name==='/index.html'?testHtml:await readFile(join(root,name));res.writeHead(200,{'Content-Type':mime[name.slice(name.lastIndexOf('.'))]||'text/plain'}).end(body);}
  catch{res.writeHead(404).end();}
}).listen(0,'127.0.0.1');
await once(server,'listening');
const profile=await mkdtemp(join(tmpdir(),'positions-native-'));
const chrome=spawn(process.env.CHROME||'google-chrome',[
  '--headless=new','--no-sandbox','--disable-gpu','--disable-background-networking','--no-first-run',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server',
  '--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'
],{stdio:'ignore'});
let ws;
async function waitFor(fn){for(let i=0;i<120;i++){const v=await fn();if(v)return v;await sleep(100);}throw new Error('Wait timed out');}
try{
  const debugPort=await waitFor(()=>readFile(join(profile,'DevToolsActivePort'),'utf8').then(x=>+x.split('\n')[0]).catch(()=>null));
  const [tab]=await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  ws=new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
  const pending=new Map(), errors=[];let id=0;
  ws.onmessage=({data})=>{const m=JSON.parse(data);if(m.id){pending.get(m.id)(m);pending.delete(m.id);} else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);};
  async function send(method,params={}){const n=++id;const r=await new Promise(resolve=>{pending.set(n,resolve);ws.send(JSON.stringify({id:n,method,params}));});if(r.error)throw Error(JSON.stringify(r.error));return r.result;}
  async function evalApp(expression){const r=await send('Runtime.evaluate',{expression:`window.runPositionsFixture ? window.runPositionsFixture(${JSON.stringify(expression)}) : eval(${JSON.stringify(expression)})`,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
  await send('Network.setBlockedURLs',{urls:['https://*','wss://*','ws://*']});
  await send('Network.setBypassServiceWorker',{bypass:true});
  const width=+(process.env.POS_TEST_WIDTH||412), lang=process.env.POS_TEST_LANG||'en';
  await send('Emulation.setDeviceMetricsOverride',{width,height:915,mobile:true,deviceScaleFactor:1});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    window.fixtureTime=Date.parse('2026-12-22T15:00:00Z');
    window.Date=class extends Date{constructor(...a){super(...(a.length?a:[fixtureTime]));}static now(){return fixtureTime;}};
    window.WebSocket=class{close(){}};
    localStorage.setItem('portfolioTracker.theme','dark');
    localStorage.setItem('portfolioTracker.language.v1',${JSON.stringify(lang)});
    localStorage.setItem('portfolioTracker.dispCur','USD');
    localStorage.setItem('portfolioTracker.posTable.v1',JSON.stringify({version:2,cols:['dayPct','price','value','dayAmt','gainAmt','avg'],sort:{key:'dayPct',dir:'desc'}}));
  `});
  await send('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/index.html`});
  await waitFor(()=>evalApp("document.readyState==='complete' && typeof window.runPositionsFixture==='function'"));
  await evalApp(`(()=>{
    const d='2026-12-18', fixtures=[['NVDA','USD','USD',110,100,2,90],['TEVA.TA','ILS','ILS',280,250,5,240],['SAP-DE','EUR','USD',130,125,3,120],['TSLA','USD','USD',55,50,-1,60]];
    state.txs=fixtures.map(([symbol,qc,c,p,prev,qty,price],i)=>({id:'fixture-'+i,type:qty<0?'sell':'buy',symbol,currency:c,qty:Math.abs(qty),price,fee:0,date:d}));
    state.assets=Object.fromEntries(fixtures.map(([sym,qc,cur])=>[sym,{currency:cur,type:'stock',name:sym+' fixture'}]));
    state.quotes=Object.fromEntries(fixtures.map(([sym,cur,c,price,prev])=>[sym,{cur,price,prev,date:'2026-12-22',ts:Date.now()}]));
    for(const [sym] of fixtures)hist[sym]={nativeVersion:1,bars:[['2026-12-21',100]]};
    state.fx={rate:3.6,prev:3.2,updated:Date.now()}; fxx={EUR:1.2};
    datedFx.cache={ILS:{from:d,to:'2026-12-22',rows:[{date:d,rate:3.2},{date:'2026-12-21',rate:3.2},{date:'2026-12-22',rate:3.6}]},EUR:{from:d,to:'2026-12-22',rows:[{date:d,rate:1/1.1},{date:'2026-12-21',rate:1/1.1},{date:'2026-12-22',rate:1/1.2}]}};
    datedFx.rebuild(); displayFx.cache={INR:{from:d,to:'2026-12-22',rows:[{date:'2026-12-22',rate:85}]},PLN:{from:d,to:'2026-12-22',rows:[{date:'2026-12-22',rate:4}]}};
    displayFx.rebuild(); FXH.on=false; drawPosChart=()=>{}; ui.expanded.add('NVDA'); renderAll();
  })()`);
  const read=()=>evalApp(`(()=>{
    const t=(el,sel)=>el.querySelector(sel)?.textContent.trim();
    const rows=[...document.querySelectorAll('#posTableScroll tr[data-pt-sym]')].map(el=>[el.dataset.ptSym,Object.fromEntries([
      ['day','[data-pt-col=dayPct] [data-f=hd]'],['dayPrice','[data-pt-col=dayPct] [data-f=hp]'],['price','[data-pt-col=price]'],['value','[data-pt-col=value]'],['dayAmt','[data-pt-col=dayAmt]'],['gain','[data-pt-col=gainAmt]'],['average','[data-pt-col=avg]']
    ].map(([k,s])=>[k,t(el,s)]))]);
    const card=document.querySelector('[data-pt-detail=NVDA]');
    const details=Object.fromEntries(computeAll().positions.map(p=>{const x=document.createElement('div');x.innerHTML=posKvHtml(p);return [p.sym,Object.fromEntries(['price','day','mv','unreal','avg'].map(k=>[k,t(x,'[data-k='+k+']')]))];}));
    return {base:dispCur(),lang:I18n.language,header:[t(document,'#hDay'),t(document,'#hDayPct')],rows:Object.fromEntries(rows),order:rows.map(([sym])=>sym),card:t(card,'[data-f=price]'),details};
  })()`);
  const select=code=>evalApp(`(()=>{const b=$('btnCur');if($('curChoices').hidden)b.click();$('curChoices').querySelector('[data-currency="${code}"]').click();return dispCur();})()`);
  const toggle=async()=>select(await evalApp("dispCur()==='USD'?'ILS':'USD'"));
  const shot=async name=>{if(process.env.POS_TEST_SHOT_DIR){const {data}=await send('Page.captureScreenshot',{format:'png'});await writeFile(join(process.env.POS_TEST_SHOT_DIR,`${name}-${lang}-${width}.png`),Buffer.from(data,'base64'));}};
  const usd=await read();await shot('positions-usd');await toggle();const ils=await read();await shot('positions-ils');
  assert.equal(usd.base,'USD');assert.equal(ils.base,'ILS');assert.equal(usd.lang,lang);
  const expected={NVDA:['$110.00','+10.00%','$220.00','₪792.00','+$20.00','+₪152.00','+$40.00','+₪216.00','$90.00','₪288.00'],
    'TEVA.TA':['₪280.00','+12.00%','$388.89','₪1,400.00','-$1.74','+₪150.00','+$13.89','+₪200.00','$75.00','₪240.00'],
    'SAP-DE':['€130.00','+4.00%','$468.00','₪1,684.80','+$55.50','+₪364.80','+$108.00','+₪532.80','$120.00','₪384.00'],
    TSLA:['$55.00','-10.00%','-$55.00','-₪198.00','-$5.00','-₪38.00','+$5.00','-₪6.00','$60.00','₪192.00']};
  for(const [sym,[price,day,uv,iv,ud,id,ug,ig,ua,ia]] of Object.entries(expected)){
    for(const [s,value,dayAmt,gain,average] of [[usd,uv,ud,ug,ua],[ils,iv,id,ig,ia]]){
      assert.deepEqual(s.rows[sym],{price,day,dayPrice:price,value,dayAmt,gain,average},sym+' '+s.base);
      const detail=s.details[sym];
      assert.deepEqual([detail.price,detail.day,detail.mv,detail.unreal.split(' · ').at(-1),detail.avg],[price,dayAmt+' ('+day+')',value,gain,average]);
    }
  }
  assert.deepEqual(usd.order,['TEVA.TA','NVDA','SAP-DE','TSLA']);assert.deepEqual(ils.order,usd.order);
  assert.equal(usd.card,'$110.00');assert.equal(ils.card,usd.card);
  assert.deepEqual(usd.header,['+$69','+7.21%']);assert.deepEqual(ils.header,['+₪629','+20.62%']);
  const ledger=await evalApp('JSON.stringify(state.txs)');
  const options=await evalApp(`(()=>{$('btnCur').click();const b=$('btnCur').getBoundingClientRect(),m=$('curChoices').getBoundingClientRect(),bug=$('bugReportOpen').getBoundingClientRect(),pill=document.querySelector('.hctl').getBoundingClientRect();return {codes:[...$('curChoices').querySelectorAll('button')].map(e=>e.dataset.currency),selected:$('curChoices').querySelector('[aria-pressed=true]').dataset.currency,anchored:m.top>=b.bottom&&Math.abs(m.left-b.left)<1&&m.width<65,outside:bug.left>pill.right};})()`);
  assert.deepEqual(options,{codes:['USD','ILS','EUR','INR','PLN'],selected:'ILS',anchored:true,outside:true});
  await evalApp("document.querySelector('.brand').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));1");
  assert.equal(await evalApp("$('curChoices').hidden&&dispCur()==='ILS'"),true);
  const formats={EUR:['€',1/1.2/3.6],INR:['₹',85/3.6],PLN:['zł',4/3.6]};
  const amount=(str,sym,r)=>{const n=+str.replace(/[^0-9.]/g,'')*r;return (str.startsWith('-')?'-':str.startsWith('+')?'+':'')+sym+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});};
  for(const [code,[sym,rate]] of Object.entries(formats)){
    assert.equal(await select(code),code);
    assert.equal(await evalApp("$('curChoices').hidden&&$('btnCur').textContent===DISPLAY_SYMBOLS[dispCur()]&&localStorage.getItem(CUR_KEY)===dispCur()"),true);
    const data=await read();assert.equal(data.header[1],ils.header[1]);assert.deepEqual(data.order,ils.order);
    for(const [ticker,[price,day,,v,,a,,g,,mean]] of Object.entries(expected)){
      const row=data.rows[ticker];assert.deepEqual(row,{price,day,dayPrice:price,value:amount(v,sym,rate),dayAmt:amount(a,sym,rate),gain:amount(g,sym,rate),average:amount(mean,sym,rate)},ticker+' '+code);
      assert.equal(data.details[ticker].price,price);assert.equal(data.details[ticker].day,row.dayAmt+' ('+day+')');
    }
    console.log('PASS '+code+' display amounts and unchanged native prices/Day %.');
  }
  await evalApp("delete displayFx.cache.PLN;displayFx.rebuild();renderAll();1");
  const missingDisplay=await read();assert.equal(missingDisplay.rows.NVDA.value,'');assert.equal(missingDisplay.rows.NVDA.price,'$110.00');assert.equal(missingDisplay.rows.NVDA.day,'+10.00%');
  assert.equal(await evalApp('JSON.stringify(state.txs)'),ledger);
  assert.equal(await select('ILS'),'ILS');
  // Open the real sheet then switch in place, exercising updatePosSheet as well as its renderer.
  await evalApp("openPosition('NVDA'); 1");
  const liveDetails=()=>evalApp("['price','day','mv','avg'].map(k=>document.querySelector('#posKv [data-k='+k+']').textContent.trim())");
  assert.deepEqual(await liveDetails(),['$110.00','+₪152.00 (+10.00%)','₪792.00','₪288.00']);
  await toggle();assert.deepEqual(await liveDetails(),['$110.00','+$20.00 (+10.00%)','$220.00','$90.00']);
  await toggle();await evalApp("closeSheet(); 1");
  await evalApp("document.querySelector('[data-pt-sort=price]').click(); 1");
  assert.deepEqual((await read()).order,['SAP-DE','NVDA','TEVA.TA','TSLA']);
  for(const [kind,iso,px] of [['pre','12:00',111],['after','22:00',112],['night','02:00',113]]){
    const d=kind==='night'?'23':'22';
    await evalApp(`fixtureTime=Date.parse('2026-12-${d}T${iso}:00Z'); state.quotes.NVDA.pre={kind:'${kind}',ts:Date.now(),price:${px},chg:${px}-110,pct:(${px}/110-1)*100}; renderAll();1`);
    const before=await read();await toggle();const after=await read();
    for(const s of [before,after]){
      assert.equal(s.rows.NVDA.price,'$'+px+'.00');assert.equal(s.rows.NVDA.dayPrice,s.rows.NVDA.price);
      assert.equal(s.rows.NVDA.day,'+10.00%');assert.equal(s.details.NVDA.price,s.rows.NVDA.price);assert.equal(s.card,s.rows.NVDA.price);
      assert.equal(s.rows.NVDA.value,s.base==='USD'?'$'+2*px+'.00':'₪'+(2*px*3.6).toFixed(2));
    }
    assert.deepEqual(before.header,before.base==='USD'?usd.header:ils.header);assert.deepEqual(after.header,after.base==='USD'?usd.header:ils.header);
  }
  // Missing FX cannot hide an otherwise valid quote or its native daily move.
  await evalApp("fxx={};delete datedFx.cache.EUR;datedFx.rebuild(); renderAll();1");
  const noFx=await read();assert.equal(noFx.rows['SAP-DE'].price,'€130.00');assert.equal(noFx.rows['SAP-DE'].day,'+4.00%');assert.equal(noFx.details['SAP-DE'].day,'+4.00%');assert.equal(noFx.rows['SAP-DE'].value,'');
  await evalApp("document.querySelector('button[data-view=full]').click(); 1");
  const full=()=>evalApp(`(()=>{const el=document.querySelector('.full-inline[data-sym=NVDA]');return ['hp','hd','cdp'].map(k=>el.querySelector('[data-f='+k+']').textContent.trim());})()`);
  assert.deepEqual(await full(),['$113.00','+10.00%','+10.00%']);await toggle();assert.deepEqual(await full(),['$113.00','+10.00%','+10.00%']);
  // Golden accounting history for the real Performance renderer, including a prior-year close,
  // deposits at known ILS/USD values, and today's live close. No market history is fetched.
  await evalApp(`(()=>{
    fixtureTime=Date.parse('2026-12-22T15:00:00Z'); delete state.quotes.NVDA.pre;
    fxx={EUR:1.2};
    const d='2026-12-18', end=today();
    datedFx.cache.EUR={from:d,to:end,rows:[{date:d,rate:1/1.1},{date:'2026-12-21',rate:1/1.1},{date:end,rate:1/1.2}]};datedFx.rebuild();
    displayFx.cache.PLN={from:d,to:end,rows:[{date:end,rate:4}]};displayFx.rebuild();
    const history=[
      {date:'2025-12-31',c:720,u:200,fx:3.6,netDep:540,netDepU:150},
      {date:'2026-01-01',c:740,u:205,fx:3.6,netDep:540,netDepU:150},
      {date:'2026-12-18',c:1380,u:395,fx:3.2,netDep:900,netDepU:250},
      {date:'2026-12-21',c:1500,u:420,fx:3.2,netDep:900,netDepU:250},
      {date:end,c:1550,u:430,fx:3.6,netDep:900,netDepU:250}
    ];
    window.perfFixture=history;
    buildPerformance=async()=>{
      const all=perfFixture;
      returnPerf={all,pts:all,ytd:ytdBase(all),noHist:[],noFx:false,usesFx:true,sources:[]};
      returnPerfSignature=returnInputSignature();return returnPerf;
    };
    state.settings.bmV66=true;state.settings.benchmarks=[];state.settings.bmOff=[];
    ui.tab='perf';ui.perfRange='YTD';returnMethod='TWR';
    document.querySelectorAll('.tab').forEach(el=>el.classList.toggle('on',el.id==='tab-perf'));
  })()`);
  const readPerf=()=>evalApp(`(()=>{
    const t=id=>$(id).textContent.trim(), content=()=>[...document.querySelectorAll('#perfYtd .ib-src div:last-child span.num')].map(e=>e.textContent.trim());
    return {bubble:content(),gain:t('ytdAmt'),pct:t('ytdPct'),range:t('perfPortAmt'),change:t('perfChg'),
      deposits:document.querySelector('#perfCmp > div:nth-child(2) .d .num').textContent.trim(),
      allocation:document.querySelector('#alloc svg text').textContent.trim(),
      pl:document.querySelector('#plKv > div:first-child b').textContent.trim(),
      series:perfLive.series.data(),axis:perfLive.series.priceFormatter().format(12.345),
      ledger:JSON.stringify(state.txs)};
  })()`);
  const perfSelect=async code=>{await select(code);await evalApp('renderPerf()');return readPerf();};
  const plain=(n,symbol,signed=false,digits=0)=>(n<0?'-':n>0&&signed?'+':'')+symbol+Math.abs(n).toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const baseIls=await perfSelect('ILS'); const baseUsd=await perfSelect('USD');
  assert.deepEqual(baseIls.bubble,['₪720','+₪360']);assert.deepEqual(baseUsd.bubble,['$200','+$100']);
  assert.deepEqual([baseIls.deposits,baseUsd.deposits],['+₪360','+$100']);
  let stats=await evalApp(`(()=>{const S=computeAll(),E=currencyEconomic('ILS'),r=ytdCalc(perfYtd,E.equity,false);return {gain:r.gain,change:E.equity-720,profit:E.profit,allocation:S.positions.filter(p=>p.qty>0&&p.mvILS>0).reduce((a,p)=>a+p.mvILS,0)+Math.max(0,S.L.cash.ILS||0)+Math.max(0,S.L.cash.USD||0)*3.6};})()`);
  for(const [code,[sym,rate]] of Object.entries(formats)){
    const got=await perfSelect(code);
    assert.deepEqual(got.bubble,[plain(720*rate,sym),plain(360*rate,sym,true)],code+' YTD info');
    assert.deepEqual([got.gain,got.range,got.change,got.deposits,got.pl,got.allocation],
      [plain(stats.gain*rate,sym,true),plain(stats.gain*rate,sym,true),plain(stats.change*rate,sym,true),plain(360*rate,sym,true),plain(stats.profit*rate,sym,true),plain(stats.allocation*rate,sym)]);
    assert.deepEqual([got.pct,got.axis,got.series,got.ledger],[baseIls.pct,'12.3%',baseIls.series,ledger]);
    console.log('PASS '+code+' YTD bubble, YTD/range gains, deposits, value change, P/L and allocation: '+got.bubble.join(' / '));
    if(code==='EUR'){
      const bubble=await evalApp(`(()=>{$('perfYtd').querySelector('button.ib').click();return [...document.querySelectorAll('.ib-bg .ib-b div:last-child span.num')].map(e=>e.textContent.trim());})()`);
      assert.deepEqual(bubble,got.bubble);
      await sleep(160);await shot('performance-ytd-eur');await evalApp('closeIb();1');
    }
  }
  await evalApp("state.quotes.NVDA.price+=10;updatePerfLive(computeAll());1");
  const live=await readPerf();assert.notEqual(live.gain,plain(stats.gain*formats.PLN[1],'zł',true));
  assert.deepEqual(live.bubble,['zł800','+zł400']);assert.equal(live.series.at(-1).value.toFixed(2),(+live.pct.replace('%','')).toFixed(2));
  await evalApp("delete displayFx.cache.PLN;displayFx.rebuild();renderPerf()");
  const unavailable=await readPerf();assert.deepEqual(unavailable.bubble,['—','—']);
  assert.deepEqual([unavailable.gain,unavailable.range,unavailable.change,unavailable.deposits,unavailable.pl,unavailable.allocation],Array(6).fill('—'));
  assert.deepEqual([unavailable.pct,unavailable.series],[live.pct,live.series]);
  await evalApp("state.settings.hideAmounts=true;renderPerf()");
  const masked=await perfSelect('EUR');assert.deepEqual(masked.bubble,['€••••','€••••']);assert.equal(masked.axis,'12.3%');
  assert.equal(masked.ledger,ledger);
  await evalApp("state.settings.hideAmounts=false;perfFixture[0].netDep=null;renderPerf()");
  const missingHistory=await readPerf();assert.equal(missingHistory.deposits,'—');assert.deepEqual(missingHistory.bubble,['€167','—']);
  await evalApp('perfFixture=perfFixture.slice(1);renderPerf()');
  const firstYear=await readPerf();assert.deepEqual(firstYear.bubble,['01.01.2026','+€208']);
  console.log('PASS Performance: real bubble, unchanged USD/ILS YTD amounts, percentage-only chart, live update, missing FX, and privacy masking.');
  assert.deepEqual(errors,[]);
  console.log(`PASS same synthetic holdings, real app renderers, ${lang} ${width}px.`);
  console.table(Object.keys(expected).map(sym=>({symbol:sym,priceUSD:usd.rows[sym].price,priceILS:ils.rows[sym].price,dayUSD:usd.rows[sym].day,dayILS:ils.rows[sym].day,valueUSD:usd.rows[sym].value,valueILS:ils.rows[sym].value,amountUSD:usd.rows[sym].dayAmt,amountILS:ils.rows[sym].dayAmt,avgUSD:usd.rows[sym].average,avgILS:ils.rows[sym].average,gainUSD:usd.rows[sym].gain,gainILS:ils.rows[sym].gain})));
  console.log('PASS native Day sort, FX-comparable Price sort, pre/after/night, full cards, position details, and missing FX.');
  console.log('Header remains FX-sensitive:',usd.header.join(' '),'vs',ils.header.join(' '));
} finally{
  ws?.close();const exit=once(chrome,'exit');chrome.kill();await Promise.race([exit,sleep(2000)]);server.close();await rm(profile,{recursive:true,force:true,maxRetries:3});
}
