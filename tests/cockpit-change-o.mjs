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
  if(file.endsWith('/index.html'))return res.end(fs.readFileSync(file,'utf8').replace('window.__portfolio = {','window.testCockpit=()=>IMP.last;window.testFileKey=()=>IMP.fileKey;window.__portfolio = {'));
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
  const {workbook,fixture}=await import('./fixtures/cockpit-change-o.mjs');
  const load=async opts=>{
    await page.locator('#fileBank').setInputFiles({name:'Cockpit-synthetic-o.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:workbook(X,opts)});
    await page.waitForFunction(()=>{let r=null;try{r=window.testCockpit&&window.testCockpit();}catch(_){}return !!(r&&r.B&&r.B.counts&&Object.keys(r.B.counts).length);});
  };
  const state=()=>page.evaluate(()=>{const r=window.testCockpit();return {notes:r.B.notes,mismatch:r.B.mismatch,mismatches:r.B.mismatches,invalid:r.B.invalid,shortages:r.B.shortages,warnings:r.B.warnings,add:r.add.length,pending:r.review.pending,exact:r.review.exact,addTypes:r.add.map(t=>t.type),manualKeys:r.B.txs.filter(t=>t.ikey.startsWith('cockpit-n|manual|')).map(t=>t.ikey),blocked:document.querySelector('#bankGo').disabled,warnHtml:document.querySelector('#bankUnk').innerHTML};});

  // Pass 1: hand-edited file. Gap and count explained by manual rows: yellow notes, no block.
  await load();
  let s=await state();
  assert.equal(s.mismatch,false,JSON.stringify(s.mismatches));
  assert.equal(s.invalid,0);assert.equal(s.shortages,0);assert.equal(s.blocked,false);
  const manualNote=s.notes.find(n=>n.kind==='auditNetManual');
  assert.deepEqual(manualNote.rows,fixture.manualRows);
  assert.deepEqual(s.notes.find(n=>n.kind==='auditCount'),{kind:'auditCount',count:fixture.removedOriginals});
  assert.ok(s.warnHtml.includes('data-cockpit-note="manual-net"')&&s.warnHtml.includes('data-cockpit-note="audit-count"'));
  assert.ok(!s.warnHtml.includes('warn red'));
  const he=(process.env.COCKPIT_LANG||'he')==='he';
  assert.ok(s.warnHtml.includes(he?'שורות נוספו ידנית':'rows were added manually (no ledger ID)')&&s.warnHtml.includes(he?'מהייצוא המקורי חסרה בקובץ':'from the original export is missing from the file'),s.warnHtml);
  // Item 4: the reverse split acted on the row's Symbol column and left an import note.
  assert.ok(s.warnings.some(w=>w.row===fixture.splitNoteRow&&/SYNCC/.test(w.why)),JSON.stringify(s.warnings));
  // Item 1: manual rows carry content keys with occurrence indexes.
  assert.equal(s.manualKeys.length,2);
  assert.ok(s.manualKeys.every(k=>/\|0$/.test(k)),JSON.stringify(s.manualKeys));
  assert.ok(s.manualKeys[0]!==s.manualKeys[1]);
  const fileKey=await page.evaluate(()=>window.testFileKey());
  await page.locator('#bankGo').click();await page.waitForFunction(()=>!document.querySelector('#sheet').classList.contains('open'));
  const data=await page.evaluate(()=>{const t=window.__portfolio.ports.books[0].txs;const q={};for(const r of t)for(const sym of [r.symbol,r.toSymbol])if(sym)q[sym]={price:1,currency:'USD'};const E=window.PortfolioCurrency.evaluate(t,q,()=>({value:1}),'USD','2032-04-01');const out={};for(const [k,v] of Object.entries(E.positions))if(Math.abs(v.qty)>1e-7)out[k]=v.qty;return {out,cash:E.cash.USD,issues:E.issues};});
  assert.deepEqual({...data.out},fixture.holdings,JSON.stringify(data));
  assert.ok(Math.abs(data.cash-fixture.cash)<.005,JSON.stringify(data));
  assert.equal(data.issues.length,0);

  // Pass 2: same bytes in merge mode dedupe everything, manual rows included.
  await load();
  s=await state();
  assert.equal(s.add,0);assert.equal(s.blocked,true);assert.equal(s.pending,0);

  // Pass 3: a new manual row inserted above the old ones shifts their sheet lines; only the new row imports.
  await page.locator('#bankCancel').click();
  await load({extraManual:true});
  s=await state();
  assert.equal(s.add,1,JSON.stringify(s.addTypes));assert.deepEqual(s.addTypes,['fee']);
  assert.equal(s.blocked,false);
  await page.locator('#bankCancel').click();

  // Pass 4: a gap the manual rows do not explain stays a red block, with the diagnostic.
  await load({auditNet:-137});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.equal(s.mismatch,true);
  assert.ok(s.mismatches.some(m=>m.kind==='auditNet'&&Math.abs(m.values[0]+137)<1e-9));
  assert.ok(!s.notes.some(n=>n.kind==='auditNetManual'));
  assert.equal(s.blocked,true);
  assert.ok(s.warnHtml.includes('data-cockpit-netdiag'));
  await page.locator('#bankCancel').click();

  // Pass 5: more ledger-ID rows than the audit stays a red block.
  await load({auditCount:4});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.ok(s.mismatches.some(m=>m.kind==='count'&&m.values[0]===4&&m.values[1]===5),JSON.stringify(s.mismatches));
  assert.equal(s.blocked,true);
  await page.locator('#bankCancel').click();

  // Pass 6: audit count matching the ledger-ID rows leaves no note and no block.
  await load({auditCount:5});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.equal(s.mismatch,false);assert.equal(s.blocked,false);
  assert.ok(!s.notes.some(n=>n.kind==='auditCount'));
  assert.ok(s.notes.some(n=>n.kind==='auditNetManual'));
  await page.locator('#bankCancel').click();

  // Pass 7: Ledger ID header present but every cell blank: all rows are manual rows (yellow notes, no block).
  await load({blankIdCol:true,auditNet:0,auditCount:6});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.equal(s.mismatch,false,JSON.stringify(s.mismatches));assert.equal(s.blocked,false);
  assert.ok(s.notes.some(n=>n.kind==='auditNetManual'&&n.rows.length===7),JSON.stringify(s.notes));
  assert.ok(s.notes.some(n=>n.kind==='auditCount'&&n.count===6));
  await page.locator('#bankCancel').click();

  // Pass 8: legacy export with no Ledger ID header at all keeps the old red checks.
  await load({noIdCol:true,auditCount:999});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.ok(s.mismatches.some(m=>m.kind==='count'&&m.values[0]===999&&m.values[1]===7),JSON.stringify(s.mismatches));
  assert.ok(!s.notes.length);assert.equal(s.blocked,true);
  await page.locator('#bankCancel').click();
  await load({noIdCol:true,auditNet:-137});
  await page.locator('#bankMode [data-m=replace]').click();await page.waitForTimeout(200);
  s=await state();
  assert.ok(s.mismatches.some(m=>m.kind==='auditNet'),JSON.stringify(s.mismatches));assert.ok(!s.notes.length);
  await page.locator('#bankCancel').click();

  // Pass 9: manual rows already saved under the old file|fileKey|line key dedupe on a same-file re-import.
  const converted=await page.evaluate(({fileKey,lines})=>{
    const k='portfolioTracker.ports.v1',d=JSON.parse(localStorage.getItem(k));let n=0;
    for(const t of d.books[0].txs){const m=/^cockpit-n\|manual\|/.test(t.ikey||'');if(m){t.ikey='cockpit-n|file|'+fileKey+'|'+lines[n++];}}
    localStorage.setItem(k,JSON.stringify(d));return n;
  },{fileKey,lines:fixture.manualRows.map(r=>r.row)});
  assert.equal(converted,2);
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>typeof window.__portfolio?.ports==='object');
  await load();
  s=await state();
  assert.equal(s.add,0,JSON.stringify(s.addTypes));assert.equal(s.blocked,true);
  assert.equal(s.pending,0);assert.equal(s.exact,7,'legacy-keyed manual rows must count as exact matches');
  assert.deepEqual(unexpectedWrites,[]);
  console.log('cockpit-change-o OK');
} finally {
  await browser?.close();server.close();
}
