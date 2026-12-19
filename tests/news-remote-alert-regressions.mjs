// CHANGE BE: run production alert code against local fixtures, not real push or data endpoints.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import vm from 'node:vm';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const html = read('index.html'), sw = read('sw.js');
const scope = 'https://example.test/tracker/';
const cfgKey = './__alerts/cfg';
const nativeOff = {newsHold:false, newsWatch:false, newsAll:false, newsMacro:false};
const news = Array.from({length:47}, (_, i) => ({
  מזהה:`fixture-${i}`, תאריך:'2026-12-19', כותרת:`כותרת בדיקה ${i}`, כותרת_en:`Fixture headline ${i}`,
  tags_version:1, symbols:['TEST'], category:'micro',
}));
const prefs = (mode = 'all') => ({on:true, newsHold:true, newsWatch:true, newsAll:true, newsMacro:true,
  footnote:false, repBefore:true, repMorning:false, repPub:true, pxOn:true, pxDef:4, px:{TEST:6}, muted:['SKIP'],
  newsSelection:{version:1, mode, push:true, hold:true, watch:true, watchLists:null, symbols:[], sectors:[]}});

function section(from, to){
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a >= 0 && b > a, from);
  return html.slice(a, b);
}
function harness(lang, options = {}){
  const store = new Map(), shown = [], requests = [], events = new Map();
  let subscribed = !!options.subscribed, date;
  const cache = {match: async key => store.get(key)?.clone(), put: async (key, value) => store.set(key, value.clone())};
  const show = async (title, data) => { shown.push({title, ...data}); };
  const registration = {scope, showNotification:show, pushManager:{getSubscription:async () => subscribed ? {endpoint:scope} : null}};
  const ctx = vm.createContext({URL, Response, caches:{open:async () => cache}, registration,
    addEventListener:(name, callback) => events.set(name, callback),
    ContentLanguage:{prepare:async () => ({pending:[]}), originalIdentity:(_kind, row) => row['מזהה']},
    fetch:async (file, init) => {
      requests.push([String(file), init?.method || 'GET']);
      if(file === './news-recent.json' || file === 'news-recent.json') {
        if(options.subscribeOnFetch)subscribed = true;
        if(options.persistRemoteOnFetch){
          const cfg = await store.get(cfgKey).clone().json();
          store.set(cfgKey, Response.json({...cfg, newsRemote:true}));
        }
        return Response.json({items:news});
      }
      if(file === './reports.json' || file === 'reports.json')return Response.json([{סימול:'TEST', תאריך:date}]);
      throw new Error('Unexpected request: ' + file);
    },
  });
  ctx.self = ctx.window = ctx;
  ctx.importScripts = () => {};
  vm.runInContext(read('alerts-core.js'), ctx);
  date = ctx.AlertsCore.ilDate(1);
  const trigger = (name, fields) => {
    let work;
    events.get(name)({...fields, waitUntil:p => { work = p; }});
    assert.ok(work, name + ' should schedule work');
    return work;
  };
  return {ctx, store, shown, requests, registration, trigger, lang};
}
function page(options = {}){
  const h = harness('en', options), nativeConfigs = [];
  Object.assign(h.ctx, {
    alLastData:0, alP:prefs(options.mode), alSeen:{init:true, keys:[]}, alList:[], alView:null,
    alPushOk:!!options.pushOk, alFcmOk:!!options.fcmOk, alSave(){}, alBadge(){},
    alSN:options.native ? {takePending:() => '{}', setAlertConfig:body => nativeConfigs.push(JSON.parse(body)),
      notify:(title, body, url, tag) => h.shown.push({title, body, data:{url}, tag})} : null,
    alSNPerm:() => 'granted', alScope:() => scope, document:{hidden:false}, Notification:{permission:'granted'},
    navigator:{serviceWorker:{getRegistration:async () => h.registration, ready:Promise.resolve(h.registration)}},
    I18n:{language:'en'}, fnLang:() => 'he', alSyms:() => ({hold:['TEST'], watch:[]}), wlData:{lists:[]},
    AL_CACHE:'savage-alerts-v1', AL_CFG:cfgKey,
  });
  if(options.native)h.store.set(cfgKey, Response.json({lang:'en', footnoteRemote:false}));
  vm.runInContext(section('function pnPrefs()', 'let pnNewsExpanded') +
    section('async function alCacheGet()', 'function alCheckPx()'), h.ctx);
  return {...h, nativeConfigs};
}
function worker(lang, cfg, options){
  const h = harness(lang, options);
  h.store.set(cfgKey, Response.json({lang, prefs:prefs(), hold:['TEST'], watch:[], init:true, ...cfg}));
  vm.runInContext(sw, h.ctx);
  return h;
}
const methods = h => h.requests.map(([file, method]) => method + ' ' + file);
const kinds = h => h.shown.map(n => new URL(n.data.url).searchParams.get('al'));
const cfgOf = h => h.store.get(cfgKey).clone().json();
async function checkPage(h){
  await h.ctx.alCheckData(true);
  await setImmediate(); // The page deliberately does not await its OS notification calls.
}

for(const mode of ['personal', 'all', 'macro'])test(`native preferences turn off all four legacy flags in ${mode} mode`, async () => {
  const h = page({mode, native:true});
  await h.ctx.alSync();
  const sent = h.nativeConfigs.at(-1).prefs;
  for(const [key, value] of Object.entries(nativeOff))assert.equal(sent[key], value, key);
  for(const key of ['on','repBefore','repMorning','repPub','pxOn','pxDef','px','muted'])assert.deepEqual(sent[key], prefs()[key]);
  assert.equal(sent.newsSelection.mode, mode);
  assert.equal(sent.newsSelection.push, true);
  assert.equal(h.ctx.pnPayload().newsAll, true, 'keep the original FCM/remote payload');
  assert.equal((await cfgOf(h)).newsRemote, true);
});

for(const [label, options] of Object.entries({
  'Web Push registered':{pushOk:true}, 'FCM registered':{fcmOk:true},
  'Android before FCM registers':{native:true}, 'browser cold start with existing subscription':{subscribed:true},
}))test(`page skips the backfill but sends the report: ${label}`, async () => {
  const h = page(options);
  await checkPage(h);
  assert.deepEqual(methods(h), ['HEAD reports.json', 'GET reports.json']);
  assert.deepEqual(kinds(h), ['rep']);
  assert.equal(h.ctx.alList.length, 1);
  assert.equal((await cfgOf(h)).newsRemote, true);
});

test('page drops news if Web Push becomes available while fetching', async () => {
  const h = page({subscribeOnFetch:true});
  await checkPage(h);
  assert.ok(methods(h).includes('GET news-recent.json'));
  assert.deepEqual(kinds(h), ['rep']);
});
test('page keeps local news and reports without remote push', async () => {
  const h = page();
  await checkPage(h);
  assert.ok(kinds(h).includes('news'));
  assert.equal(h.ctx.alList.filter(row => row.kind === 'rep').length, 1);
  assert.equal((await cfgOf(h)).newsRemote, false);
});

for(const [label, cfg, options] of [
  ['new cached flag', {newsRemote:true}], ['previous cached flag', {footnoteRemote:true}],
  ['existing subscription before first page sync', {newsRemote:false}, {subscribed:true}],
])test(`periodic SW keeps only reports with ${label}; incoming push still works`, async () => {
  const h = worker('en', cfg, options);
  await h.trigger('periodicsync', {tag:'savage-alerts'});
  assert.deepEqual(methods(h), ['GET ./reports.json']);
  assert.deepEqual(kinds(h), ['rep']);
  await h.trigger('push', {data:{json:() => ({key:'remote-1', kind:'news', sym:'TEST', title:'TEST News', body:'Remote only', lang:'en'})}});
  assert.deepEqual(kinds(h), ['rep', 'news']);
  assert.equal(h.shown.at(-1).title, 'TEST News');
});

test('periodic SW drops only news if the subscription appears during fetching', async () => {
  const h = worker('en', {newsRemote:false}, {subscribeOnFetch:true});
  await h.trigger('periodicsync', {tag:'savage-alerts'});
  assert.ok(methods(h).includes('GET ./news-recent.json'));
  assert.deepEqual(kinds(h), ['rep']);
});

test('first periodic run preserves a remote flag written while feeds load', async () => {
  const h = worker('en', {init:false, newsRemote:false}, {persistRemoteOnFetch:true});
  await h.trigger('periodicsync', {tag:'savage-alerts'});
  assert.deepEqual(kinds(h), ['rep']);
  assert.equal((await cfgOf(h)).newsRemote, true);
});

for(const [lang, title, body, dir] of [
  ['en', '🔔 44 more alerts', 'Open the app for the full list', 'ltr'],
  ['he', '🔔 עוד 44 התראות', 'פתחו את האפליקציה לרשימה המלאה', 'rtl'],
])test(`periodic SW retains local fallback and localizes overflow in ${lang}`, async () => {
  const h = worker(lang, {newsRemote:false});
  await h.trigger('periodicsync', {tag:'savage-alerts'});
  assert.deepEqual(kinds(h), ['news', 'news', 'news', 'news', 'more']);
  assert.equal((await cfgOf(h)).pending.filter(row => row.kind === 'rep').length, 1);
  const more = h.shown.at(-1), plain = s => s.replace(/[\u200f\u202b\u202c]/g, '');
  assert.equal(plain(more.title), title);
  assert.equal(plain(more.body), body);
  assert.equal(more.lang, lang);
  assert.equal(more.dir, dir);
});

test('app version, shell cache and bilingual release note agree', () => {
  const version = html.match(/const APP_VER = (\d+);/)[1];
  assert.match(sw, new RegExp(`const CACHE = 'portfolio-shell-v${version}';`));
  const entry = JSON.parse(read('whatsnew.json'))['v' + version];
  for(const lang of ['he','en']){
    assert.equal(entry[lang].length, 1);
    assert.ok(entry[lang][0].length > 0 && [...entry[lang][0]].length <= 45);
  }
});
