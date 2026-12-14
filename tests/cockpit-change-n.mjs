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
  if(file.endsWith('/index.html'))return res.end(fs.readFileSync(file,'utf8').replace('window.__portfolio = {','window.testCockpit=()=>IMP.last;window.__portfolio = {'));
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',args:['--no-sandbox']});
  const base = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({viewport:{width:412,height:915},deviceScaleFactor:2,isMobile:true,hasTouch:true,serviceWorkers:'block'});
  await context.addInitScript(lang=>{localStorage.setItem('portfolioTracker.theme','dark');localStorage.setItem('portfolioTracker.language.v1',lang);},process.env.COCKPIT_LANG || 'he');
  const unexpectedWrites=[];
  await context.route('**/*', route=>{
    const request = route.request(), url = request.url();
    if(!['GET','HEAD'].includes(request.method())) unexpectedWrites.push([url,request.method()]);
    if(url.startsWith(base+'/')) return route.continue();
    if(url==='https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js') return route.fulfill({path:xlsxPath,headers:{'access-control-allow-origin':'*','content-type':'application/javascript'}});
    return route.abort();
  });
  const page = await context.newPage();page.setDefaultTimeout(5000);page.on('pageerror',e=>console.log(e.message));page.on('console',m=>{if(m.text().includes('bank import'))console.log(m.text())});
  await page.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof window.__portfolio?.ports==='object');
  const {workbook,fixture,splitWorkbook}=await import('./fixtures/cockpit-change-n.mjs');
  const snapshot=()=>page.evaluate(()=>JSON.stringify(window.__portfolio.ports.books));const before=await snapshot();
  await page.locator('#fileBank').setInputFiles({name:'Cockpit-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:workbook(X)});
  await page.locator('#bankOpenSec input').first().waitFor();
  assert.equal(await page.evaluate(()=>{const e=document.querySelector('#bankOpenSec');return e.previousElementSibling.id==='bankSplitSec'&&e.nextElementSibling.id==='bankUsdSec'&&!!(document.querySelector('#bankCounts').compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING);}),true);
  assert.equal(await page.locator('#bankOpenSec input').count(),3);assert.equal(await page.locator('#cockpitDest,#cockpitRows,#cockpitCheck,[data-cockpit-bulk]').count(),0);
  assert.ok(!(await page.locator('#bankGo').isEnabled()));assert.equal(await snapshot(),before);
  await page.locator('[data-cockpit-open=o0]').fill(String(fixture.openingCash));
  await page.locator('[data-op="o1|qty"]').fill('4');await page.locator('[data-op="o1|cost"]').fill('10');
  await page.waitForFunction(()=>!document.querySelector('#bankGo').disabled);
  assert.match(await page.locator('#bankSecs').innerText(),/123456789/);
  if(process.env.COCKPIT_SHOTS){await page.locator('#sheet').evaluate(el=>el.scrollTop=0);await page.waitForTimeout(200);await page.screenshot({path:`${process.env.COCKPIT_SHOTS}/Cockpit-Change-N-412-${(process.env.COCKPIT_LANG||'he').toUpperCase()}.png`});}
  assert.deepEqual(await page.evaluate(()=>[...window.testCockpit().B.aliases]),[['ALT','REN']]);
  assert.equal(await snapshot(),before);
  await page.evaluate(()=>{const saved=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='portfolioTracker.ports.v1')throw new DOMException('Test quota','QuotaExceededError');return saved.call(this,k,v);};window.restoreStorage=()=>{Storage.prototype.setItem=saved;};});
  await page.locator('#bankGo').click();assert.equal(await snapshot(),before);assert.equal(await page.locator('#sheet.open').count(),1);
  await page.evaluate(()=>window.restoreStorage());
  await page.locator('#bankGo').click();await page.waitForFunction(()=>!document.querySelector('#sheet').classList.contains('open'));
  const data=await page.evaluate(()=>{const t=window.__portfolio.ports.books[0].txs;const out={};const q={};for(const r of t){if(r.symbol)q[r.symbol]={price:1,currency:'USD'};}const E=window.PortfolioCurrency.evaluate(t,q,()=>({value:1}),'USD','2030-01-30');for(const [s,v] of Object.entries(E.positions))if(Math.abs(v.qty)>1e-7)out[s]=v.qty;return {out,cash:E.cash.USD,issues:E.issues,types:t.map(r=>r.type),rowCount:t.filter(r=>r.ikey.startsWith('cockpit-n|ledger|')&&!r.ikey.endsWith('|alias')).length};});
  assert.deepEqual({...data.out},fixture.holdings);assert.ok(Math.abs(data.cash-fixture.cash)<.0000001,JSON.stringify(data));assert.equal(data.rowCount,16);assert.equal(data.issues.length,0);assert.ok(data.types.includes('cockpitLots'));assert.ok(data.types.includes('cockpitNote'));assert.ok(data.types.includes('symchange'));assert.deepEqual(unexpectedWrites,[]);
  // Same bytes re-import in Add mode: every exact row deduplicates, no write is enabled.
  await page.locator('#fileBank').setInputFiles({name:'Cockpit-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:workbook(X)});
  await page.locator('#bankOpenSec input').first().waitFor();await page.locator('[data-cockpit-open=o0]').fill(String(fixture.openingCash));await page.locator('[data-op="o1|qty"]').fill('4');await page.locator('[data-op="o1|cost"]').fill('10');await page.waitForTimeout(400);
  assert.ok(!(await page.locator('#bankGo').isEnabled()));assert.equal(await page.locator('#bankMode [data-m=merge].on').count(),1);assert.match(await page.locator('#bankModeNote').innerText(),/0$/);
  await page.locator('#bankCancel').click();
  await page.locator('#fileBank').setInputFiles({name:'Cockpit-blank-names-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:workbook(X,{blankNames:true})});
  await page.locator('#bankOpenSec input').first().waitFor();await page.locator('#bankMode [data-m=replace]').click();
  await page.locator('[data-cockpit-open=o0]').fill(String(fixture.openingCash));await page.locator('[data-op="o1|qty"]').fill('4');await page.locator('[data-op="o1|cost"]').fill('10');await page.waitForTimeout(400);
  const blank=await page.evaluate(()=>{const b=window.testCockpit().B;return {alias:b.aliases.has('BLANKB'),hasTransfer:b.txs.some(t=>t.type==='symchange'&&t.symbol==='BLANKB'),held:b.L.pos.BLANKB.qty,short:b.shortages,disabled:document.querySelector('#bankGo').disabled};});
  assert.deepEqual(blank,{alias:false,hasTransfer:false,held:5,short:1,disabled:true});
  await page.locator('#bankCancel').click();
  const loadSplit=async invalid=>{
    await page.locator('#fileBank').setInputFiles({name:'Cockpit-split-synthetic.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:splitWorkbook(X,{invalid})});
    await page.locator('#bankOpenSec input').first().waitFor();
    await page.locator('#bankMode [data-m=replace]').click();
    assert.equal(await page.locator('[data-op="o0|qty"]').inputValue(),'');
    assert.match(await page.locator('[data-cockpit-min]').innerText(),/3\.561728$/);
    await page.locator('[data-op="o0|qty"]').fill('3.561728');
    await page.locator('[data-op="o0|cost"]').fill('10');
    await page.waitForFunction(()=>window.testCockpit().B.missing===0);
  };
  const beforeSplit=await snapshot();
  await loadSplit(false);
  assert.ok(await page.locator('#bankGo').isEnabled());
  const results=await page.evaluate(()=>{
    const {B}=window.testCockpit();return {warnings:B.warnings,positions:Object.fromEntries(['SYNFOR','SYNREV','SYNCNV','SYNOPEN'].map(s=>[s,[B.L.pos[s].qty,B.L.pos[s].cur]])),
      reverse:B.txs.find(t=>t.type==='split'&&t.symbol==='SYNREV').ratio,cashInLieu:B.txs.find(t=>t.cockpitAction==='sell (cash in lieu)').qty};
  });
  assert.deepEqual(results.warnings,[]);
  assert.equal(results.reverse,9.142857/64);assert.equal(results.cashInLieu,.142857);
  for(const [sym,q] of Object.entries({SYNFOR:90,SYNREV:0,SYNCNV:3,SYNOPEN:0})){
    assert.ok(Math.abs(results.positions[sym][0]-q)<1e-9);assert.equal(results.positions[sym][1],'USD');
  }
  await page.locator('#bankCancel').click();
  await loadSplit(true);
  const errors=page.locator('[data-cockpit-errors]');
  assert.ok(!(await page.locator('#bankGo').isEnabled()));
  assert.match(await page.locator('#bankUnk .warn.red').innerText(),/Nothing will be saved|לא יישמר דבר/);
  assert.equal(await errors.locator('li').count(),2);
  assert.match(await errors.locator('li').first().innerText(),/(?:Sheet row |שורת גיליון )14.*SYNFOR.*91\.000123.*90/);
  assert.match(await errors.locator('li').last().innerText(),/SYNFOR.*-1\.000123/);
  assert.equal(await snapshot(),beforeSplit);
  if(process.env.NFIX_VISUAL){
    await page.locator('#bankOpenSec').screenshot({path:`${process.env.NFIX_VISUAL}/opening-${process.env.COCKPIT_LANG}.png`});
    await page.locator('#bankUnk').screenshot({path:`${process.env.NFIX_VISUAL}/errors-${process.env.COCKPIT_LANG}.png`});
  }
  await page.locator('#bankCancel').click();
  const wb=X.utils.book_new();X.utils.book_append_sheet(wb,X.utils.aoa_to_sheet([['תאריך','פעולה','תמורה בשקל','מטבע','יתרה'],['2030-01-02','הפקדה',137,'ILS',137]]),'Data');
  const bankBefore=await snapshot();await page.locator('#fileBank').setInputFiles({name:'Meitav-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(X.write(wb,{bookType:'xlsx',type:'array'}))});
  await page.locator('#bankGo').waitFor(); assert.equal(await page.locator('[data-cockpit-open]').count(),0);assert.match(await page.locator('#bankCounts').innerText(),/הפקדה|Deposit/i);assert.equal(await snapshot(),bankBefore);
  console.log('PASS Cockpit ORIGINAL bank window, opening audit, non-cash basis, exact cash and holdings, splits, exchanges, spin-off, cash-in-lieu, notes, alias, optional unmapped identifier, repeat import, decimal reverse split after normal buys, physical-row errors, split-adjusted opening hints, no writes before save');
}finally{await browser?.close();server.close();}
