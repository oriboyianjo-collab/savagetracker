import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
assert.ok(html.includes('list.setPointerCapture(e.pointerId)'),'reorder capture must remain on the stable list');
assert.ok(!html.includes('b.setPointerCapture(e.pointerId)'),'moving handles must not own capture');
assert.ok(html.includes('list.onpointercancel=stop;list.onlostpointercapture=stop'),'cancel and lost capture clean up');
assert.ok(html.includes('function navOrderClose(){navDragStop();'),'Back/cancel clean up');
assert.ok(html.includes('d.ghost.style.top=(y-d.offset)'),'row follows the held finger');
assert.doesNotMatch(html,/function swipeTarget|WATCH_PAIR_GAP|tab\.sw-[lr]/,'horizontal touch no longer changes app tabs');
assert.match(html,/nav\.bottom'\)\.addEventListener\('click', e=>\{ const b = e\.target\.closest\('button\[data-tab\]'\).*setTab\(b\.dataset\.tab\)/,'bottom buttons still navigate');
assert.match(html,/\.pos-table-scroll\{[^}]*overflow-x:auto/,'horizontal table scrolling remains native');
const watchSwipe=html.slice(html.indexOf('// Keep Watchlist list-to-list swipes'),html.indexOf('// Bottom tabs change only'));
assert.match(watchSwipe,/nav\.bottom,\.wl-table-scroll/,'the bottom bar and sideways table cannot trigger list swipes');
assert.match(watchSwipe,/wlData\.cur=next\.id;saveWl\(\)/,'swiping outside the table can still change Watchlist lists');
assert.doesNotMatch(watchSwipe,/setTab\(/,'Watchlist list navigation cannot switch an app tab');
console.log('PASS stable drag capture/cleanup/finger geometry, tap-only tab navigation and native table scrolling');

const watchSwitch=html.match(/<div class="seg mkt-mode" id="watchMode"[^>]*>(.*?)<\/div>/)?.[1];
assert.ok(watchSwitch,'Watchlist switch exists');
const buttons=[...watchSwitch.matchAll(/<button\b[^>]+data-wm-mode="([^"]+)"[^>]*>([^<]+)<\/button>/g)];
assert.equal([...watchSwitch.matchAll(/<button\b/g)].length,2,'exactly two top buttons');
assert.deepEqual(buttons.map(b=>b.slice(1)),[['list','👀 הרשימה שלי'],['indices','🧩 מדדים']]);
const english=fs.readFileSync(new URL('../i18n-en.js',import.meta.url),'utf8');
assert.ok(html.includes('"👀 הרשימה שלי":"👀 My watchlist"'));
assert.ok(english.includes('"🧩 מדדים":"🧩 Indices"'));
const restore=html.slice(html.indexOf('const WATCH_MODE_KEY='),html.indexOf('let etfUi ='));
const save=html.match(/^function saveWatchMode\(mode\).*$/m)[0];
function restoreWatchMode(mode,canWrite=true){
  const stored=new Map(mode===null?[]:[['portfolioTracker.watchMode',mode]]);
  const sessionStorage={getItem:key=>stored.get(key)??null,setItem:(key,value)=>{
    if(!canWrite)throw new Error('storage not writable');
    stored.set(key,value);
  }};
  const result=vm.runInNewContext(`${restore}\n${save}\n[watchMode,savedWatchMode];`,{sessionStorage});
  return [...result,stored.get('portfolioTracker.watchMode')??null];
}
assert.deepEqual(restoreWatchMode('leaders'),['indices',true,'indices']);
assert.deepEqual(restoreWatchMode('leaders',false),['indices',true,'leaders'],'restore works even if saving the migration fails');
assert.deepEqual(restoreWatchMode('indices'),['indices',true,'indices']);
assert.deepEqual(restoreWatchMode('list'),['list',true,'list']);
assert.deepEqual(restoreWatchMode('unknown'),['list',false,'unknown']);
assert.deepEqual(restoreWatchMode(null),['list',false,null]);
assert.match(html,/const mode = etfMap\.t, bub/,'Indices uses its saved display');
assert.match(html,/data-mapt="list"/,'the gear still offers List');
console.log('PASS two Watchlist modes, HE/EN labels, legacy Leaders migration and retained Indices List view');

const moreOrderSource=html.slice(html.indexOf('const MORE_PAGES = ['),html.indexOf('function moreIsOpen()'));
const defaultMore=['frontier','footnote','gap','market','ov','fin','compare','rep','cal'];
const customMore=['cal','rep','fin','ov','market','footnote','frontier','compare','gap'];
function readMoreOrder(saved){
  const localStorage={getItem:key=>{
    assert.equal(key,'portfolioTracker.moreOrder.v1');
    return saved;
  }};
  return Array.from(vm.runInNewContext(`${moreOrderSource}\nmoreOrderRead();`,{localStorage}));
}
assert.deepEqual(readMoreOrder(null),defaultMore);
assert.deepEqual(readMoreOrder(JSON.stringify({version:1,order:customMore})),customMore);
assert.deepEqual(readMoreOrder(JSON.stringify({version:1,order:['cal','fin']})),['cal','fin','frontier','footnote','gap','market','ov','compare','rep']);
assert.deepEqual(readMoreOrder(JSON.stringify({version:1,order:['ov','ov']})),defaultMore);
assert.match(html,/moreOrderDraft=\[\.\.\.MORE_ORDER_DEFAULT\];navOrderDraw\(\)/,'More reset uses the same default');
console.log('PASS More menu default, reset, and saved custom order');
