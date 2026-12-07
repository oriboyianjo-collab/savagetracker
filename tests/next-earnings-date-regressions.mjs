import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const i=html.indexOf('function detFmtDate(v){');assert.ok(i>=0);
const line=html.slice(i,html.indexOf('\n',i));
const sb={DET_DASH:'--'};vm.runInNewContext(line+';this.f=detFmtDate;',sb);
const f=sb.f;
const cases=[['01/27/2027(est)','27.01.2027'],['03/02/2027 (EST)','02.03.2027'],['12/09/2026','09.12.2026'],['  02/23/2027(Est) ','23.02.2027'],['','--'],[null,'--'],[undefined,'--'],['N/A','--'],['2027-01-27','--'],['01/27/2027(estimate)','--']];
for(const [a,b] of cases){assert.equal(f(a),b,JSON.stringify(a));}
console.log('PASS detFmtDate',cases.length,'cases');
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=391);
console.log('PASS sw.js v391');
