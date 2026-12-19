import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const appVersion=Number(source.match(/const APP_VER = (\d+);/)[1]);
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
assert.ok(sw.includes(`const CACHE = 'portfolio-shell-v${appVersion}';`));
const dialogHtml=source.match(/<dialog id="bugReport"[\s\S]*?<\/dialog>/)[0];
assert.match(dialogHtml,/lang="en" dir="ltr"/);
assert.match(dialogHtml,/<textarea id="bugReportText" maxlength="2000" required/);
assert.match(dialogHtml,/<div hidden aria-hidden="true"><input id="bugReportWebsite"/);
assert.match(source,/root\.id==='bugReport'\)return root\.dataset\.state!=='sending'/);
const init=source.match(/\(function initBugReport\(\)\{[\s\S]*?\n\}\(\)\);/)[0];
const handles=new Map();
class Field {
  constructor(){this.textContent='';this.value='';this.dataset={state:'idle'};this.handlers={};}
  addEventListener(event,handler){this.handlers[event]=handler;}
  emit(event){return this.handlers[event]({preventDefault(){}});}
  focus(){this.focused=true;}
  showModal(){this.open=true;}
  close(){this.open=false;this.emit('close');}
  reset(){$('bugReportText').value='';$('bugReportWebsite').value='';}
}
function $(id){if(!handles.has(id))handles.set(id,new Field());return handles.get(id);}
const responseQueue=[],requests=[];let layers=0;
const ui={tab:'news'},I18n={language:'en'};
vm.runInNewContext(init,{$,ui,I18n,APP_VER:appVersion,OB_URL:'https://worker.example',
  backLayerSync(){layers++;},backMayClose(el){return el.dataset.state!=='sending';},
  crypto:{randomUUID:()=>globalThis.crypto.randomUUID()},AbortController,setTimeout,clearTimeout,
  async fetch(url,opts){requests.push([url,opts]);return responseQueue.shift();}});
const open=$('bugReportOpen'),diag=$('bugReport'),form=$('bugReportForm'),text=$('bugReportText'),send=$('bugReportSend'),status=$('bugReportStatus');
open.emit('click');assert.ok(diag.open);assert.equal(layers,1);
text.value=' '.repeat(5);text.emit('input');assert.ok(send.disabled);
text.value='a'.repeat(2001);text.emit('input');assert.ok(send.disabled);
text.value='a'.repeat(2000);text.emit('input');assert.equal(send.disabled,false);
text.value='The button is in the wrong place.';text.emit('input');
let resolve;
responseQueue.push(new Promise(r=>{resolve=r;}));
const pending=form.emit('submit');assert.equal(send.textContent,'Sending...');assert.ok(send.disabled);
await form.emit('submit');assert.equal(requests.length,1);assert.equal($('bugReportCancel').disabled,true);
resolve({status:502,ok:false});await pending;assert.match(status.textContent,/draft is still here/);assert.equal(text.value,'The button is in the wrong place.');
responseQueue.push({status:429,ok:false});await form.emit('submit');assert.match(status.textContent,/Too many attempts/);
responseQueue.push({status:200,ok:true,json:async()=>({sent:false})});await form.emit('submit');assert.notEqual(send.textContent,'✓ Sent');
$('bugReportClose').emit('click');assert.equal(open.focused,true);open.emit('click');assert.ok(text.value);
responseQueue.push({status:200,ok:true,json:async()=>({sent:true})});await form.emit('submit');assert.equal(send.textContent,'✓ Sent');assert.equal(text.value,'');
assert.deepEqual(requests.map(([url])=>url),Array(4).fill('https://worker.example/bug-report'));
const first=requests[0][1];assert.equal(first.credentials,'omit');assert.equal(first.referrerPolicy,'no-referrer');
const payload=JSON.parse(first.body);assert.deepEqual(Object.keys(payload).sort(),['diagnostics','message','requestId','website']);
assert.deepEqual(payload.diagnostics,{appVersion,currentTab:'news',language:'en'});assert.ok(payload.requestId);assert.ok(requests.every(([,o])=>o.body===first.body));
$('bugReportClose').emit('click');open.emit('click');ui.tab='https://example.test/sensitive';I18n.language='he';text.value='Another note';text.emit('input');
responseQueue.push({status:502,ok:false});await form.emit('submit');const last=JSON.parse(requests.at(-1)[1].body);
assert.notEqual(last.requestId,payload.requestId);assert.deepEqual(last.diagnostics,{appVersion,currentTab:'unknown',language:'he'});
console.log('PASS: English dialog, Android Back hook, 2,000-unit max, single submit, error draft retention, exact retry, receipt-gated success, diagnostics allowlist');
