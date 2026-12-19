import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const appVersion=Number(source.match(/const APP_VER = (\d+);/)[1]);
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
assert.ok(sw.includes(`const CACHE = 'portfolio-shell-v${appVersion}';`));
const releases=JSON.parse(fs.readFileSync(new URL('../whatsnew.json',import.meta.url),'utf8'));
assert.equal(Object.keys(releases)[0],`v${appVersion}`);
for(const lang of ['en','he'])assert.ok(releases[`v${appVersion}`][lang].every(note=>[...note].length<=45));
assert.doesNotMatch(source.match(/<header class="top">[\s\S]*?<\/header>/)[0],/bugReportOpen/);
assert.match(source,/<div id="mx-scroll">\s*<button type="button" class="mx-item" id="bugReportOpen" aria-haspopup="dialog" aria-controls="bugReport">/);
const regularPill=source.match(/nav\.bottom #mx-popover \.mx-item\{([^}]*)\}/)[1];
const bugPill=source.match(/nav\.bottom #mx-popover #bugReportOpen\{([^}]*)\}/)[1];
assert.match(regularPill,/block-size:38px/);
for(const setting of ['flex:none','block-size:23px','min-height:23px','height:23px','align-items:center','padding-inline:10px','gap:5px','margin-block-start:-1px'])assert.ok(bugPill.includes(setting),setting);
assert.match(source,/#bugReportOpen \.mx-icon\{inline-size:13px;block-size:13px\}/);
assert.match(source,/#bugReportOpen \.mx-name\{font-size:12px\}/);
const dialogHtml=source.match(/<dialog id="bugReport"[\s\S]*?<\/dialog>/)[0];
assert.match(dialogHtml,/lang="en" dir="ltr"/);
assert.match(dialogHtml,/<textarea id="bugReportText" maxlength="2000" required/);
assert.match(dialogHtml,/<div hidden aria-hidden="true"><input id="bugReportWebsite"/);
assert.match(source,/root\.id==='bugReport'\)return root\.dataset\.state!=='sending'/);
const init=source.match(/\(function initBugReport\(\)\{[\s\S]*?\n\}\(\)\);/)[0];
const more=source.match(/function moreClose\(focus=false\)\{[\s\S]*?\n\}\nfunction moreOpen\(focus=false\)\{[\s\S]*?\n\}/)[0];
const handles=new Map();
class Field {
  constructor(){this.textContent='';this.value='';this.dataset={state:'idle'};this.handlers={};this.attrs={};}
  addEventListener(event,handler){this.handlers[event]=handler;}
  emit(event){return this.handlers[event]({preventDefault(){}});}
  focus(){this.focused=true;}
  showModal(){assert.equal($('mx-popover').hidden,true);assert.equal($('mx-scrim').hidden,true);this.open=true;}
  setAttribute(key,value){this.attrs[key]=value;}
  replaceChildren(...children){this.children=children;this.firstElementChild=children[0];this.lastElementChild=children.at(-1);}
  set innerHTML(_){this.lastElementChild=new Field();}
  close(){this.open=false;this.emit('close');}
  reset(){$('bugReportText').value='';$('bugReportWebsite').value='';}
}
function $(id){if(!handles.has(id))handles.set(id,new Field());return handles.get(id);}
const responseQueue=[],requests=[];let layers=0;
const ui={tab:'news'},I18n={language:'en',t:label=>label};
const open=$('bugReportOpen'),moreButton=$('mx-more'),scroll=$('mx-scroll');
open.lastElementChild=new Field();$('mx-popover').hidden=$('mx-scrim').hidden=true;
let order=['rep','fin'];
const context=vm.createContext({$,ui,I18n,APP_VER:appVersion,OB_URL:'https://worker.example',
  document:{body:{classList:{contains(){return false;}}},createElement(){return new Field();}},window:{},navActive(){},moreIsOpen(){return !$('mx-popover').hidden;},
  moreOrderRead(){return order;},MORE_PAGE_BY_KEY:new Map(['fin','rep'].map(key=>[key,{key,icon:'',label:key,open(){ui.tab=key;}}])),
  backLayerSync(){layers++;},backMayClose(el){return el.dataset.state!=='sending';},
  crypto:{randomUUID:()=>globalThis.crypto.randomUUID()},AbortController,setTimeout,clearTimeout,
  async fetch(url,opts){requests.push([url,opts]);return responseQueue.shift();}});
vm.runInContext(more+'\n'+init,context);
const diag=$('bugReport'),form=$('bugReportForm'),text=$('bugReportText'),send=$('bugReportSend'),status=$('bugReportStatus');
context.moreOpen();assert.equal(scroll.lastElementChild,open);assert.equal(open.lastElementChild.textContent,'Report a Bug');
assert.deepEqual(Array.from(scroll.children.slice(0,-1),row=>row.dataset.mxKey),['rep','fin']);
assert.equal(moreButton.attrs['aria-expanded'],'true');
open.emit('click');assert.ok(diag.open);assert.equal(layers,1);assert.equal(ui.tab,'news');assert.equal(moreButton.attrs['aria-expanded'],'false');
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
$('bugReportClose').emit('click');assert.equal(moreButton.focused,true);context.moreOpen();open.emit('click');assert.ok(text.value);
responseQueue.push({status:200,ok:true,json:async()=>({sent:true})});await form.emit('submit');assert.equal(send.textContent,'✓ Sent');assert.equal(text.value,'');
assert.deepEqual(requests.map(([url])=>url),Array(4).fill('https://worker.example/bug-report'));
const first=requests[0][1];assert.equal(first.credentials,'omit');assert.equal(first.referrerPolicy,'no-referrer');
const payload=JSON.parse(first.body);assert.deepEqual(Object.keys(payload).sort(),['diagnostics','message','requestId','website']);
assert.deepEqual(payload.diagnostics,{appVersion,currentTab:'news',language:'en'});assert.ok(payload.requestId);assert.ok(requests.every(([,o])=>o.body===first.body));
$('bugReportClose').emit('click');ui.tab='fin';I18n.language='he';order=['fin','rep'];context.moreOpen();
assert.equal(scroll.lastElementChild,open);assert.equal(open.lastElementChild.textContent,'דיווח על באג');
assert.deepEqual(Array.from(scroll.children.slice(0,-1),row=>row.dataset.mxKey),['fin','rep']);
open.emit('click');assert.equal(ui.tab,'fin');text.value='Another note';text.emit('input');
responseQueue.push({status:502,ok:false});await form.emit('submit');const last=JSON.parse(requests.at(-1)[1].body);
assert.notEqual(last.requestId,payload.requestId);assert.deepEqual(last.diagnostics,{appVersion,currentTab:'fin',language:'he'});
ui.tab='https://example.test/sensitive';text.value='Edited note';text.emit('input');
responseQueue.push({status:502,ok:false});await form.emit('submit');assert.equal(JSON.parse(requests.at(-1)[1].body).diagnostics.currentTab,'unknown');
console.log('PASS: localized fixed-last More trigger, More closes, underlying tab and focus retained, English dialog, Android Back hook, 2,000-unit max, single submit, error draft retention, exact retry, receipt-gated success, diagnostics allowlist');
