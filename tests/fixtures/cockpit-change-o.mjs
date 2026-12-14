// Deliberately made-up symbols, dates, quantities and amounts. No real data.
// Change O: hand-edited Cockpit exports. Rows without a Ledger ID are manual rows.
const S='2032-03-';
export const fixture={
  holdings:{SYNAA:6,SYNBB:2,SYNEE:6},
  cash:-110.5,
  manualRows:[{row:13,symbol:'SYNAA',net:24},{row:14,symbol:'SYNBB',net:1.5}],
  removedOriginals:1,
  splitNoteRow:10,
};
export function workbook(X,{auditNet=-136,auditCount=6,extraManual=false,blankIdCol=false,noIdCol=false}={}){
  const header=['Date','Account','Transaction type','Symbol','Description','Quantity','Execution price','Fees','Net amount','Currency','Ledger ID'];
  let id=0;
  const row=(day,type,sym,desc,qty=null,price=null,fee=null,net=0,ledger=true)=>[S+day,null,type,sym,desc,qty,price,fee,net,'USD',ledger&&!blankIdCol?String(++id):''];
  const table=[['CockpitAI'],['Transactions export 2.0.0'],[],[],[],[],header,
    row('02','Buy','SYNAA','Synthetic Alpha Co',10,5,0,-50),
    row('03','Buy','SYNBB','Synthetic Beta Co',8,10,0,-80),
    row('04','Reverse split','SYNBB','Synthetic Beta Co — 8 SYNCC → 2 SYNCC',2),
    row('05','Buy','SYNDD','Synthetic Delta Co',6,1,0,-6),
    row('06','Name change','SYNEE','Synthetic Delta Co — 6 SYNDD → 6 SYNEE',6)];
  if(extraManual)table.push(row('07','Fee',null,'Fee',null,null,null,-2,false));
  table.push(
    row('07','Sell','SYNAA','Synthetic Alpha Co',-4,6,0,24,false),
    row('08','Dividend','SYNBB','Synthetic Beta Co',null,null,null,1.5,false));
  if(noIdCol)for(const r of table.slice(6))r.pop();
  const audit=[['CockpitAI'],['Excluded record — reason','Date','Symbol','Ledger ID','Transaction'],
    ['Exported (Transactions sheet)',auditCount,null,null,null],
    ['Net amount of the exported rows',auditNet,null,null,null]];
  const w=X.utils.book_new();for(const [n,a] of [['Transactions',table],['Audit',audit],['About',[['Export','Transactions export 2.0.0']]]])X.utils.book_append_sheet(w,X.utils.aoa_to_sheet(a),n);
  return Buffer.from(X.write(w,{bookType:'xlsx',type:'array'}));
}
