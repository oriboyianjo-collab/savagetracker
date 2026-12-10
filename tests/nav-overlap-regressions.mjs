// Regression guards for the Fund Overlap bottom tab + Transactions under Performance (Ori 2026-12-10).
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const src = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

// --- source invariants ---
assert.ok(src.includes('data-tab="ov"'), 'bottom bar has the ov tab');
assert.ok(!src.includes('data-tab="tx"'), 'no tx tab left in the bar');
assert.ok(src.includes("NAV_ORDER_DEFAULT=['ov','fin','news','navSearch','market','watch','portfolio']"), 'ov replaces tx in the default nav order');
assert.ok(!src.includes("tx:['🧾','עסקאות']"), 'tx label row removed from the nav-order editor');
assert.ok(src.includes("ov:['"), 'ov label row present in the nav-order editor');
assert.ok(src.includes('id="perfSegPv"'), 'performance screen has the perf/transactions seg');
assert.ok(src.includes('function pvApply()'), 'pvApply present');
assert.ok(src.includes("if(tab==='tx')tab='ov'"), 'legacy tx tab migrates to ov in setTab');
assert.ok(src.includes("tab==='ov' ? 'market' : tab"), 'ov routes to the market section');
assert.ok(src.includes("k==='tx'?'ov':k"), 'saved nav order migrates tx to ov in place');

// --- functional: navOrderRead migrates a saved custom order in place ---
const cut = src.slice(src.indexOf('const NAV_ORDER_KEY='), src.indexOf('function navOrderApply'));
const store = { v: null };
const ctx = { localStorage: { getItem: () => store.v }, JSON, Set, Array };
vm.createContext(ctx);
vm.runInContext(cut + '\nthis.__api = { navOrderRead, NAV_ORDER_DEFAULT };', ctx);
const { navOrderRead: rawRead } = ctx.__api;
const navOrderRead = () => JSON.parse(JSON.stringify(rawRead()));   // vm-context prototypes break deepStrictEqual

// 1. legacy array shape with a custom order: tx slot becomes ov, everything else kept
store.v = JSON.stringify(['portfolio','tx','news','fin','navSearch','market','watch']);
assert.deepEqual(navOrderRead(), { order: ['portfolio','ov','news','fin','navSearch','market','watch'], visible: ['portfolio','ov','news','fin','navSearch','market','watch'] });

// 2. object shape with a hidden button: order and visibility survive, tx -> ov
store.v = JSON.stringify({ order: ['watch','tx','fin','news','navSearch','market','portfolio'], visible: ['watch','tx','news','navSearch','market','portfolio'] });
assert.deepEqual(navOrderRead(), { order: ['watch','ov','fin','news','navSearch','market','portfolio'], visible: ['watch','ov','news','navSearch','market','portfolio'] });

// 3. already-migrated config passes through unchanged
const cur = { order: ['ov','news','fin','navSearch','market','watch','portfolio'], visible: ['ov','news','market','portfolio'] };
store.v = JSON.stringify(cur);
assert.deepEqual(navOrderRead(), cur);

// 4. garbage still falls back to the new default
store.v = JSON.stringify(['tx','tx','fin']);
assert.deepEqual(navOrderRead(), { order: ['ov','fin','news','navSearch','market','watch','portfolio'], visible: ['ov','fin','news','navSearch','market','watch','portfolio'] });
store.v = 'not json';
assert.deepEqual(navOrderRead().order[0], 'ov');

console.log('nav-overlap-regressions: ALL PASS');
