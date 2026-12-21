// Bounded coverage for heavily traded Direxion and ProShares US ETFs. Never use exchange quotes as NAV.
const SERIES = {
  Direxion: 'SOXL SOXS SPXL SPXS TNA TZA LABU LABD FAS FAZ TECL TECS NUGT DUST TMF TMV'.split(' '),
  ProShares: 'TQQQ SQQQ UPRO SPXU QLD QID SSO SDS PSQ SH UVXY SVXY'.split(' ')
};
const urls = {
  Direxion: t => `https://www.direxion.com/holdings/${t}.csv`,
  ProShares: t => `https://accounts.profunds.com/etfdata/ByFund/${t}-historical_nav.csv`
};
const usd = s => /^-?\d+(?:\.\d+)?$/.test(s) && Number.isFinite(Number(s)) ? Number(s) : null;
function csvLine(line){
  const out=[];
  const re=/(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))(?=,|$)/gy;
  let end=0;
  for(let m;(m=re.exec(line));){ out.push(m[1]?.replace(/""/g,'"')??m[2]); end=re.lastIndex; if(end===line.length)break; }
  return end===line.length?out:[];
}
function reportDate(s, today){
  const m=/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/.exec(s);
  if(!m)return null;
  const d=`${m[3]}-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}`, ts=Date.parse(d+'T00:00:00Z');
  return Number.isFinite(ts)&&new Date(ts).toISOString().slice(0,10)===d&&d<=today ? d : null;
}
const DX_HEAD='TradeDate,AccountTicker,StockTicker,SecurityDescription,Shares,Price,MarketValue,Cusip,HoldingsPercent';
function parseDirexion(text,t,today){
  const lines=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/), i=lines.findIndex(l=>csvLine(l).join(',')===DX_HEAD);
  if(i<3||!/^Direxion\b.*\b(?:ETF|Shares)$/i.test(lines[0])||lines[1]!==t||!/^Shares Outstanding:\s*[1-9]\d*$/.test(lines[2]))return null;
  let asOf; const ratios=[], seen=new Set();
  for(const l of lines.slice(i+1)){
    if(!l.trim())continue;
    const r=csvLine(l), d=reportDate(r[0]?.replace(/ 12:00:00 AM$/,''),today);
    if(r.length!==9||r[1]!==t||!d||(asOf&&d!==asOf))return null;
    asOf=d;
    const value=usd(r[6]), weight=usd(r[8]);
    // Use sizeable positive rows with a fixed-point weight. Do not sum a leveraged fund's holdings or use derivative notionals.
    if(value>0&&weight>=.1&&weight<=100&&/^\d+\.\d{6,}$/.test(r[8])&&/^[\dA-Z]{9}$/.test(r[7])&&!/\b(?:swap|futures?|forward|option|notional)\b/i.test(r[3])){
      if(!seen.has(r[7]))ratios.push(value/(weight/100));
      seen.add(r[7]);
    }
  }
  if(ratios.length<2)return null;
  ratios.sort((a,b)=>a-b);
  const v=ratios[ratios.length>>1];
  if(!Number.isFinite(v)||v<=0||ratios.at(-1)-ratios[0]>v*.0001)return null;
  return {v:Math.round(v),asOf,issuer:'Direxion',src:urls.Direxion(t),currency:'USD',method:'issuer-weight-implied'};
}
const PS_HEAD='Date,ProShares Name,Ticker,NAV,Prior NAV,NAV Change (%),NAV Change ($),Shares Outstanding (000),Assets Under Management';
function parseProShares(text,t,today){
  const [head,...rows]=text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  if(csvLine(head).join(',')!==PS_HEAD)return null;
  let newest=null;
  for(const line of rows){
    const r=csvLine(line), d=reportDate(r[0],today), v=usd(r[8]);
    if(r.length!==9||r[2]!==t||!/^ProShares\b/i.test(r[1])||!d||!(v>0))continue;
    if(newest?.asOf===d&&newest.v!==v)return null;
    if(!newest||d>newest.asOf)newest={v,asOf:d};
  }
  return newest&&{...newest,issuer:'ProShares',src:urls.ProShares(t),currency:'USD'};
}
async function extraNetAssets(get, etfs, prior, log, today=new Date().toISOString().slice(0,10)){
  const names=new Map(etfs.filter(x=>x?.[2]===1).map(([ticker,name])=>[ticker,name]));
  const out={};
  for(const [issuer,tickers] of Object.entries(SERIES)){
    const parser=issuer==='Direxion'?parseDirexion:parseProShares;
    const todo=tickers.filter(t=>new RegExp(`^${issuer}\\b`,'i').test(names.get(t)||'')&&
      (issuer!=='Direxion'||!prior[t]||prior[t].method==='issuer-weight-implied'));
    let i=0, stop=false;
    await Promise.all(Array.from({length:3},async()=>{
      while(i<todo.length&&!stop){
        const t=todo[i++];
        try{
          const r=parser(await get(urls[issuer](t),12000),t,today);
          if(r&&(!prior[t]?.asOf||r.asOf>=prior[t].asOf))out[t]=r;
        }catch(e){ if(/HTTP (403|429)\b/.test(e.message))stop=true; }
      }
    }));
    log('NA   '+issuer,Object.keys(out).filter(t=>out[t].issuer===issuer).length+'/'+todo.length,stop?'stopped on source access response':'');
  }
  return out;
}
module.exports={parseDirexion,parseProShares,extraNetAssets};
