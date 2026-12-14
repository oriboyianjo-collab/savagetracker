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
  if(file.endsWith('/index.html'))return res.end(fs.readFileSync(file,'utf8').replace('window.__portfolio = {','window.testCockpit=()=>IMP.last;window.testIMP=()=>IMP;window.testRebuild=()=>bankRefresh();window.__portfolio = {'));
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome',args:['--no-sandbox']});
  const base = `http://127.0.0.1:${server.address().port}`;
  const context = await browser.newContext({serviceWorkers:'block'});
  await context.addInitScript(lang=>{localStorage.setItem('portfolioTracker.language.v1',lang);localStorage.setItem('portfolioTracker.ports.v1',JSON.stringify({version:1,activeId:'demo-a',alertId:'demo-a',books:[{id:'demo-a',name:'Demo',txs:[],importMap:{'cockpit|RAWMP':{sym:'MAPSYM',type:'stock'}}}]}));},process.env.COCKPIT_LANG || 'he');
  await context.route('**/*', route=>{
    const request = route.request(), url = request.url();
    if(!['GET','HEAD'].includes(request.method())) return route.abort();
    if(url.startsWith(base+'/')) return route.continue();
    if(url==='https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js') return route.fulfill({path:xlsxPath,headers:{'access-control-allow-origin':'*','content-type':'application/javascript'}});
    return route.abort();
  });
  const page = await context.newPage(); page.setDefaultTimeout(5000); page.on('pageerror', e=>console.error('Page error:',e.message));
  await page.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>typeof window.__portfolio?.ports==='object');
  const snapshot=()=>page.evaluate(()=>JSON.stringify(window.__portfolio.ports.books));
  const before=await snapshot();
  const header=['Date','Transaction type','Symbol','Description','Quantity','Execution price','Fees','Net amount','Currency'];
  const D='2031-03-';
  // One text-net row that drops out of the sum, one ticker needing normalization.
  const gapRows=[header,
    [D+'03','Buy','OKSYMD','Synthetic fine',10,5,0,-50,'USD'],
    [D+'04','Deposit',null,'Deposit',null,null,null,1000,'USD'],
    [D+'05','Interest',null,'Bank interest',null,null,null,'4,050.25','USD'],
    [D+'06','Buy',' synlow ','Synthetic lowercase',1,10,0,-10,'USD']];
  const book=(rows,auditNet,auditCount,mutate)=>{
    const w=X.utils.book_new();
    const ws=X.utils.aoa_to_sheet(rows);if(mutate)mutate(ws);
    X.utils.book_append_sheet(w,ws,'Transactions');
    X.utils.book_append_sheet(w,X.utils.aoa_to_sheet([['Reconciliation','Value'],['Exported (Transactions sheet)',auditCount],['Net amount of the exported rows',auditNet]]),'Audit');
    return Buffer.from(X.write(w,{bookType:'xlsx',type:'array'}));
  };
  const load=async buffer=>{await page.locator('#fileBank').setInputFiles({name:'Cockpit-demo.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer});await page.waitForFunction(()=>{try{return !!window.testCockpit()}catch(e){return false}});};
  const diagText=async()=>{await page.locator('[data-cockpit-netdiag]').evaluate(el=>{el.open=true;});return page.locator('[data-cockpit-netdiag]').innerText();};

  // A: gap explained row by row — text net excluded, lowercase ticker normalized.
  await load(book(gapRows,4990.25,4));
  assert.ok(!(await page.locator('#bankGo').isEnabled()),'save must stay blocked');
  const diag=await diagText();
  assert.match(diag,/(?:שורות שנסכמו|Rows summed): 3/,diag);
  assert.match(diag,/(?:שורות שהושמטו מהסכום|Rows excluded from the sum): 1/,diag);
  assert.ok(diag.includes('940'),diag); assert.ok(diag.includes('4990.25'),diag); assert.ok(diag.includes('-4050.25'),diag);
  assert.match(diag,/(?:שורת גיליון |Sheet row )4/,diag); assert.ok(diag.includes('4,050.25'),'raw text net of the excluded row');
  assert.match(diag,/synlow[\s\S]*SYNLOW/,'ticker normalization evidence');
  const inner=await page.evaluate(()=>{const d=window.testCockpit().B.netDiag;return {excluded:d.excluded.length,parsed:d.parsed.length,display:d.display.length};});
  assert.deepEqual(inner,{excluded:1,parsed:1,display:0});
  assert.equal(await snapshot(),before);
  await page.locator('#bankCancel').click();

  // B: same rows with a matching audit — no mismatch, no diagnostic, import allowed.
  await load(book(gapRows,940,4));
  assert.equal(await page.locator('[data-cockpit-netdiag]').count(),0);
  assert.equal(await page.evaluate(()=>window.testCockpit().B.mismatch),false);
  await page.locator('#bankCancel').click();

  // C: wrong audit claim with perfectly readable rows — say so explicitly.
  await load(book([[header[0],header[1],header[2],header[3],header[4],header[5],header[6],header[7],header[8]],
    [D+'03','Deposit',null,'Deposit',null,null,null,100,'USD'],
    [D+'04','Buy','OKSYMD','Synthetic fine',1,10,0,-10,'USD']],50,2));
  assert.ok(!(await page.locator('#bankGo').isEnabled()),'mismatch must keep save blocked');
  const diagC=await diagText();
  assert.match(diagC,/(?:שורות שנסכמו|Rows summed): 2/,diagC);
  assert.match(diagC,/(?:שורות שהושמטו מהסכום|Rows excluded from the sum): 0/,diagC);
  assert.match(diagC,/לא נמצאו הבדלים בשדות הנטו, הכמות והסימול|No differences detected in the net, quantity and ticker fields/,diagC);assert.ok(!/קובץ אחר|different file|audit block|בלוק הביקורת/.test(diagC),'no causal speculation: '+diagC);
  assert.equal(await snapshot(),before);
  await page.locator('#bankCancel').click();

  // D: parsed values differ with row count unchanged — saved mapping and quantity clamp.
  const mapRows=[header,
    [D+'03','Buy','RAWMP','Synthetic mapped',100,1,0,-100,'USD'],
    [D+'04','Buy','CLAMPSYM','Synthetic clamp',208,1,0,-208,'USD'],
    [D+'05','Sell','CLAMPSYM','Synthetic clamp',-208.0005,1,0,208.0005,'USD'],
    [D+'06','Deposit',null,'Deposit',null,null,null,100,'USD']];
  await load(book(mapRows,5,4));
  assert.ok(!(await page.locator('#bankGo').isEnabled()),'save must stay blocked');
  const diagD=await diagText();
  assert.match(diagD,/(?:שורות שנסכמו|Rows summed): 4/,diagD);
  assert.match(diagD,/(?:שורות שהושמטו מהסכום|Rows excluded from the sum): 0/,diagD);
  assert.match(diagD,/(?:שורת גיליון |Sheet row )2[\s\S]*RAWMP[\s\S]*MAPSYM/,'mapping evidence');
  assert.match(diagD,/(?:שורת גיליון |Sheet row )4[\s\S]*CLAMPSYM[\s\S]*208[\s\S]*208\.0005/,'replayed quantity vs raw cell');
  const mismatchKinds=await page.evaluate(()=>window.testCockpit().B.mismatches.map(m=>m.kind));
  assert.deepEqual(mismatchKinds,['auditNet'],'row-count check must pass while parsed values differ');
  assert.equal(await snapshot(),before);
  if(process.env.NFIX_VISUAL){await page.locator('[data-cockpit-netdiag]').screenshot({path:`${process.env.NFIX_VISUAL}/netdiag-${process.env.COCKPIT_LANG||'he'}.png`});}
  await page.locator('#bankCancel').click();

  const fmtRows=[header,
    [D+'03','Deposit',null,'Deposit',null,null,null,100,'USD'],
    [D+'04','Interest',null,'Rounded display',null,null,null,1234.56,'USD'],
    [D+'05','Interest',null,'Percent display',null,null,null,0.0523,'USD']];
  // E1: injected parsed-net alteration — raw cell 100 stays, sum uses 4150, count unchanged.
  await load(book([[...header],
    [D+'03','Deposit',null,'Deposit',null,null,null,100,'USD'],
    [D+'04','Buy','OKSYMD','Synthetic fine',1,10,0,-10,'USD']],90,2));
  assert.equal(await page.locator('[data-cockpit-netdiag]').count(),0,'clean before tampering');
  await page.evaluate(()=>{window.testIMP().P.rows.find(r=>r.line===2).net=4150;window.testRebuild();});
  assert.ok(!(await page.locator('#bankGo').isEnabled()),'save must stay blocked');
  const diagE1=await diagText();
  assert.match(diagE1,/(?:שורות שהערך המחושב שלהן שונה מתא המקור|parsed value differs from the stored cell)/,diagE1);
  assert.match(diagE1,/(?:שורת גיליון |Sheet row )2[\s\S]*4150[\s\S]*100/,'names the row and both values: '+diagE1);
  assert.match(diagE1,/(?:שורות שנסכמו|Rows summed): 2/,diagE1);
  assert.deepEqual(await page.evaluate(()=>window.testCockpit().B.mismatches.map(m=>m.kind)),['auditNet'],'row-count check passes');
  await page.locator('#bankCancel').click();

  // E2: display-format hint — informational only, never labeled a parsed/raw mismatch.
  await load(book(fmtRows,1300,3,ws=>{ws['H3'].z='#,##0';ws['H4'].z='0.0%';}));
  assert.ok(!(await page.locator('#bankGo').isEnabled()),'save must stay blocked');
  const diagE2=await diagText();
  assert.match(diagE2,/(?:תצוגת התא אינה תואמת|Cell display does not match the summed value)/,diagE2);
  assert.match(diagE2,/(?:שורת גיליון |Sheet row )3[\s\S]*1234\.56[\s\S]*1,235/,'display hint names the row and both values');
  assert.ok(!/(?:שורות שהערך המחושב שלהן שונה|parsed value differs from the stored cell)/.test(diagE2),'display rounding is not a parsed/raw mismatch');
  assert.ok(!diagE2.includes('5.2%'),'percent format handled without a false positive');
  await page.locator('#bankCancel').click();

  console.log('PASS Cockpit audit-net diagnostic: excluded rows listed with raw cells, ticker normalization shown, clean-read statement when nothing differs, save stays blocked, no writes');
}finally{await browser?.close();server.close();}
