// Simple service worker: caches the app shell for offline use. Price APIs are never cached.
// Company logos (Parqet / FMP image URLs – only a ticker in the URL) go to their own runtime cache, cache-first, capped at
// LOGO_MAX entries (oldest dropped). It survives app updates (not tied to the shell version).
const CACHE = 'portfolio-shell-v522';
const LOGO_CACHE = 'portfolio-logos-v1', LOGO_MAX = 120;
const NEWS_ARCH_CACHE = 'savage-news-archive-v1', NEWS_ARCH_MAX = 96; // verified versioned pages; bounded across generations
const PDF_CACHE = 'savage-pdf-v1';   // v522: exported PDFs, written by export-pdf.js, served by the fetch handler below
const AL_CACHE = 'savage-alerts-v1', AL_CFG = './__alerts/cfg', AL_FOOTNOTE = './__alerts/footnote';   // v187: alerts state shared with the page (prefs, ticker lists, seen keys, pending items) – on this device only
const SHELL = ['./portfolio-currency.js?v=partial-value-1','./portfolio-fx.js','./portfolio-tax-fx.js','./mini-ema.js','./mini-ema.css','./mini-sma.js','./mini-sma.css','./chart-tools.css?v=267','./', './index.html', './logos/spdr.png', './logos/ishares.png', './manifest.json', './icon-192.png?v=33', './icon-512.png?v=33', './icon-maskable-512.png?v=33', './apple-touch-icon.png?v=33', './logo.svg?v=33', './favicon-32.png?v=33', './tax-data.json?v=33', './alerts-core.js?v=517', './badge-mono-96.png','./i18n-runtime.js','./i18n-en.js','./content-language.js',
  './sc-charts.js', './chart-prefs.js', './chart-prefs.css', './compare.js', './the-gap.js', './export-pdf.js', './jspdf.umd.min.js', './Heebo.ttf',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js'];   // Excel reader for the bank-file import (code only; files are parsed on the device)
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, {cache: 'reload'})).catch(() => null)))).then(() => self.skipWaiting()));
});
// v510: The Gap content is served from …/savagetracker-ideas/ on this same origin but is written outside the app.
// v509 treated it as shell (cache-first) and froze index.json and reviews/*.md at the first copy ever fetched.
const GAP_IDEAS_PATH = '/savagetracker-ideas/';
const isGapIdeas = url => { try { const u = new URL(url, self.location.origin); return u.origin === self.location.origin && u.pathname.startsWith(GAP_IDEAS_PATH); } catch (_) { return false; } };
async function purgeGapIdeasCopies(){   // drop what the old cache-first rule left behind in any cache
  for (const name of await caches.keys().catch(() => [])) {
    const c = await caches.open(name).catch(() => null); if (!c) continue;
    const keys = await c.keys().catch(() => []);
    await Promise.all(keys.filter(r => isGapIdeas(r.url)).map(r => c.delete(r).catch(() => null)));
  }
}
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== LOGO_CACHE && k !== AL_CACHE && k !== NEWS_ARCH_CACHE).map(k => caches.delete(k)))).then(() => purgeGapIdeasCopies()).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'assets.parqet.com' && url.pathname.startsWith('/logos/') || url.hostname === 'financialmodelingprep.com' && url.pathname.startsWith('/image-stock/')) {
    e.respondWith(caches.open(LOGO_CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      // <img> requests are no-cors → opaque (status unknown); a missing logo fails to decode, the page moves on and never asks again
      if (res.ok || res.type === 'opaque') c.put(req, res.clone()).then(() => c.keys()).then(k => Promise.all(k.slice(0, Math.max(0, k.length - LOGO_MAX)).map(r => c.delete(r)))).catch(() => null);
      return res;
    }))));
    return;
  }
  // v522: exported PDFs live only in Cache Storage (./__pdf/<name>). Serve them from there; a miss is a 404.
  if (url.origin === self.location.origin && url.pathname.indexOf('/__pdf/') >= 0) {
    e.respondWith(caches.open(PDF_CACHE).then(c => c.match(req)).then(hit => hit || new Response('Not found', { status: 404 })));
    return;
  }
  // Frozen news metadata must not use an older cached generation alongside live news.json.
  if (url.origin === self.location.origin && url.pathname.endsWith('/news-archive-frozen/manifest.json')) return;
  // Orientation metadata must not stay on a previous app-wide 'any' manifest.
  if (url.origin === self.location.origin && url.pathname.endsWith('/manifest.json')) {
    e.respondWith(fetch(req, {cache:'no-cache'}).then(r => { if(r.ok){const copy=r.clone();caches.open(CACHE).then(c=>c.put(req,copy));}return r; }).catch(()=>caches.match(req)));return;
  }
  const isShell = url.origin === self.location.origin || url.href.startsWith('https://cdn.jsdelivr.net/') || url.href.startsWith('https://cdn.sheetjs.com/');
  if (!isShell) return; // live data (prices/FX): straight to network
  // v510: The Gap's index.json and reviews/*.md change outside the app, so they are network-first with the cached
  // copy only as an offline fallback (same pattern as /news-images/). Never cache-first: that showed stale reviews.
  if (isGapIdeas(url.href)) {
    e.respondWith(fetch(req, {cache: 'no-cache'}).then(r => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)).catch(() => null); } return r; }).catch(() => caches.match(req)));
    return;
  }
  if (/\/whatsnew\.json$/.test(url.pathname)) return; // Release notes always come from the network.
  if (/\/report-links-live\.json$/.test(url.pathname)) return; // v349: never cache; a future write-mode overlay must be fresh
  const shardSha=req.headers.get('X-Savage-News-SHA256')||'';
  if (/\/news-archive\/p\d{5}\.json$/.test(url.pathname) && /^[a-f0-9]{64}$/.test(shardSha) && url.searchParams.get('v')===shardSha.slice(0,12)) {
    e.respondWith((async()=>{
      const verified=async res=>{
        if(!res?.ok)return false;
        const hash=await crypto.subtle.digest('SHA-256',await res.clone().arrayBuffer());
        return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')===shardSha;
      };
      const c=await caches.open(NEWS_ARCH_CACHE).catch(()=>null);
      const hit=c&&await c.match(req).catch(()=>null);
      if(hit&&await verified(hit).catch(()=>false))return hit;
      const res=await fetch(req,{cache:'no-cache'});
      if(c&&await verified(res).catch(()=>false)){
        try{await c.put(req,res.clone());const keys=await c.keys();await Promise.all(keys.slice(0,Math.max(0,keys.length-NEWS_ARCH_MAX)).map(k=>c.delete(k)));}
        catch(_){} // A cache failure never replaces the network response.
      }
      return res; // The app verifies independently, including without a worker.
    })());
    return;
  }
  if (url.pathname.includes('/news-archive/')) return;
  if (/\/news(?:-recent)?\.(json|md)$/.test(url.pathname)) return; // v53: owner-edited news – always from the network, never cached
  if (/\/(?:footnote|frontier)\.json$/.test(url.pathname)) return; // Editorial feeds always use the network.
  // Leave MP3 requests (including Range seeks) to the browser; never put them in the shell cache.
  if (url.origin===self.location.origin && url.pathname.includes('/footnote-audio/')) return;
  if (/\/holdings\/[^/]+\.json$/.test(url.pathname)) return; // v111: daily issuer-holdings file (public ETF data) – always from the network, never cached
  if (/\/fundamentals\.json$/.test(url.pathname)) return; // v112: daily public fundamentals file (SEC / Yahoo company data) – always from the network, never cached
  if (/\/financials\/[^/]+\.json$/.test(url.pathname)) return; // Finance-tab SEC figures – always from the network, never cached
  if (/\/report-summaries(?:\/[^/]+)?\.json$/.test(url.pathname)) return; // v357: report summaries (index + month shards) – always from the network, never cached
  if (/\/company-profiles\/[^/]+\.json$/.test(url.pathname)) return; // v338: company descriptions from stored annual reports – always from the network, never cached
  if (url.pathname.includes('/news-images/')) {   // v55: owner-uploaded images – network-first (a replaced file shows), cache as offline fallback
    e.respondWith(fetch(req).then(r => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } return r; }).catch(() => caches.match(req)));
    return;
  }
  // network-first for the page itself (so updates arrive), cache-first for the rest
  if (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    e.respondWith(fetch(req.url, {cache: 'no-cache', credentials: 'same-origin'}).then(r => { const cp = r.clone(); if (r.ok) caches.open(CACHE).then(c => c.put(req, cp)); return r; })
      .catch(() => caches.match(req).then(r => r || caches.match('./index.html'))));
    return;
  }
  e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
    if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(req, cp)); }
    return res;
  })));
});

// ---- v187: alerts (news / earnings reports / price moves) ----
try{ importScripts('./alerts-core.js?v=517','./content-language.js'); }catch(e){}
const alGet = () => caches.open(AL_CACHE).then(c=>c.match(AL_CFG)).then(r=>r ? r.json() : null).catch(()=>null);
const alPut = cfg => caches.open(AL_CACHE).then(c=>c.put(AL_CFG, new Response(JSON.stringify(cfg), {headers:{'Content-Type':'application/json'}}))).catch(()=>null);
const alNotifyText = (s, lang) => (self.AlertsCore && self.AlertsCore.notifyText) ? self.AlertsCore.notifyText(s, lang) : (s||'');
// The overflow title is localized here; news and Footnote retain the shared mapping.
const alShow = it => self.registration.showNotification(it.kind==='more' ? alNotifyText(it.title, it.lang) : (self.AlertsCore?.notificationTitle?.(it) ?? ''), {body: alNotifyText(it.body||'', it.lang), icon:'icon-192.png', badge:'badge-mono-96.png', tag: it.key, lang:it.lang==='en'?'en':'he', dir:it.lang==='en'?'ltr':'rtl',
  data:{url: self.registration.scope + '?al=' + encodeURIComponent(it.kind||'') + '&s=' + encodeURIComponent(it.sym||'') + '&k=' + encodeURIComponent(it.key||'')}});
async function alAdd(items, fromPush){   // record in the shared state (the page merges “pending” into its in-app list) and notify
  const cfg = (await alGet()) || {}; cfg.seen = cfg.seen||[]; cfg.pending = cfg.pending||[];
  const fresh = items.filter(it=>it && it.key && !cfg.seen.includes(it.key));
  fresh.forEach(it=>{ cfg.seen.push(it.key); cfg.pending.push(Object.assign({t:Date.now()}, it)); });
  cfg.seen = cfg.seen.slice(-800); cfg.pending = cfg.pending.slice(-60);
  await alPut(cfg);
  await Promise.all(fresh.slice(0, 4).map(alShow));
  if(fresh.length > 4){ const en=cfg.lang==='en', more=fresh.length-4;
    await alShow({key:'more|'+Date.now(), kind:'more', lang:en?'en':'he',
      title:en?'🔔 '+more+' more alerts':'🔔 עוד '+more+' התראות',
      body:en?'Open the app for the full list':'פתחו את האפליקציה לרשימה המלאה'}); }
  return fresh.length;
}
// Web Push and the local fallback share one per-review receipt. The first local read is a silent baseline.
let alFootnoteWork=Promise.resolve();
const alFootnoteQueue=fn=>{const next=alFootnoteWork.then(fn);alFootnoteWork=next.catch(()=>{});return next;};
async function alFootnoteState(){
  const cache=await caches.open(AL_CACHE);
  const state=await cache.match(AL_FOOTNOTE).then(r=>r?.json()).catch(()=>null)||{known:null,delivered:[]};
  const save=()=>cache.put(AL_FOOTNOTE,new Response(JSON.stringify(state),{headers:{'Content-Type':'application/json'}}));
  return {state,save};
}
async function alFootnoteDeliver(it,state,save){
  if(!/^fn\|[a-z0-9][a-z0-9-]{0,95}$/.test(it.key||'')||state.delivered.includes(it.key))return;
  await alAdd([it],true);
  state.delivered=[...state.delivered,it.key].slice(-800);
  await save();
}
function alFootnotePoll(){return alFootnoteQueue(async()=>{
  const cfg=await alGet();
  if(!cfg?.prefs||!self.AlertsCore?.footnotePairs)return;
  const {state,save}=await alFootnoteState();
  if(!cfg.prefs.on||cfg.prefs.footnote===false||cfg.footnoteRemote){if(state.known!==null){state.known=null;await save();}return;}
  const res=await fetch(new URL('footnote.json',self.registration.scope),{cache:'no-cache'}).catch(()=>null);
  const feed=res?.ok?await res.json().catch(()=>null):null;
  if(!Array.isArray(feed?.items))return;
  const pairs=self.AlertsCore.footnotePairs(feed.items);
  if(state.known){
    const known=new Set(state.known);
    for(const it of self.AlertsCore.footnoteAlerts(pairs.filter(p=>!known.has(p.id)),cfg.prefs,cfg.footnoteLang||cfg.lang))await alFootnoteDeliver(it,state,save);
  }
  state.known=pairs.map(p=>p.id);await save();
});}
self.addEventListener('message', e=>{if(e.data?.checkFootnote)e.waitUntil(alFootnotePoll());});
async function alNewsRemote(cfg){
  if(cfg.newsRemote ?? cfg.footnoteRemote)return true; // Older cached configs have only footnoteRemote.
  try{ return !!(await self.registration.pushManager?.getSubscription()); }
  catch(e){ return true; } // Do not poll news if subscription status cannot be checked.
}
async function alPeriodic(){   // background check (Chrome/Android installed PWA only; the browser decides how often)
  let cfg = await alGet(); if(!cfg || !cfg.prefs || !cfg.prefs.on || !self.AlertsCore) return;
  const get = f => fetch(f, {cache:'no-store'}).then(r=>r.ok ? r.json() : []).catch(()=>[]);
  const newsRemote = await alNewsRemote(cfg);
  const [recent, reports] = await Promise.all([newsRemote?[]:get('./news-recent.json'), get('./reports.json')]);
  let news = Array.isArray(recent) ? recent : (recent && Array.isArray(recent.items) ? recent.items : []);
  let englishReadyIds=[];if(news.length&&cfg.lang==='en'&&self.ContentLanguage){const c=await self.ContentLanguage.prepare('news',news),pending=new Set(c.pending.map(x=>x.id));englishReadyIds=news.filter(x=>typeof x['מזהה']==='string'&&x['מזהה']&&!pending.has(self.ContentLanguage.originalIdentity('news',x))).map(x=>x['מזהה']);}
  // The page may have synced a newer config while the feeds were loading.
  if(news.length){ cfg = (await alGet()) || cfg;
    if(await alNewsRemote(cfg))news=[]; }
  let items = self.AlertsCore.detect({news, reports,lang:cfg.lang,englishReadyIds,prefs:cfg.prefs, hold:cfg.hold, watch:cfg.watch, muted:cfg.muted}).map(x=>Object.assign({lang:cfg.lang==='en'?'en':'he'},x));
  if(!cfg.init){ cfg.init = true; cfg.seen = (cfg.seen||[]).concat(items.filter(i=>i.base).map(i=>i.key)); await alPut(cfg); items = items.filter(i=>!i.base); }   // first run: don't flood with old news
  await alAdd(items, false);
  await alFootnotePoll();
}
self.addEventListener('periodicsync', e => { if(e.tag === 'savage-alerts') e.waitUntil(alPeriodic()); });
self.addEventListener('push', e => {   // Web Push from the Cloudflare Worker: {key, kind, sym, title, body}
  let d = {}; try{ d = e.data ? e.data.json() : {}; }catch(_){ d = {title: e.data ? e.data.text() : ''}; }
  if(d.kind==='frontier'){
    // Server-only: do not poll or replay the Frontier archive. Serialize receipts for repeated pushes.
    e.waitUntil(alFootnoteQueue(async()=>{
      const cfg=await alGet();if(!cfg?.prefs?.on||cfg.prefs.frontier===false||!/^fr\|[a-z0-9][a-z0-9-]{0,95}$/.test(d.key||''))return;
      await alAdd([{...d,title:'Frontier'}],true);
    }));return;
  }
  if(d.kind==='footnote'){
    e.waitUntil(alFootnoteQueue(async()=>{
      const cfg=await alGet();if(!cfg?.prefs?.on||cfg.prefs.footnote===false)return;
      const {state,save}=await alFootnoteState();await alFootnoteDeliver(d,state,save);
    }));return;
  }
  if(!d.title) d.title = 'Savage Tracker'; if(!d.key) d.key = 'p|' + Date.now();
  e.waitUntil(alAdd([d], true).then(n => n ? null : alShow(d)));   // already shown by the page / periodic check (same key) -> not shown twice
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  /* v522: a "PDF ready" notification opens the in-app viewer. data.type keeps the two systems apart: the
     push/alerts path below is unchanged and never sees these. */
  if (data.type === 'pdf' && data.url) {
    const target = new URL(data.url, self.registration.scope).href;
    e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(list => {
      const c = list.find(w => w.url.startsWith(self.registration.scope));
      if (!c) return self.clients.openWindow(target);
      return (c.navigate ? c.navigate(target).then(() => c.focus()) : Promise.reject(new Error('no navigate')))
        .catch(() => self.clients.openWindow(target));
    }));
    return;
  }
  const url = data.url || self.registration.scope;
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(list => {
    const c = list.find(w => w.url.startsWith(self.registration.scope));
    if(c){ c.postMessage({alertOpen: url}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
