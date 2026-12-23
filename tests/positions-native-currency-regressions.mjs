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
    datedFx.rebuild(); FXH.on=false; drawPosChart=()=>{}; ui.expanded.add('NVDA'); renderAll();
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
  const toggle=()=>evalApp("document.querySelector('#btnCur').click(); 1");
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
  assert.deepEqual(errors,[]);
  console.log(`PASS same synthetic holdings, real app renderers, ${lang} ${width}px.`);
  console.table(Object.keys(expected).map(sym=>({symbol:sym,priceUSD:usd.rows[sym].price,priceILS:ils.rows[sym].price,dayUSD:usd.rows[sym].day,dayILS:ils.rows[sym].day,valueUSD:usd.rows[sym].value,valueILS:ils.rows[sym].value,amountUSD:usd.rows[sym].dayAmt,amountILS:ils.rows[sym].dayAmt,avgUSD:usd.rows[sym].average,avgILS:ils.rows[sym].average,gainUSD:usd.rows[sym].gain,gainILS:ils.rows[sym].gain})));
  console.log('PASS native Day sort, FX-comparable Price sort, pre/after/night, full cards, position details, and missing FX.');
  console.log('Header remains FX-sensitive:',usd.header.join(' '),'vs',ils.header.join(' '));
} finally{
  ws?.close();const exit=once(chrome,'exit');chrome.kill();await Promise.race([exit,sleep(2000)]);server.close();await rm(profile,{recursive:true,force:true,maxRetries:3});
}
