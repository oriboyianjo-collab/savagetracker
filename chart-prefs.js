/* Device-local defaults. The chart toolbars work with copies, never with this store. */
(() => {
  'use strict';
  const key = 'portfolioTracker.chartPrefs.v1';
  const ranges = ['1D','1W','1M','MTD','3M','6M','YTD','1Y','5Y','MAX'];
  const common = [
    ['sma20','SMA 20','xsma',{n:20}], ['sma50','SMA 50','xsma',{n:50}],
    ['sma200','SMA 200','xsma',{n:200}], ['ema20','EMA 20','xema',{n:20}],
    ['bb','Bollinger Bands','xbb',{n:20,m:2}], ['vwap','VWAP','vwap',{}],
    ['rsi','RSI','xrsi',{n:14}], ['macd','MACD','xmacd',{f:12,s:26,g:9}]
  ];
  const toggles = ['volume','extended','previous','cost','trades'];
  let catalog = [];
  const definition = id => catalog.find(d => d.id === id);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key)) || {}; } catch (_) {}
  const raw = scope => saved[scope] && typeof saved[scope] === 'object' ? saved[scope] : {};
  function study(id, values) {
    const def = definition(id);
    if (!def) return null;
    const p = {};
    for (const [name,,base] of def.p) {
      const v = values?.[name];
      p[name] = Number.isFinite(v) && v > 0 && v <= 750 && (!Number.isInteger(base) || Number.isInteger(v)) ? v : base;
    }
    return {id,p};
  }
  const fingerprint = s => s.id + JSON.stringify(s.p);
  function read(scope, legacy = {}) {
    const source = raw(scope), defaults = {volume:true, extended:false, previous:scope==='small', cost:true, trades:true, ...legacy};
    const explicitEnabled=Object.fromEntries(common.filter(([id])=>typeof source.enabled?.[id]==='boolean').map(([id])=>[id,source.enabled[id]]));
    const result = {
      range:ranges.includes(source.range) ? source.range : 'YTD',
      style:source.style === 'line' ? 'line' : 'candle',
      scale:scope === 'large' && source.scale === 'log' ? 'log' : 'linear',
      explicitEnabled,
      enabled:Object.fromEntries(common.map(([id]) => [id, explicitEnabled[id]??legacy.enabled?.[id]??false])),
      custom:Array.isArray(source.custom) ? source.custom.map(x => study(x?.id,x?.p)).filter(Boolean) : []
    };
    for (const k of toggles) result[k] = typeof source[k] === 'boolean' ? source[k] : defaults[k];
    return result;
  }
  function save(scope, changes) {
    const next = {...saved};
    if (changes) next[scope] = {...raw(scope), ...changes};
    else delete next[scope];
    localStorage.setItem(key, JSON.stringify(next));
    saved = next;
  }
  function studies(pref) {
    const all = common.filter(([id]) => pref.explicitEnabled[id]).map(([, ,id,p]) => study(id,p)).concat(pref.custom);
    return [...new Map(all.filter(Boolean).map(s=>[fingerprint(s),s])).values()];
  }
  const strings = {
    title:['גרפים','Charts'], sub:['טווח זמן, סגנון ואינדיקטורים','Default timeframe, style & indicators'],
    back:['חזרה ←','← Settings'], small:['גרפים קטנים','Small charts'], large:['גרפים גדולים','Large charts'],
    smNote:['כרטיסי מניות ותצוגה מקדימה','Stock cards and inline previews'], lgNote:['גרפים מורחבים ומסך מלא','Expanded and full-screen charts'],
    opening:['ברירות מחדל בפתיחה','Opening defaults'], timeframe:['טווח זמן כברירת מחדל','Default timeframe'],
    style:['סגנון הגרף','Chart style'], line:['קו','Line'], candle:['נרות','Candles'],
    indicators:['אינדיקטורים','Indicators'], addIndicator:['+ הוספת אינדיקטור','+ Add indicator'],
    bb:['רצועות בולינגר','Bollinger Bands'], overlays:['שכבות ותצוגה','Overlays & display'],
    volume:['עמודות נפח מסחר','Volume bars'], extended:['מסחר מחוץ לשעות הרגילות','Extended hours'],
    extHint:['טרום / אחרי / לילה · יום אחד בלבד','Pre / After / Night · 1D only'],
    previous:['קו מקווקו לסגירה הקודמת','Previous close dashed line'], onlyDay:['יום אחד בלבד','1D only'],
    cost:['קו עלות ממוצעת','Average cost line'], costHint:['מחיר קנייה ממוצע · למניות בתיק','Avg. buy price · held stocks'],
    trades:['סימוני קנייה / מכירה','Buy / Sell trade markers'], held:['למניות בתיק','Held stocks'],
    scale:['ציר מחיר','Price scale'], scaleHint:['ציר המחיר נמצא בגרפים גדולים.','Price scale is under Large charts.'],
    linear:['ליניארי','Linear'], log:['לוגריתמי','Log'], reset:['איפוס לברירת מחדל','Reset to defaults'],
    resetSmall:['הגדרות הגרפים הקטנים אופסו','Small chart settings reset'], resetLarge:['הגדרות הגרפים הגדולים אופסו','Large chart settings reset'], storage:['לא ניתן לשמור בדפדפן הזה','Could not save in this browser'],
    search:['חיפוש אינדיקטורים','Search indicators'], choose:['בחירת אינדיקטור','Choose an indicator'],
    close:['סגירה','Close'], add:['הוספה','Add'], remove:['הסרה','Remove'], duplicate:['האינדיקטור כבר נוסף','Indicator already added'],
    period:['תקופה (נרות)','Period (bars)'], noMatch:['לא נמצאו אינדיקטורים','No matching indicators'],
    unavailable:['אין מספיק נתונים לאינדיקטור הזה','Not enough data for this indicator']
  };
  I18n.registerIds(Object.fromEntries(Object.entries(strings).map(([id,[,en]])=>['ay-'+id,en])));
  const tr = id => I18n.p('ay-'+id, strings[id][0]);
  const node = (tag, cls, content) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content != null) el.textContent = content;
    return el;
  };
  const btn = (cls, content, action) => {
    const el = node('button',cls,content); el.type = 'button'; el.onclick = action; return el;
  };
  function segmented(cls, label, options, selected, choose) {
    const group = node('div',cls);
    group.setAttribute('role','group'); group.setAttribute('aria-label',label);
    for (const [id,label] of options) {
      const b = btn('',label,()=>choose(id));
      b.dataset.option = id; b.setAttribute('aria-pressed',String(id===selected)); group.append(b);
    }
    return group;
  }
  function toggle(label,on,change,hint) {
    const b = btn('chp-toggle',null,()=>change(!on));
    b.setAttribute('role','switch'); b.setAttribute('aria-checked',String(on)); b.setAttribute('aria-label',label);
    if (hint) b.setAttribute('aria-description',hint);
    const content = node('span','',label);
    if (hint) content.append(node('small','',hint));
    b.append(content,node('i','chp-switch')); b.lastChild.setAttribute('aria-hidden','true');
    return b;
  }
  const catalogName = def => {
    const translated=I18n.t(def.n);
    if(I18n.language!=='en'||!/[֐-׿]/.test(translated))return translated;
    const english=def.n.split(' · ').find(part=>!/[֐-׿]/.test(part));
    return english||def.n.replace(/\s*\([^)]*[֐-׿][^)]*\)/g,'').trim();
  };
  function picker(scope, opener, onSave) {
    const d = node('dialog','chp-picker'); d.id = 'chartIndicatorPicker';
    const heading = node('h3','',tr('addIndicator')); heading.id = 'chpPickerTitle'; d.setAttribute('aria-labelledby',heading.id);
    const close = btn('chp-pill','×',()=>d.close()); close.setAttribute('aria-label',tr('close'));
    const head = node('div','chp-row'); head.append(heading,close);
    const search = node('input'); search.type = 'search'; search.placeholder = tr('search'); search.setAttribute('aria-label',tr('search')); search.autocomplete = 'off';
    const list = node('div','chp-picker-list'), form = node('form','chp-picker-form'); form.hidden = true;
    const available = def => def.k + ' ' + def.n + ' ' + I18n.t(def.n);
    function select(def) {
      const label = node('b','',catalogName(def)); form.replaceChildren(label); form.hidden = false;
      const inputs = def.p.map(([id,name,base])=>{
        const field = node('label','chp-row',id==='n' ? tr('period') : name);
        const input = node('input'); input.type = 'number'; input.min = Number.isInteger(base) ? '1' : '0.01'; input.step = Number.isInteger(base) ? '1' : 'any'; input.max = '750'; input.required = true; input.value = base;
        field.append(input); form.append(field); return [id,input];
      });
      const submit = node('button','chp-pill',tr('add')); submit.type = 'submit';
      const msg = node('small','chp-muted'); msg.setAttribute('role','status'); form.append(submit,msg);
      form.onsubmit = e => {
        e.preventDefault();
        const p = Object.fromEntries(inputs.map(([id,i])=>[id,i.valueAsNumber])), item = study(def.id,p), custom = read(scope).custom;
        if (!item) return;
        if (custom.some(x=>fingerprint(x)===fingerprint(item))) { msg.textContent = tr('duplicate'); return; }
        try { save(scope,{custom:[...custom,item]}); } catch (_) { msg.textContent = tr('storage'); return; }
        d.close(); onSave();
      };
      form.scrollIntoView({block:'nearest'});
    }
    (search.oninput = () => {
      form.hidden = true;
      const terms = search.value.toLowerCase().trim().split(/\s+/);
      const hits = catalog.filter(def=>terms.every(t=>available(def).toLowerCase().includes(t)));
      list.replaceChildren(...hits.map(def=>btn('',catalogName(def),()=>select(def))));
      if (!hits.length) list.append(node('p','chp-muted',tr('noMatch')));
    })();
    d.append(head,search,list,form);
    d.addEventListener('close',()=>{d.remove();if(opener.isConnected)opener.focus({preventScroll:true});},{once:true});
    document.body.append(d); d.showModal();
  }
  function render(host, options, scope = 'small') {
    const p = read(scope,options.legacy(scope));
    const section = node('section','chp-page'); section.id = 'chartsSettingsPage';
    const update = (changes,selector) => {
      try { save(scope,changes); } catch (_) { options.toast(tr('storage')); return; }
      render(host,options,scope);
      if (selector) host.querySelector(selector)?.focus({preventScroll:true});
    };
    const title = node('header','chp-row chp-head'); title.append(node('h2','',tr('title')),btn('chp-pill',tr('back'),options.back));
    const tabs = segmented('chp-segment chp-tabs',tr('title'),[['small',tr('small')],['large',tr('large')]],scope,next=>{
      if (next!==scope) { render(host,options,next); host.querySelector(`.chp-tabs [data-option="${next}"]`).focus({preventScroll:true}); }
    });
    const caption = node('p','chp-muted chp-caption',tr(scope==='small'?'smNote':'lgNote'));
    const card = id => { const n=node('section','chp-card'); n.append(node('h3','',tr(id))); return n; };
    const hrow = (id,control) => { const r=node('div','chp-row');r.append(node('b','',tr(id)),control); return r; };
    const opening = card('opening');
    const range = segmented('chp-ranges',tr('timeframe'),ranges.map(v=>[v,v]),p.range,v=>update({range:v},`.chp-ranges [data-option="${v}"]`)); range.dir='ltr';
    opening.append(node('p','chp-muted chp-label',tr('timeframe')),range,
      hrow('style',segmented('chp-segment chp-style',tr('style'),['line','candle'].map(v=>[v,tr(v)]),p.style,v=>update({style:v},`.chp-style [data-option="${v}"]`))));
    const indicators = card('indicators'), indicatorsHead = node('div','chp-row');
    indicatorsHead.append(indicators.firstChild,btn('chp-pill chp-add',tr('addIndicator'),e=>picker(scope,e.currentTarget,()=>{
      render(host,options,scope); host.querySelector('.chp-add').focus({preventScroll:true});
    })));
    const grid = node('div','chp-grid');
    for (const [id,label] of common) {
      const b = toggle(id==='bb'?tr(id):label,p.enabled[id],on=>update({enabled:{...p.explicitEnabled,[id]:on}},`[data-study="${id}"]`));
      b.dataset.study = id; grid.append(b);
    }
    indicators.append(indicatorsHead,grid);
    if (p.custom.length) {
      const list = node('ul','chp-custom');
      p.custom.forEach((study,i)=>{
        const line = node('li','chp-row'); const label = definition(study.id).lbl(study.p);
        const b = btn('chp-pill',tr('remove'),()=>update({custom:p.custom.filter((_,j)=>i!==j)},'.chp-add'));
        b.setAttribute('aria-label',tr('remove')+' '+label); line.append(node('span','',label),b); list.append(line);
      });
      indicators.append(list);
    }
    const overlays = card('overlays'), hints = {extended:'extHint',previous:'onlyDay',cost:'costHint',trades:'held'};
    for (const k of toggles) {
      const b = toggle(tr(k),p[k],on=>update({[k]:on},`[data-overlay="${k}"]`),hints[k]?tr(hints[k]):null);
      b.dataset.overlay = k; overlays.append(b);
    }
    if (scope==='small') overlays.append(node('p','chp-muted chp-caption',tr('scaleHint')));
    else overlays.append(hrow('scale',segmented('chp-segment chp-scale',tr('scale'),['linear','log'].map(v=>[v,tr(v)]),p.scale,v=>update({scale:v},`.chp-scale [data-option="${v}"]`))));
    const reset = btn('chp-pill chp-reset',tr('reset'),()=>{
      try { save(scope,null); } catch (_) { options.toast(tr('storage')); return; }
      render(host,options,scope); host.querySelector('.chp-reset').focus({preventScroll:true}); options.toast(tr(scope==='small'?'resetSmall':'resetLarge'));
    });
    section.append(title,tabs,caption,opening,indicators,overlays,reset); host.replaceChildren(section);
  }
  // Older EMA/SMA controls also apply to tiny sparklines. Keep them as-is there,
  // but let an explicit Small setting win on interactive charts for the same period.
  function useLegacyMA(prefs,kind,period){
    if(!prefs)return true;
    const id=kind==='EMA'?'xema':'xsma';
    const item=common.find(([, ,type,p])=>type===id&&p.n===period);
    return !(item&&Object.hasOwn(prefs.explicitEnabled,item[0]))&&!prefs.custom.some(s=>s.id===id&&s.p.n===period);
  }
  function inheritedMA(sma,ema){
    return Object.fromEntries(common.filter(([, ,type])=>type==='xsma'||type==='xema').map(([key,,type,p])=>[key,(type==='xsma'?sma:ema).some(c=>c.enabled&&c.period===p.n)]));
  }
  window.ChartPrefs = {tr,read,studies,render,useLegacyMA,inheritedMA, setCatalog:defs=>{catalog=defs;}, has:(scope,k)=>Object.hasOwn(raw(scope),k)};
})();
