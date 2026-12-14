const S='2030-01-';
export const fixture={openingCash:250,holdings:{REN:2,SPIN:3,'123456789':4},cash:369.499998};
export function workbook(X,{blankNames=false}={}){
  const header=['Date','Account','Transaction type','Symbol','Description','Quantity','Execution price','Fees','Net amount','Currency','Ledger ID'];
  const row=(day,type,sym,desc,qty=null,price=null,fee=null,net=0)=>[S+day,null,type,sym,desc,qty,price,fee,net,'USD',String(++id)];let id=0;
  const table=[['CockpitAI'],['Transactions export 2.0.0'],[],[],[],[],header,
    row('02','Sell','OLD','Example Optical Systems',-1,20,0,20),
    row('03','Stock split','OLD','Example Optical Systems — 2-for-1 split',6),
    row('04','Reverse split','OLD','Example Optical Systems — 6 OLD → 1.333 OLD',1.333333),
    row('04','Sell (cash in lieu)','OLD','Example Optical Systems',-.333333,6,0,1.999998),
    row('05','Mandatory exchange','NEW','Example Optical Systems — 1 OLD → 2 NEW',2),
    row('06','Name change','MID','Example Optical Systems — 2 NEW → 3 MID',3),
    row('07','Merger','ALT','Example Optical Systems — 3 MID → 4 ALT',4),
    row('08','Cost-basis adjustment (wash sale)','ALT','Example Optical Systems — cost basis +2.75 (wash sale)'),
    row('09','Transfer (between account types)','ALT','Example Optical Systems — moved between account types',4),
    row('10','Spin-off','SPIN','Example Spinoff Holdings — 3 received in a spin-off',3),
    row('10','Cash in lieu','SPIN','Example Spinoff Holdings',null,null,null,2.5),
    row('11','Sell','REN','Example Optical Systems',-2,15,0,30),
    row('12','Buy','123456789','Example Identifier Co',4,2,0,-8),
    row('13','Deposit',null,'Deposit',null,null,null,75),
    row('14','Fee (margin interest)',null,'Fee',null,null,1,-1),
    row('15','Dividend adjustment','SPIN','Adjustment',null,null,null,-1)];
  if(blankNames)table.push(row('16','Buy','BLANKA','',1,5,0,-5),row('16','Buy','BLANKB','   ',5,5,0,-25),row('17','Sell','BLANKA','',-3,5,0,15));
  const audit=[['CockpitAI'],['Excluded record — reason','Date','Symbol','Ledger ID','Transaction'],
    ['opening balance (synthetic starting position or cash)','2030-01-01',null,'a','Opening balance'],
    ['opening balance (synthetic starting position or cash)','2030-01-01','OLD','b','Opening balance'],
    ['opening balance (synthetic starting position or cash)','2030-01-01','OLD','c','Opening balance'],
    ['voided (kept for audit, never replayed)','2030-01-01','DUMMY','d','Opening balance']];
  const w=X.utils.book_new();for(const [n,a] of [['Transactions',table],['Audit',audit],['About',[['Export','Transactions export 2.0.0']]]])X.utils.book_append_sheet(w,X.utils.aoa_to_sheet(a),n);
  return Buffer.from(X.write(w,{bookType:'xlsx',type:'array'}));
}

// Deliberately made-up symbols, dates and quantities. Includes a physical blank row.
export function splitWorkbook(X,{invalid=false}={}){
  const header=['Date','Transaction type','Symbol','Description','Quantity','Execution price','Fees','Net amount','Currency','Ledger ID'];
  let id=0;
  const row=(day,type,symbol,description,qty,px=null,net=0)=>[`2031-02-${day}`,type,symbol,description,qty,px,0,net,'USD',String(++id)];
  const rows=[header,
    row('03','Buy','SYNFOR','',40,10,-400),
    row('03','Buy','SYNFOR','',20,11,-220),
    [],
    row('04','Stock split','SYNFOR','Synthetic Company 3-for-2 split',null),
    row('05','Buy','SYNREV','',50,7,-350),
    row('05','Buy','SYNREV','',14,6,-84),
    row('06','Reverse split','SYNREV','Synthetic Reverse — 64 SYNREV → 9.143 SYNREV',9.142857),
    row('06','Sell (cash in lieu)','SYNREV','',-.142857,5,.714285),
    row('07','Sell','SYNREV','',-3,20,60),
    row('08','Merger','SYNCNV','Synthetic Merge — 6 SYNREV → 3 SYNCNV',3),
    row('09','Stock split','SYNOPEN','Synthetic Opening 2-for-1 split',null),
    row('10','Sell','SYNOPEN','',-7.123456,9,64.111104)];
  if(invalid)rows.push(row('11','Sell','SYNFOR','',-91.000123,10,910.00123));
  const audit=[['Excluded record — reason','Date','Symbol'],['opening balance','2031-02-02','SYNOPEN']];
  const w=X.utils.book_new();for(const [n,a] of [['Transactions',rows],['Audit',audit]])X.utils.book_append_sheet(w,X.utils.aoa_to_sheet(a),n);
  return Buffer.from(X.write(w,{bookType:'xlsx',type:'array'}));
}
