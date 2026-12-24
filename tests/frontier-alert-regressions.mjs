// Offline: no real publishing, notification delivery, or endpoints.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {createRequire} from 'node:module';
import test from 'node:test';
const require=createRequire(import.meta.url);
const {frontierCandidates,publicationPayload}=require('../scripts/push-news.cjs');
const read = f => fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const pair=(name='article')=>[{id:name+'-en',lang:'en',title:'Fixture headline',ticker:'TEST'},{id:name+'-he',lang:'he',title:'כותרת לדוגמה',ticker:'TEST'}];
const feed=(...items)=>({items});
const [en,he]=pair();
const {frontierAlerts,notificationTitle,frontierPairs}=globalThis.AlertsCore;
test('only a new complete valid pair is queued; no replays, edits, partials or snapshot fallback',()=>{
  assert.deepEqual(frontierCandidates(null,feed(en,he)),[]);
  assert.deepEqual(frontierCandidates(feed(),feed(en)),[]);
  assert.deepEqual(frontierCandidates(feed(),feed(en,{...he,lang:'en'})),[]);
  assert.deepEqual(frontierCandidates(feed(en,he),feed(he,{...en,title:'Changed'})),[]);
  const candidates=frontierCandidates(feed(en),feed(en,he));
  assert.equal(candidates.length,1);assert.equal(candidates[0].id,'article');
  assert.equal(publicationPayload('x',0,[],[],[],candidates).frontiers.length,1);
  assert.equal('frontiers' in publicationPayload('x',0,[],[]),false);
});
test('same exact title in both languages, ordered opt-outs, separate Footnote keys and titles',()=>{
  for(const row of [en,he]){
    const [alert]=frontierAlerts(frontierPairs([en,he]),{on:true,footnote:false},row.lang);
    assert.equal(alert.key,'fr|article');assert.equal(alert.title,'Frontier');assert.equal(alert.body,row.title);
    assert.equal(notificationTitle(alert),'Frontier');
  }
  assert.deepEqual(frontierAlerts(frontierPairs([en,he]),{on:false},'en'),[]);
  assert.deepEqual(frontierAlerts(frontierPairs([en,he]),{on:true,frontier:false},'en'),[]);
  assert.equal(notificationTitle({kind:'footnote'}),'The Footnote');
  assert.equal(notificationTitle({kind:'news',sym:'TEST'}),'TEST News');
});
test('service worker shows exact header once and forwards article deep link when tapped',async()=>{
  const store=new Map(), handlers=new Map(), shown=[], opened=[];
  const cache={match:async key=>store.get(key)?.clone(),put:async(key,val)=>store.set(key,val.clone())};
  const ctx=vm.createContext({URL,Response,caches:{open:async()=>cache},
    registration:{scope:'https://example.test/tracker/',showNotification:async(title,options)=>shown.push({title,...options})},
    clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)},addEventListener:(k,v)=>handlers.set(k,v),
    importScripts:()=>{},fetch:()=>assert.fail('Frontier is server-only and must not fetch on arrival')});
  ctx.self=ctx;vm.runInContext(read('alerts-core.js'),ctx);vm.runInContext(read('sw.js'),ctx);
  const config=(prefs)=>store.set('./__alerts/cfg',Response.json({prefs}));
  const push=(key)=>new Promise((resolve,reject)=>handlers.get('push')({data:{json:()=>({kind:'frontier',key,title:'wrong',body:en.title,lang:'en'})},waitUntil:p=>p.then(resolve,reject)}));
  config({on:true,frontier:false});await push('fr|article');assert.equal(shown.length,0);
  config({on:true,frontier:true});await Promise.all([push('fr|article'),push('fr|article'),push('fn|bad')]);
  assert.equal(shown.length,1);assert.equal(shown[0].title,'Frontier');assert.equal(shown[0].body,en.title);
  await new Promise((resolve,reject)=>handlers.get('notificationclick')({notification:{close(){},data:shown[0].data},waitUntil:p=>p.then(resolve,reject)}));
  const link=new URL(opened[0]);assert.equal(link.searchParams.get('al'),'frontier');assert.equal(link.searchParams.get('k'),'fr|article');
});

// Pass the proposed Worker path as FRONTIER_WORKER_JS to also check its independent deployment diff.
const worker=process.env.FRONTIER_WORKER_JS;
test('Worker waits for exact public bilingual rows, deduplicates, honors toggles and passes the same title/link to Web Push and FCM',{skip:!worker},async()=>{
  const sent=[], requests=[];
  let publicRows=[];
  const ctx=vm.createContext({crypto:webcrypto,TextEncoder,TextDecoder,URL,Response,AbortSignal,console,sendFixture:(...a)=>{sent.push(a);return 200;},
    fetch:async (u)=>{assert.match(u,/\/frontier\.json\?publication_check=/);requests.push(u);return Response.json(feed(...publicRows));}});
  vm.runInContext(fs.readFileSync(worker,'utf8').replace('export default {','const exportedWorker = {').replace('export class PublicationQueue','class PublicationQueue')+`
    sendPush=async(_credential,_recipient,payload)=>sendFixture('web',payload);
    sendFcm=async(_credential,_recipient,payload)=>sendFixture('fcm',payload);
    globalThis.access={PublicationQueue,cleanPrefs,PUSH_PREFIX};`,ctx);
  const {PublicationQueue,cleanPrefs,PUSH_PREFIX}=ctx.access;
  const records=new Map([
    [PUSH_PREFIX+'sub:sample',{sub:{},prefs:cleanPrefs({on:true}),lang:'en',frontierLang:'he'}],
    [PUSH_PREFIX+'fcm:sample',{token:'sample',prefs:cleanPrefs({on:true,footnote:false}),lang:'en'}],
    [PUSH_PREFIX+'fcm:muted',{token:'sample2',prefs:cleanPrefs({on:true,frontier:false}),lang:'en'}],
    [PUSH_PREFIX+'fcm:off',{token:'sample3',prefs:cleanPrefs({on:false}),lang:'en'}],
  ]);
  const data=new Map([['devices',[...records.keys()]]]);let alarm=null;
  const storage={
    get:async key=>Array.isArray(key)?new Map(key.filter(k=>data.has(k)).map(k=>[k,structuredClone(data.get(k))])):structuredClone(data.get(key)),
    put:async (key,val)=>{if(typeof key==='string')data.set(key,structuredClone(val));else for(const [k,v] of Object.entries(key))data.set(k,structuredClone(v));},
    delete:async key=>{for(const k of [].concat(key))data.delete(k);},
    list:async ({prefix})=>new Map([...data].filter(([key])=>key.startsWith(prefix)).map(([key,val])=>[key,structuredClone(val)])),
    getAlarm:async()=>alarm,setAlarm:async time=>{alarm=time;},deleteAlarm:async()=>{alarm=null;},
  };
  const env={ALERTS:{get:async key=>records.get(key),put:async()=>{}},VAPID_PRIVATE:'{"d":"x","x":"x","y":"x"}',FCM_SA_JSON:'{"client_email":"x","private_key":"x","project_id":"x"}'};
  const queue=new PublicationQueue({storage},env);
  const payload=publicationPayload('x',Date.now(),[],[],[],frontierPairs([en,he]));
  assert.equal((await queue.enqueue({...payload,schema:1})).queued,0);
  assert.equal((await queue.enqueue({...payload,frontiers:[{id:'article',en}]})).queued,0);
  const receipt=await queue.enqueue(payload);assert.equal(receipt.queued,1);assert.equal(receipt.frontierAccepted,1);
  const forceDue=async()=>{const e=data.get('event:fr|article');e.next=0;await storage.put('event:fr|article',e);const p=data.get('pend:fr|article');p.next=0;await storage.put('pend:fr|article',p);};
  publicRows=[en];await queue.run();assert.equal(sent.length,0);
  publicRows=[en,{...he,title:'changed'}];await forceDue();await queue.run();assert.equal(sent.length,0);
  publicRows=[en,he];await forceDue();await queue.run();assert.equal(sent.length,2);
  for(const [type,out] of sent){
    assert.equal(out.title,'Frontier');assert.equal(out.lang,type==='web'?'he':'en');
    const link=new URL(out.url);assert.equal(link.searchParams.get('k'),'fr|article');assert.equal(link.searchParams.get('al'),'frontier');
  }
  assert.equal((await queue.enqueue(payload)).queued,0);await queue.run();assert.equal(sent.length,2);assert.equal(requests.length,3);
});
