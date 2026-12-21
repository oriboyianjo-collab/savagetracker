import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('index.html');
const between=(start,end)=>{const a=html.indexOf(start),b=html.indexOf(end,a+start.length);assert.ok(a>=0&&b>a);return html.slice(a,b);};
const esc=html.match(/^function esc\(s\).*$/m)[0];
const ctx=vm.createContext({fnText:en=>en,fnLang:()=> 'en',localStorage:{getItem:()=> '["saved-story"]'}});
vm.runInContext(esc+'\n'+between('const FN_SAVED_KEY=', '// Editorial must')+
  between('const fnArticleKey=', 'function fnPair(')+between('let fnSavedOnly=', 'function fnRenderSavedToggle(')+
  between('const fnSearchText=','function fnMatches('),ctx);
const h=text=>`<h2 class="fn-subhead">${text}</h2>`;

assert.equal(ctx.fnBody('Opening\n## **Advertising** & <em>capex</em>\r\n## Next\n\nClose','advertising'),
  `<p>Opening</p>${h('<strong><mark>Advertising</mark></strong> &amp; &lt;em&gt;capex&lt;/em&gt;')}${h('Next')}<p>Close</p>`);
assert.equal(ctx.fnBody('##\tפרסום **חשוב**\nמסקנה','חשוב'),`${h('פרסום <strong><mark>חשוב</mark></strong>')}<p>מסקנה</p>`);
assert.equal(ctx.fnBody('## **A & B**',''),h('<strong>A &amp; B</strong>'));
assert.equal(ctx.fnBody('## <img src=x onerror=alert(1)>','img'),h('&lt;<mark>img</mark> src=x onerror=alert(1)&gt;'));
assert.equal(ctx.fnBody('Inline ## stays\n### Other markdown\n##\n##No space',''),'<p>Inline ## stays ### Other markdown ## ##No space</p>');
assert.equal(ctx.fnBody('- **List**\n- A <tag>\n\n> Quote\n\nA normal **paragraph**',''),
  '<ul><li><strong>List</strong></li><li>A &lt;tag&gt;</li></ul><blockquote>Quote</blockquote><p>A normal <strong>paragraph</strong></p>');
assert.equal(ctx.fnBody(['A **normal** paragraph','## First\n## **Second**\nContinued\nnext line','- Remains a paragraph','> Still a paragraph',' ## Third  '],'second'),
  `<p>A <strong>normal</strong> paragraph</p>${h('First')}${h('<strong><mark>Second</mark></strong>')}<p>Continued\nnext line</p><p>- Remains a paragraph</p><p>&gt; Still a paragraph</p>${h('Third')}`);

const item={id:'test-en',title:'A plain title',category:'Company Review',summary:'## Advertising <b>today</b>\n ## More\nInline ## remains',
  lang:'en',dir:'ltr',ticker:'META',time:'08:00',stamp:new Date('2026-12-18T00:00:00Z'),date:'2026-12-18',readMinutes:4};
for(const lead of [false,true]){
  const card=ctx.fnEntry(item,lead,'advertising');
  assert.match(card,/<p class="fn-summary"><mark>Advertising<\/mark> &lt;b&gt;today&lt;\/b&gt;\nMore\nInline ## remains<\/p>/);
  assert.doesNotMatch(card,/class="fn-subhead"|## Advertising|## More/);
  assert.match(card, /data-fn-save="test-en" aria-pressed="false" aria-label="Bookmark: A plain title"/);
  for(const lang of ['en','he']){
    const saved=ctx.fnEntry({...item,id:`saved-story-${lang}`,lang,title:'A "title" & more'},lead);
    assert.match(saved, /aria-pressed="true" aria-label="Bookmark: A &quot;title&quot; &amp; more"/);
  }
}
assert.match(html,/\.fn-body \.fn-subhead\{[^}]*color:var\(--fn-head\);[^}]*font-size:17px;[^}]*font-weight:700;[^}]*line-height:1.35;[^}]*margin-block:20px 6px/);
const v=html.match(/^const APP_VER = (\d+);$/m)[1];
assert.ok(read('sw.js').includes(`const CACHE = 'portfolio-shell-v${v}';`));
const notes=JSON.parse(read('whatsnew.json'))['v'+v];
for(const lang of ['en','he'])assert.ok(notes[lang].length&&notes[lang].every(t=>[...t].length<=45));
console.log('PASS: string and array headings, Hebrew and English, safe escaping, bold and yellow highlights, unchanged non-heading formats, plain list and lead excerpts, matching release/cache.');
