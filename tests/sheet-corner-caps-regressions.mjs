import fs from 'fs';import http from 'http';import path from 'path';import zlib from 'zlib';import assert from 'assert';import {spawn,execSync} from 'child_process';
const root=path.resolve(new URL('..',import.meta.url).pathname);
const html=fs.readFileSync(path.join(root,'index.html'),'utf8'),sc=fs.readFileSync(path.join(root,'sc-charts.js'),'utf8'),sw=fs.readFileSync(path.join(root,'sw.js'),'utf8');
// CHANGE M: stock-card sheet corners. Android Chrome showed the bare white window background in the two areas outside the
// sheet's rounded top corners. The sheet is now square and the rounded look is painted ON it by two sticky corner caps.
const fail=[];
const css=html.slice(html.indexOf('/* CHANGE M:'),html.indexOf('/* CHANGE M:')+2000);
assert.ok(html.includes('/* CHANGE M:'),'CHANGE M block missing');
assert.ok(/body\.overlay-stock-card #sheet\{border-radius:0\}/.test(html),'stock sheet must be square');
assert.ok(/html\.dark body\.overlay-stock-card\{--sheet-under:#0b1221\}/.test(css),'dark corner colour');
assert.ok(/body\.overlay-stock-card\{--sheet-under:#818591\}/.test(css),'light corner colour');
assert.ok(/body\.overlay-stock-card #sheet::before\{content:'';display:block;position:sticky;top:-8px;z-index:3;height:22px;margin:-8px -16px -14px;pointer-events:none;/.test(css),'corner caps rule');
assert.equal((css.match(/radial-gradient\([^)]*var\(--sheet-under\) 22\.25px\)/g)||[]).length,2,'two corner gradients');
assert.ok(!/clip-path/.test(css),'no clip-path in CHANGE M');
const swv=Number(sw.match(/portfolio-shell-v(\d+)/)[1]);assert.ok(swv>=395,'sw bump >= v395, got v'+swv);
console.log('PASS static: square stock sheet, sticky corner caps, theme corner colours, sw v'+swv);

// ---- browser checks
let chrome=null;for(const c of ['google-chrome','chromium','chromium-browser']){try{execSync('command -v '+c,{stdio:'ignore'});chrome=c;break;}catch(e){}}
if(!chrome){console.log('SKIP browser checks (no Chrome)');process.exit(0);}
const srv=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p==='/__engine')return r.end('<!doctype html><body style="margin:0;background:#182235"><div id="c" style="width:400px;height:300px"></div><script src="/sc-charts.js"></script>');
  if(p==='/')p='/index.html';const f=path.join(root,p);if(!f.startsWith(root)||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.statusCode=404;return r.end('');}
  r.setHeader('content-type',f.endsWith('.js')?'text/javascript':f.endsWith('.html')?'text/html':f.endsWith('.json')?'application/json':'application/octet-stream');r.end(fs.readFileSync(f));});
await new Promise(r=>srv.listen(0,'127.0.0.1',r));const port=srv.address().port;
const dbg=9700+Math.floor(Math.random()*200);
const ud='/tmp/scf-'+Date.now();
const ch=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--hide-scrollbars','--remote-debugging-port='+dbg,'--user-data-dir='+ud,'about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let wsUrl=null;for(let i=0;i<40&&!wsUrl;i++){try{const j=await (await fetch(`http://127.0.0.1:${dbg}/json`)).json();wsUrl=(j.find(t=>t.type==='page')||{}).webSocketDebuggerUrl;}catch(e){}if(!wsUrl)await sleep(250);}
assert.ok(wsUrl,'chrome did not start');
const ws=new WebSocket(wsUrl);await new Promise(r=>ws.onopen=r);let id=0;const pend=new Map();ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id);}};
const cdp=(method,params={})=>new Promise((res,rej)=>{const i=++id;pend.set(i,d=>d.error?rej(new Error(JSON.stringify(d.error))):res(d.result));ws.send(JSON.stringify({id:i,method,params}));});
const ev=async x=>(await cdp('Runtime.evaluate',{expression:x,returnByValue:true,awaitPromise:true})).result.value;
try{
 await cdp('Page.enable');await cdp('Runtime.enable');
 await cdp('Emulation.setDeviceMetricsOverride',{width:412,height:915,deviceScaleFactor:2.625,mobile:true});
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`window.fetch=()=>Promise.reject(new Error('stub'));localStorage.setItem('portfolioTracker.theme','dark');localStorage.setItem('portfolioTracker.language.v1','en');localStorage.setItem('portfolioTracker.v2',JSON.stringify({version:2,txs:[{id:'t0',type:'deposit',date:'2026-05-01',amount:5000,currency:'USD'},{id:'t1',type:'buy',symbol:'AAPL',date:'2026-05-28',qty:10,price:280,currency:'USD'}],assets:{AAPL:{name:'Apple',type:'stock',currency:'USD'}},quotes:{AAPL:{price:300,prev:299,ts:Date.now(),date:'2026-12-07'}},manual:{},fx:{rate:3.4,date:'2026-12-01'},settings:{refreshSec:0}}));`});
 const pxAt=async(pts)=>{const shot=await cdp('Page.captureScreenshot',{format:'png'});const png=Buffer.from(shot.data,'base64');let off=8,W,H,CT=6,idat=[];while(off<png.length){const len=png.readUInt32BE(off),type=png.toString('latin1',off+4,off+8);const d=png.subarray(off+8,off+8+len);if(type==='IHDR'){W=d.readUInt32BE(0);H=d.readUInt32BE(4);CT=d[9];}if(type==='IDAT')idat.push(d);off+=12+len;}
  const raw=zlib.inflateSync(Buffer.concat(idat));const bpp=CT===2?3:4,st=W*bpp;const px=Buffer.alloc(H*st);for(let y=0;y<H;y++){const f=raw[y*(st+1)];for(let x=0;x<st;x++){const v=raw[y*(st+1)+1+x],a=x>=bpp?px[y*st+x-bpp]:0,b=y>0?px[(y-1)*st+x]:0,c=x>=bpp&&y>0?px[(y-1)*st+x-bpp]:0;let p;if(f===0)p=v;else if(f===1)p=v+a;else if(f===2)p=v+b;else if(f===3)p=v+((a+b)>>1);else{const pp=a+b-c,pa=Math.abs(pp-a),pb=Math.abs(pp-b),pc=Math.abs(pp-c);p=v+(pa<=pb&&pa<=pc?a:pb<=pc?b:c);}px[y*st+x]=p&255;}}
  const k=W/412;return pts.map(([x,y])=>{const i=Math.round(y*k)*st+Math.min(W-1,Math.round(x*k))*bpp;return [px[i],px[i+1],px[i+2]];});};
 const near=(c,h,tol=6)=>{const t=[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));return c.every((v,i)=>Math.abs(v-t[i])<=tol);};
 await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/`});await sleep(3000);
 const o=await ev(`(()=>{const b=document.querySelector('.pcard[data-sym=AAPL] [data-cact=open]');if(!b)return 'nobtn';b.click();return 'ok'})()`);
 assert.equal(o,'ok','could not open the stock sheet');await sleep(2500);
 const g=await ev(`(()=>{const s=document.getElementById('sheet'),r=s.getBoundingClientRect(),b=getComputedStyle(s,'::before');return {t:r.top,br:getComputedStyle(s).borderRadius,body:document.body.className,pos:b.position,h:b.height,grab:s.querySelector('.grab').getBoundingClientRect().top-r.top,sheetBg:getComputedStyle(s).backgroundColor}})()`);
 console.log('sheet',JSON.stringify(g));
 if(!/overlay-stock-card/.test(g.body))fail.push('stock-card overlay mode not active');
 if(g.br!=='0px')fail.push('sheet border-radius should be 0px, got '+g.br);
 if(g.pos!=='sticky'||g.h!=='22px')fail.push('corner caps missing: '+g.pos+' '+g.h);
 if(Math.abs(g.grab-12)>0.6)fail.push('grab handle moved: '+g.grab+' (expected 12)');
 const P=[[1,g.t+1],[3,g.t+3],[411,g.t+1],[409,g.t+3],[200,g.t+10]];
 const check=async(label)=>{const c=await pxAt(P);const bad=c.slice(0,4).filter(v=>!near(v,'#0b1221'));if(bad.length)fail.push(label+': outside-corner pixels not #0b1221: '+JSON.stringify(c.slice(0,4)));else if(near(c[4],'#0b1221',4))fail.push(label+': sheet inside looks like the corner colour '+c[4]);else console.log('PASS '+label+': corners #0b1221, inside '+c[4]);};
 await check('settled dark');
 // Android case: nothing behind the sheet is drawn (white window background). Corners must stay dark.
 await ev(`(()=>{const s=document.createElement('style');s.id='__white';s.textContent='#sheetBg,html,body,main.wrap{background:#fff!important}';document.head.appendChild(s);return 1})()`);await sleep(300);
 await check('white behind the sheet (Android)');
 await ev(`document.getElementById('sheet').scrollTop=600;1`);await sleep(400);
 await check('scrolled 600px + white behind');
}catch(e){fail.push(String(e&&e.message||e));}
ch.kill();srv.close();
if(fail.length){console.log('FAIL\n'+fail.join('\n'));process.exit(1);}
console.log('PASS browser checks');process.exit(0);
