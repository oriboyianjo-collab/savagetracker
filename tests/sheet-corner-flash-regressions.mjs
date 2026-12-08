import fs from 'fs';import http from 'http';import path from 'path';import zlib from 'zlib';import assert from 'assert';import {spawn,execSync} from 'child_process';
const root=path.resolve(new URL('..',import.meta.url).pathname);
const html=fs.readFileSync(path.join(root,'index.html'),'utf8'),sc=fs.readFileSync(path.join(root,'sc-charts.js'),'utf8'),sw=fs.readFileSync(path.join(root,'sw.js'),'utf8');
// ---- static checks
const sheetRules=[...html.matchAll(/([^{}]*#sheet[^{}]*)\{([^{}]*)\}/g)].map(m=>[m[1],m[2]]);
assert.ok(sheetRules.length>0);
for(const [sel,body] of sheetRules) assert.ok(!/clip-path/.test(body),'clip-path on #sheet rule: '+sel.trim().slice(-60));
assert.ok(!/clip-path:inset\(0 round 22px/.test(html),'rounded clip-path still present');
assert.ok(/\.sheet\{[^}]*border-radius:22px 22px 0 0/.test(html),'.sheet radius');
assert.ok(/body\.overlay-stock-card #sheet\{border-radius:0\}/.test(html),'overlay-stock-card #sheet square (CHANGE M paints the corners)');
assert.ok(html.includes('html{background:var(--bg)}'),'html background');
assert.ok(html.includes('#sheet .sc-chart{background:var(--bg-fff)}'),'sc-chart wrapper background');
assert.ok(/if\(cv\.width!==cw\)cv\.width=cw;if\(cv\.height!==chh\)cv\.height=chh;/.test(sc),'draw resize guard');
assert.ok(/ctx\.clearRect\(0,0,W,H\)/.test(sc),'clearRect');
assert.ok(!/cv\.width=W\*d/.test(sc),'unconditional resize still present');
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=393,'sw bump');
console.log('PASS static: no clip-path on #sheet, radius kept, html background, sc-chart background, draw() guarded resize + clearRect, sw >= 393');
// ---- browser checks
let chrome=null;for(const c of ['google-chrome','chromium','chromium-browser']){try{execSync('command -v '+c,{stdio:'ignore'});chrome=c;break;}catch(e){}}
if(!chrome){console.log('SKIP browser checks (no Chrome)');process.exit(0);}
const srv=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p==='/__engine')return r.end('<!doctype html><body style="margin:0;background:#182235"><div id="c" style="width:400px;height:300px"></div><script src="/sc-charts.js"></script>');
  if(p==='/')p='/index.html';const f=path.join(root,p);if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.statusCode=404;return r.end('');}
  r.setHeader('content-type',f.endsWith('.js')?'text/javascript':f.endsWith('.html')?'text/html':f.endsWith('.json')?'application/json':'application/octet-stream');r.end(fs.readFileSync(f));});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));const port=srv.address().port;
const dbg=9700+Math.floor(Math.random()*200);
const ud='/tmp/scf-'+Date.now();
const ch=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--remote-debugging-port='+dbg,'--user-data-dir='+ud,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let wsUrl=null;for(let i=0;i<40&&!wsUrl;i++){try{const j=await (await fetch(`http://127.0.0.1:${dbg}/json`)).json();wsUrl=(j.find(t=>t.type==='page')||{}).webSocketDebuggerUrl;}catch(e){}if(!wsUrl)await sleep(250);}
assert.ok(wsUrl,'chrome did not start');
const ws=new WebSocket(wsUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);}};
const cdp=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,d=>d.error?rej(new Error(JSON.stringify(d.error))):res(d.result));ws.send(JSON.stringify({id:i,method,params}));});
const ev=async x=>(await cdp('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true})).result.value;
const fail=[];
try{
 await cdp('Page.enable');await cdp('Runtime.enable');
 await cdp('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2.625,mobile:true});
 // A) engine: live ticks must not reset the canvas backing store
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.__resets=0;(()=>{const P=HTMLCanvasElement.prototype;for(const k of ['width','height']){const d=Object.getOwnPropertyDescriptor(P,k);Object.defineProperty(P,k,{get(){return d.get.call(this)},set(v){const b=d.get.call(this);d.set.call(this,v);if(window.__arm&&d.get.call(this)!==b)window.__resets++;else if(window.__arm&&v!==b)window.__resets++;},configurable:true});}})();`});
 await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/__engine`});await sleep(800);
 const res=await ev(`(async()=>{const ch=SavageCharts.createChart(document.getElementById('c'),{layout:{background:{color:'#182235'},textColor:'#aab4c3'}});const s=ch.addCandlestickSeries({});
  const bars=Array.from({length:30},(_,i)=>({time:1700000000+i*86400,open:100+i,high:103+i,low:98+i,close:101+i}));s.setData(bars);ch.resize(397,301);await new Promise(r=>setTimeout(r,200));
  window.__arm=true;window.__resets=0;
  for(let k=0;k<3;k++){const b=bars[bars.length-1];s.update({...b,close:b.close+k+1,high:Math.max(b.high,b.close+k+1)});await new Promise(r=>setTimeout(r,120));}
  const cv=document.querySelector('canvas');return {resets:window.__resets,w:cv.width,h:cv.height,dpr:devicePixelRatio};})()`);
 console.log('engine',JSON.stringify(res));
 if(res.resets!==0)fail.push('canvas backing store reset '+res.resets+' times during 3 live updates');else console.log('PASS 3 live updates cause 0 canvas backing-store resets (dpr '+res.dpr+', canvas '+res.w+'x'+res.h+')');
 // B) real app: sheet corners stay rounded
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.fetch=()=>Promise.reject(new Error('stub'));localStorage.setItem('portfolioTracker.theme','dark');localStorage.setItem('portfolioTracker.language.v1','en');localStorage.setItem('portfolioTracker.v2',JSON.stringify({version:2,txs:[{id:'t0',type:'deposit',date:'2026-05-01',amount:5000,currency:'USD'},{id:'t1',type:'buy',symbol:'AAPL',date:'2026-05-28',qty:10,price:280,currency:'USD'}],assets:{AAPL:{name:'Apple',type:'stock',currency:'USD'}},quotes:{AAPL:{price:300,prev:299,ts:Date.now(),date:'2026-12-07'}},manual:{},fx:{rate:3.4,date:'2026-12-01'},settings:{refreshSec:0}}));`});
 await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/`});await sleep(3000);
 const o=await ev(`(()=>{const b=document.querySelector('.pcard[data-sym=AAPL] [data-cact=open]');if(!b)return 'nobtn';b.click();return 'ok'})()`);
 assert.equal(o,'ok','could not open the stock sheet');await sleep(2500);
 const r=await ev(`(()=>{const s=document.getElementById('sheet');const q=s.getBoundingClientRect();return {l:q.left,t:q.top,w:q.width,h:q.height,cp:getComputedStyle(s).clipPath,br:getComputedStyle(s).borderRadius,open:s.className}})()`);
 console.log('sheet',JSON.stringify(r));
 assert.ok(r.cp==='none'||r.cp==='','computed clip-path on #sheet: '+r.cp);
 assert.ok(/^0px$|^0px 0px 0px 0px$/.test(r.br),'computed border-radius (CHANGE M: square, corners painted by caps) '+r.br);
 const shot=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync('/tmp/scf-sheet.png',Buffer.from(shot.data,'base64'));
 const png=fs.readFileSync('/tmp/scf-sheet.png');let off=8,W,H,CT=6,idat=[];while(off<png.length){const len=png.readUInt32BE(off),type=png.toString('latin1',off+4,off+8);const d=png.subarray(off+8,off+8+len);if(type==='IHDR'){W=d.readUInt32BE(0);H=d.readUInt32BE(4);CT=d[9];}if(type==='IDAT')idat.push(d);off+=12+len;}
 const raw=zlib.inflateSync(Buffer.concat(idat));const bpp=CT===2?3:4,st=W*bpp;const px=Buffer.alloc(H*st);for(let y=0;y<H;y++){const f=raw[y*(st+1)];for(let x=0;x<st;x++){const v=raw[y*(st+1)+1+x],a=x>=bpp?px[y*st+x-bpp]:0,b=y>0?px[(y-1)*st+x]:0,c=x>=bpp&&y>0?px[(y-1)*st+x-bpp]:0;let p=f===0?v:f===1?v+a:f===2?v+b:f===3?v+((a+b)>>1):v+(()=>{const pp=a+b-c,pa=Math.abs(pp-a),pb=Math.abs(pp-b),pc=Math.abs(pp-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;})();px[y*st+x]=p&255;}}
 const k=2.625,get=(cx,cy)=>{const x=Math.round(cx*k),y=Math.round(cy*k),i=y*st+x*bpp;return [px[i],px[i+1],px[i+2]];};
 const out=get(r.l+1,r.t+1),inn=get(r.l+40,r.t+40);const diff=Math.abs(out[0]-inn[0])+Math.abs(out[1]-inn[1])+Math.abs(out[2]-inn[2]);
 console.log('corner outside',out,'inside',inn,'diff',diff);
 if(diff<12)fail.push('sheet top corner pixel equals the sheet colour (corner not rounded): '+out+' vs '+inn);else console.log('PASS sheet top corners are rounded (outside pixel differs from inside)');
}catch(e){fail.push(String(e&&e.message||e));}
ch.kill();srv.close();
if(fail.length){console.log('FAIL\n'+fail.join('\n'));process.exit(1);}
console.log('PASS browser checks');process.exit(0);
