import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const releases = JSON.parse(readFileSync(new URL('../whatsnew.json', import.meta.url), 'utf8'));
const between = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const i18n = { language:'en', p:(_, he) => he === 'דוח: ' && i18n.language === 'en' ? 'Report: ' : he };
const dateText = { textContent:'' }, dateEl = { hidden:false, querySelector:() => dateText };
const tpl = {innerHTML:'', querySelector:() => dateEl}, dom = {finDTpl:tpl, finDetail:{hidden:false}};
let fetchCount = 0, completeFetch;
const context = vm.createContext({asOf:'2026-12-25', I18n:i18n, ntData:{rep:null}, ui:{tab:'fin'}, $:id => dom[id], esc:s => s,
  fetch:(url, opts) => {assert.equal(url, 'reports.json'); assert.equal(opts.cache,'no-cache'); ++fetchCount; return new Promise(r => {completeFetch=r;});}
});
vm.runInContext(`let finSel='MU', finPick={year:'2027',period:'Q1'}, finFactsCache={};
  function finDataControls(){return ''}
  function today(){return asOf;}
  ${between('function fmtDate(', '\n')}
  ${between('function dnVal(', 'function dnCmp(')}
  ${between('const REP_K =', 'const CAL_K =')}
  ${between('const pickK =', '\n')}
  ${between('function finMoney(', 'async function loadFinFacts(')}
  ${between('let finPubReports=', '// Table controls deliberately')}
  ${between('function finTplHtml(', '\nfunction openFinancials(')}
`, context);
const call = (js, data = {}) => {Object.assign(context,data); return vm.runInContext(js, context);};
const pr = {f:'8-K', src:'pr', d:'2026-12-17', e:'2026-12-03', a:'pr-accession'};
const q = {f:'10-Q', d:'2026-12-22', e:'2026-12-03', a:'periodic-accession'};
const k = {...q, f:'10-K'};
const row = (sym, day, end, acc) => ({'סימול':sym, 'תאריך':day, 'רבעון_מסתיים':end, 'אימות_פרסום_SEC':acc});
const exact = row('MU','2026-12-17','2026-11-12',q.a);
const close = row('mu','2026-12-16','2026-11-26','other-accession');
const wrong = row('NKE','2026-12-19',q.e,q.a);
const farther = row('MU','2026-12-15','2026-11-25','outside');
const publicationDay = (rec, rows) => call(`finPublicationDay(rec,'MU',rows)`, {rec, rows});
assert.equal(publicationDay(pr,[row('MU','2026-12-18',pr.e,pr.a)]), '2026-12-17', 'press release ignores the calendar');
assert.equal(publicationDay(q,[wrong,close,exact]), '2026-12-17', 'correct-symbol accession beats date proximity');
assert.equal(publicationDay(k,[wrong,farther,close]), '2026-12-16', '10-K shares inclusive ±7-day lookup');
assert.equal(publicationDay(q,[wrong,farther]), '2026-12-22', '±8 days and other tickers do not match');
assert.equal(publicationDay(q,[row('MU','2026-02-30',q.e,q.a)]), '2026-12-22', 'invalid calendar day falls back');
assert.equal(publicationDay(q,[close,row('MU','2026-12-18',close['רבעון_מסתיים'],'another')]), '2026-12-22', 'equally near conflicting dates fall back');
assert.equal(publicationDay({f:'10-Q',d:'2026-02-30'},[]), '', 'omit invalid filing date if no match');
const unconfirmed = row('MU','2026-12-16',q.e);
unconfirmed['צפי_EPS'] = 2.25;
assert.equal(publicationDay(q,[unconfirmed]),'2026-12-22','past matching quarter with estimates only falls back');
assert.equal(publicationDay(q,[row('MU','2026-12-28',q.e)]),'2026-12-22','future unconfirmed matching quarter falls back');
assert.equal(publicationDay(q,[row('MU','2026-12-24',q.e,q.a)]),'2026-12-22','even exact accession cannot use a date after filing');
assert.equal(publicationDay({...q,d:'2026-12-29'},[row('MU','2026-12-28',q.e,q.a)]),'2026-12-29','even exact accession cannot use dates after today');
assert.equal(publicationDay(q,[{...unconfirmed,'בפועל_EPS':'N/A','הכנסות_בפועל':'—'}]),'2026-12-22','actual field placeholders are not published results');
assert.equal(publicationDay(q,[{...unconfirmed,'בפועל_EPS':0}]),'2026-12-16','zero reported EPS confirms a result');
assert.equal(publicationDay(q,[{...unconfirmed,'הכנסות_בפועל':'$12M'}]),'2026-12-16','reported revenue confirms a result');
assert.equal(publicationDay(q,[row('MU',q.d,q.e,q.a)]),q.d,'filing day is allowed');
const view = {year:'2027',period:'Q1',rec:pr};
const rendered = () => call('finTplHtml(view,{})', {view});
assert.match(rendered(), /Report: Q1 2027<span data-fin-pub-date> · <bdi dir="ltr">Dec 17, 2026<\/bdi>/);
i18n.language = 'he';
assert.match(rendered(), /דוח: Q1 2027<span data-fin-pub-date> · <bdi dir="ltr">17\.12\.2026<\/bdi>/);
view.rec = {f:'10-Q',d:'bad'};
assert.match(rendered(), /דוח: Q1 2027<span data-fin-pub-date hidden>/);
i18n.language = 'en';

const shard = rec => ({latest:['2027','Q1'],p:{2027:{Q1:rec}}});
call('finFactsCache={MU:shard}; paintFinTpl(); paintFinTpl();', {shard:shard(q)});
assert.match(tpl.innerHTML,/Dec 22, 2026/, 'filing date paints while reports request is pending');
assert.equal(fetchCount,1, 'overlapping paints share one request');
call(`finSel='NKE'; finFactsCache.NKE=other; paintFinTpl();`, {other:shard({...q,d:'2026-12-25'})});
const pending = call('finPubPending');
completeFetch({ok:true,json:async()=>({items:[exact]})});
await pending;
assert.equal(dateText.textContent,'Dec 25, 2026','resolved background request updates the active symbol, not stale MU');
call(`finSel='MU'; paintFinTpl();`);
assert.match(tpl.innerHTML,/Dec 17, 2026/, 'reuses loaded calendar');
assert.equal(fetchCount,1);
context.ntData.rep = {items:[close]};
call('paintFinTpl()');
assert.match(tpl.innerHTML,/Dec 16, 2026/, 'already loaded Reports tab data takes priority');

assert.match(html, /const APP_VER = 466;/);
assert.match(sw, /const CACHE = 'portfolio-shell-v466';/);
for (const lang of ['he','en']) assert.ok(releases.v466[lang][0].length <= 45);
console.log('PASS Financials publication date: exact/near/fallback, UTC bilingual render, nonblocking load and v466');
