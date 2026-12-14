// Run with Playwright and a local, SRI-verified SheetJS build. All workbooks are generated in memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const xlsxPath = path.resolve(process.env.SHEETJS_PATH || 'xlsx.full.min.js');
assert.equal(createHash('sha384').update(fs.readFileSync(xlsxPath)).digest('base64'), 'EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT');
const X = require(xlsxPath), root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.svg':'image/svg+xml'};
const server = http.createServer((req,res)=>{
  const file = path.resolve(root, '.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(root+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',args:['--no-sandbox']});
  const base = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({viewport:{width:412,height:915},deviceScaleFactor:2,hasTouch:true,serviceWorkers:'block'});
  await context.addInitScript(lang=>{localStorage.setItem('portfolioTracker.theme','dark');localStorage.setItem('portfolioTracker.language.v1',lang);},process.env.COCKPIT_LANG || 'he');
  await context.addInitScript(()=>{
    if(!localStorage.getItem('portfolioTracker.ports.v1')) localStorage.setItem('portfolioTracker.ports.v1',JSON.stringify({version:1,activeId:'demo-a',alertId:'demo-a',books:[{id:'demo-a',name:'Demo untouched',txs:[]},{id:'demo-b',name:'Demo destination',txs:[]},{id:'demo-m',name:'Demo multiple',txs:[{id:'m-cash',type:'deposit',amount:530,currency:'USD',date:'2026-12-10',ts:1},{id:'m-first',type:'buy',symbol:'DEMOQQ',currency:'USD',qty:2,price:31,fee:1,date:'2026-12-12',ts:2},{id:'m-second',type:'buy',symbol:'DEMOQQ',currency:'USD',qty:2,price:31,fee:1,date:'2026-12-12',ts:3}]},{id:'demo-d',name:'Demo populated',txs:[{id:'demo-existing-cash',type:'deposit',amount:530,currency:'USD',date:'2026-12-10',ts:1},{id:'demo-existing-buy',type:'buy',symbol:'DEMOQQ',currency:'USD',qty:2,price:31,fee:1,date:'2026-12-12',ts:2}]},{id:'demo-c',name:'Demo opening cash',txs:[{id:'demo-funding',type:'deposit',amount:75,currency:'USD',date:'2026-12-11',ts:1}]}]}));
  });
  const unexpectedWrites=[];
  await context.route('**/*', route=>{
    const request = route.request(), url = request.url();
    if(!['GET','HEAD'].includes(request.method())) {unexpectedWrites.push([url,request.method()]);return route.abort();}
    if(url.startsWith(base+'/')) return route.continue();
    if(url==='https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js') return route.fulfill({path:xlsxPath,headers:{'access-control-allow-origin':'*','content-type':'application/javascript'}});
    return route.abort();
  });
  const page = await context.newPage(); page.setDefaultTimeout(4000); page.on('pageerror', e=>console.error('Page error:',e.message));
  await page.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof window.__portfolio?.ports==='object');
  await page.locator('#btnSet').click();
  await page.locator('#btnBank').evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;});
  const heading = ['Date','Transaction type','Symbol','Description','Quantity','Execution price','Fees','Net amount','Currency'];
  const d = new Date('2026-12-12T00:00:00Z');
  const rows=[[d,'Deposit',null,'Synthetic cash',null,null,null,1153,'USD'],[d,'Buy','DEMOZZ','Synthetic purchase',12,37,1,-445,'USD'],[d,'Stock Split','DEMOZZ','Synthetic 3-for-2 split',null,null,null,0,'USD'],[d,'Sell','DEMOZZ','Synthetic sale',-3,29,2,85,'USD']];
  const wb = sheets=>{const w=X.utils.book_new();for(const [name,rows] of sheets) X.utils.book_append_sheet(w,X.utils.aoa_to_sheet(rows),name);return Buffer.from(X.write(w,{bookType:'xlsx',type:'array'}));};
  const load = async (name,buffer)=>{const [chooser] = await Promise.all([page.waitForEvent('filechooser'),page.locator('#btnBank').click()]);await chooser.setFiles({name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer});};
  const close=()=>page.locator('#sheet h3 [data-close]').click();
  const snapshot=()=>page.evaluate(()=>JSON.stringify(window.__portfolio.ports.books));
  const select=async id=>page.evaluate(id=>window.__portfolio.switchPort(id),id);
  const stateFor=id=>page.evaluate(id=>window.__portfolio.ports.books.find(b=>b.id===id).txs,id);
  const book=d=>wb([['Transactions',[heading,...d]]]);
  const go=page.locator('#bankGo');
  const accept=async()=>{const dialog=page.waitForEvent('dialog'),click=go.click();await (await dialog).accept();await click;};
  const open=async(name,file)=>{await load(name,file);await go.waitFor();};
  await select('demo-b');
  const before=await snapshot();
  for(const [name,file,diagnostic] of [
    ['unknown action',book([...rows.slice(0,2),[d,'Unknown action','DEMOZZ','Synthetic',null,null,null,0,'USD']]),/(?:Sheet row |שורת גיליון )4.*DEMOZZ.*(?:Unknown action|פעולה או סימן)/i],
    ['cash mismatch',wb([['Transactions',[heading,...rows]],['Audit',[['Net amount of the exported rows',9999]]]]),/USD.*9999 \/ 793/],
    ['row count mismatch',wb([['Transactions',[heading,...rows]],['Audit',[['Exported (Transactions sheet)',999]]]]),/999 \/ 4/],
    ['oversale',book([[d,'Sell','DEMOZZ',null,-1,20,0,20,'USD']]),/(?:Sheet row |שורת גיליון )2.*DEMOZZ.*1.*0/],
    ['split collision',book([...rows.slice(0,3),rows[2]]),/(?:Sheet row |שורת גיליון )5.*DEMOZZ.*1\.5.*4.*1\.5/]
  ]){
    await open('Cockpit-demo.xlsx',file);assert.ok(!(await go.isEnabled()),name);
    assert.match(await page.locator('[data-cockpit-errors]').innerText(),diagnostic,name);
    assert.equal(await snapshot(),before);await close();
  }
  await select('demo-a');
  const good=book(rows);await open('Cockpit-demo.xlsx',good);
  assert.equal(await page.locator('#bankTarget').inputValue(),'demo-a');
  assert.equal(await page.locator('#bankTarget option').count(),5);
  await page.locator('#bankTarget').selectOption('demo-c');assert.equal(await page.locator('#bankMode [data-m=merge].on').count(),1);
  await page.locator('#bankMode [data-m=replace]').click();assert.equal(await page.locator('#bankMode [data-m=replace].on').count(),1);
  await page.locator('#bankTarget').selectOption('demo-b');assert.equal(await page.locator('#bankTarget').inputValue(),'demo-b');
  assert.equal(await page.evaluate(()=>window.__portfolio.ports.activeId),'demo-a');
  assert.equal(await go.isEnabled(),true);assert.equal(await page.locator('#bankMode').count(),0);assert.equal(await snapshot(),before);
  const storage=()=>page.evaluate(()=>localStorage.getItem('portfolioTracker.ports.v1'));const beforeBlocked=await storage();
  await page.evaluate(()=>{const key='portfolioTracker.ports.v1',set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('Synthetic full storage','QuotaExceededError');return set.call(this,k,v);};window.restoreStorage=()=>Storage.prototype.setItem=set;});
  await go.click();assert.equal(await page.evaluate(()=>window.__portfolio.ports.activeId),'demo-a');assert.equal(await snapshot(),before);assert.equal(await storage(),beforeBlocked);
  await page.evaluate(()=>window.restoreStorage());
  await go.click();await page.waitForFunction(()=>window.__portfolio.ports.books[1].txs.length===4);
  const saved=await stateFor('demo-b');assert.deepEqual(saved.map(t=>[t.type,t.ratio??null]),[['deposit',null],['buy',null],['split',1.5],['sell',null]]);
  assert.deepEqual(await stateFor('demo-a'),[]);assert.equal(await page.evaluate(()=>window.__portfolio.ports.activeId),'demo-b');
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>!!window.__portfolio?.ports);
  assert.deepEqual(await stateFor('demo-b'),saved);
  await page.locator('#btnSet').click();await page.locator('#btnBank').evaluate(el=>{for(let p=el.parentElement;p;p=p.parentElement)if(p.tagName==='DETAILS')p.open=true;});
  await open('Cockpit-demo-renamed.xlsx',good);assert.equal(await page.locator('#bankMode [data-m=merge].on').count(),1);assert.ok(!(await go.isEnabled()));await close();
  const originalD=await stateFor('demo-d');await select('demo-d');
  const entry=originalD.find(t=>t.type==='buy');assert.ok(entry);
  const addFile=book([[entry.date,'Buy',entry.symbol,'Synthetic overlap',entry.qty,entry.price,2,-entry.qty*entry.price-2,'USD'],[entry.date,'Buy','SYNNEW','Synthetic new',1,12,0,-12,'USD']]);
  await open('Cockpit-synthetic-add.xlsx',addFile);
  assert.ok(!(await go.isEnabled()));assert.equal(await page.locator('[data-review-row]').count(),1);
  await page.locator('[data-review-action=overwrite]').click();assert.ok(await go.isEnabled());
  let dialog=page.waitForEvent('dialog'),click=go.click();await (await dialog).dismiss();await click;assert.deepEqual(await stateFor('demo-d'),originalD);
  await accept();const added=await stateFor('demo-d');assert.equal(added.length,originalD.length+1);assert.equal(added.find(t=>t.id===entry.id).fee,2);
  assert.deepEqual(await stateFor('demo-b'),saved);assert.deepEqual(await stateFor('demo-a'),[]);
  const deposit=wb([['Data',[['תאריך','פעולה','תמורה בשקל','מטבע','יתרה'],[d,'הפקדה',137,'ILS',137]]]]);
  const beforeBank=await snapshot();
  await page.locator('#fileBank').setInputFiles({name:'Meitav-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:deposit});await go.waitFor();
  assert.equal(await page.locator('#bankTarget').inputValue(),'demo-d');await page.locator('#bankTarget').selectOption('demo-a');
  assert.equal(await page.locator('#bankMode').count(),0);assert.equal(await page.locator('#bankSecs').isHidden(),true);assert.equal(await snapshot(),beforeBank);
  await go.click();await page.waitForFunction(()=>window.__portfolio.ports.activeId==='demo-a');
  assert.equal((await stateFor('demo-a'))[0].amount,137);assert.deepEqual(await stateFor('demo-d'),added);assert.deepEqual(await stateFor('demo-b'),saved);
  await select('__all__');await page.locator('#fileBank').setInputFiles({name:'Meitav-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:deposit});await go.waitFor();
  assert.notEqual(await page.locator('#bankTarget').inputValue(),'__all__');assert.equal(await page.locator('#bankTarget option[value=__all__]').count(),0);await close();
  assert.deepEqual(unexpectedWrites,[]);
  console.log('PASS active empty build, validation guards, save/reload, Cockpit/Meitav target switching, no writes before confirmation, destination-only commits, overlap and reload');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
