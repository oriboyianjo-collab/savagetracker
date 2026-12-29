/* SavageCharts: our own canvas chart engine. No external code.
   Stage 3: drop-in for the createChart API subset the tracker uses (stock cards, expanded chart, portfolio charts).
   Exposes window.SavageCharts, and window.LightweightCharts as an alias when the CDN library is not loaded. */
(function(g){
'use strict';
const DPR=()=>Math.min(window.devicePixelRatio||1,3);
const T=(t)=>typeof t==='number'?t:typeof t==='string'?Date.parse(t)/1000:t&&t.year?Date.UTC(t.year,t.month-1,t.day)/1000:0;
const SC_COLORS={up:'#34d399',down:'#f87171'};
const lum=(c)=>{const m=/^#([0-9a-f]{6})$/i.exec(c||'');if(!m)return 1;const n=parseInt(m[1],16);return (0.299*(n>>16)+0.587*((n>>8)&255)+0.114*(n&255))/255;};
const HEB=/[֐-׿]/;
const KIND={candle:'Candlestick',line:'Line',area:'Area',hist:'Histogram',bar:'Bar'};
const hasV=(k,d)=>d!=null&&(k==='candle'||k==='bar'?Number.isFinite(d.close)&&Number.isFinite(d.open)&&Number.isFinite(d.high)&&Number.isFinite(d.low):Number.isFinite(d.value));
function niceStep(range,n){const r=range/Math.max(n,1),p=Math.pow(10,Math.floor(Math.log10(r||1))),m=r/p;return (m<1.5?1:m<3?2:m<7?5:10)*p;}
const fmtVol=v=>{const a=Math.abs(v);return a>=1e9?(v/1e9).toFixed(1)+'B':a>=1e6?(v/1e6).toFixed(1)+'M':a>=1e3?(v/1e3).toFixed(1)+'K':String(Math.round(v*100)/100);};
function createChart(el,o){
  o=o||{};const lay=o.layout||{};
  const opt={bg:(lay.background&&lay.background.color)||'#ffffff',text:lay.textColor||'#5b6472',font:lay.fontFamily||'system-ui,Roboto,Arial',fs:lay.fontSize||11,
    grid:(o.grid&&o.grid.horzLines&&o.grid.horzLines.color)||'#eef0f3',gridH:!(o.grid&&o.grid.horzLines&&o.grid.horzLines.visible===false),gridV:!!(o.grid&&o.grid.vertLines&&o.grid.vertLines.visible!==false&&o.grid.vertLines.color),
    gridVc:(o.grid&&o.grid.vertLines&&o.grid.vertLines.color)||'#f3f4f6',priceVisible:!(o.rightPriceScale&&o.rightPriceScale.visible===false),
    fixL:!!(o.timeScale&&o.timeScale.fixLeftEdge),fixR:!!(o.timeScale&&o.timeScale.fixRightEdge),timeVisible:!(o.timeScale&&o.timeScale.timeVisible===false),secondsVisible:!!(o.timeScale&&o.timeScale.secondsVisible),minBS:(o.timeScale&&o.timeScale.minBarSpacing)||0,rightOffset:(o.timeScale&&o.timeScale.rightOffset!==undefined)?o.timeScale.rightOffset:3,border:!(o.timeScale&&o.timeScale.borderVisible===false),pBorder:!(o.rightPriceScale&&o.rightPriceScale.borderVisible===false),priceMode:o.rightPriceScale?.mode===1?1:0,minW:(o.rightPriceScale&&o.rightPriceScale.minimumWidth)||54,scroll:o.handleScroll!==false,scale:o.handleScale!==false,legend:!!o.legend,fmt:(o.localization&&o.localization.priceFormatter)||null,locale:(o.localization&&o.localization.locale)||'en'};
  const root=document.createElement('div');root.className='sc-chart tv-lightweight-charts';root.style.cssText='position:relative;width:100%;height:100%;overflow:hidden;touch-action:pan-y;user-select:none';
  const cv=document.createElement('canvas');cv.style.cssText='position:absolute;inset:0;width:100%;height:100%;display:block';root.appendChild(cv);el.appendChild(root);
  const ctx=cv.getContext('2d');
  // Bidi is left to the browser: Hebrew strings are drawn with direction rtl, everything else ltr; numbers and labels are separate calls.
  const tx=(str,x,y,align)=>{ctx.direction=HEB.test(str)?'rtl':'ltr';ctx.textAlign=align;ctx.fillText(str,x,y);ctx.direction='ltr';};
  const tw=(str)=>{ctx.direction=HEB.test(str)?'rtl':'ltr';const w=ctx.measureText(str).width;ctx.direction='ltr';return w;};
  let W=0,H=0,times=[],series=[],range=null,cross=null,listeners=[],raf=0,drag=null,destroyed=false;
  const crossListeners=[];const fireCross=p=>{for(const f of crossListeners){try{f(p)}catch(e){}}};
  let PWv=54;const PW=()=>opt.priceVisible?PWv:0,AH=22;
  // CHANGE T: opt in with a 'vol' histogram. Charts without it keep the original drawing path.
  let volumeBand=null;
  let axisMarkers=[];   /* CHANGE V: E/D axis markers; an empty list keeps the exact CHANGE T path */
  const bandOn=()=>volumeBand&&volumeBand.data.length&&volumeBand.margins;
  const priceHeight=h=>bandOn()?h*volumeBand.margins.top:h;
  const marginsFor=s=>bandOn()&&s.scaleId==='right'?{top:(s.margins?.top??.1),bottom:volumeBand.o.volumePane.priceBottom}:s.margins||{top:.1,bottom:.08};
  const lblBg=()=>lum(opt.bg)<.5?'#334766':'#1f2633',lblTx=()=>lum(opt.bg)<.5?'#e6ebf2':'#ffffff',xhair=()=>lum(opt.bg)<.5?'rgba(170,180,195,.55)':'rgba(91,100,114,.55)';
  const plotW=()=>Math.max(W-PW(),1),plotH=()=>Math.max(H-AH,1);
  function rebuild(){const s=new Set();series.forEach(x=>x.data.forEach(d=>s.add(T(d.time))));times=[...s].sort((a,b)=>a-b);const m=new Map(times.map((t,i)=>[t,i]));series.forEach(x=>x.idx=x.data.map(d=>m.get(T(d.time))));
    if(!range&&times.length)range={from:0,to:times.length-1+opt.rightOffset};draw();}
  const bw=()=>plotW()/Math.max(range.to-range.from+1,1);
  function minSpace(){if(range&&opt.minBS>0){const maxSpan=plotW()/opt.minBS-1;if(range.to-range.from>maxSpan)range.from=range.to-maxSpan;}}
  const xOf=i=>(i-range.from+.5)*bw(), iOfX=x=>x/bw()+range.from-.5;
  function clampRange(){if(!times.length)return;minSpace();const span=range.to-range.from;if(opt.fixL&&range.from<0){range.from=0;range.to=span;}if(opt.fixR&&range.to>times.length-1){range.to=times.length-1;range.from=Math.min(range.from,range.to-span);if(opt.fixL&&range.from<0)range.from=0;}}
  function fmtFor(s){if(s&&s.o&&s.o.priceFormat&&s.o.priceFormat.type==='volume')return fmtVol;
    return v=>opt.fmt?opt.fmt(v):(Math.abs(v)>=1000?v.toLocaleString(opt.locale,{maximumFractionDigits:0}):v.toFixed(Math.abs(v)<10?2:1));}
  function fmtT(t,crosshair=false){const d=new Date(t*1000);const sp=times.length>1?(times[times.length-1]-times[0])/times.length:86400;
    const intraday=sp<80000&&opt.timeVisible;
    const clock=()=>d.toLocaleTimeString('en-GB',opt.secondsVisible?{hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'UTC'}:{hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
    if(intraday&&!crosshair)return clock();
    const date=d.toLocaleDateString('en-US',{day:'numeric',month:'short',...(crosshair?{year:'numeric'}:{}),timeZone:'UTC'});
    return intraday?date+' '+clock():date;}
  const monthYear=new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'});
  function visibleYearMode(){
    const first=times[Math.max(0,Math.ceil(range.from))],last=times[Math.min(times.length-1,Math.floor(range.to))];
    if(first===undefined||last===undefined)return 0;
    const days=(last-first)/86400;
    // Use the on-screen span, not candle interval or the amount of history loaded.
    return days>=4*365?2:days>=365?1:0;
  }
  function vis(s){const a=Math.max(0,Math.floor(range.from)),b=Math.min(times.length-1,Math.ceil(range.to));const out=[];for(let k=0;k<s.idx.length;k++){const i=s.idx[k];if(i>=a&&i<=b)out.push(k);}return out;}
  function visibleBandBars(s){
    const half=Math.max(1,Math.min(bw()*.72,16))/2,w=plotW();
    return vis(s).filter(k=>{const x=xOf(s.idx[k]);return x+half>=0&&x-half<=w;});
  }
  function scaleOf(s){ // autoscale: price scale shared by non-overlay series
    if(s===volumeBand&&bandOn()){
      const bars=visibleBandBars(s),barMax=bars.reduce((max,k)=>Math.max(max,s.data[k].value||0),0);
      let hi=barMax;
      if(s.o.volumePane&&s.o.volumePane.maLine)hi=bars.reduce((max,k)=>{const m=s.data[k].ma;return Number.isFinite(m)&&m>max?m:max;},hi);   /* CHANGE V: the volume MA line is never clipped */
      return {lo:0,hi:hi||1,volumeMax:barMax};
    }
    let group=series.filter(x=>x.scaleId===s.scaleId);let lo=Infinity,hi=-Infinity;
    if(s.scaleId==='right'){const price=group.filter(x=>!isMaOverlay(x));if(price.length&&price.length<group.length)group=price;}   /* CHANGE I: EMA/SMA overlay lines never widen the main right price scale; they are clipped at the plot edge */
    group.forEach(x=>{vis(x).forEach(k=>{const d=x.data[k];if(!hasV(x.kind,d))return;const vals=x.kind==='candle'||x.kind==='bar'?[d.low,d.high]:[d.value];vals.forEach(v=>{if(v<lo)lo=v;if(v>hi)hi=v;});});});   /* v0.3.1: price lines never widen autoscale (lwc 4.2.3 behaviour); an off-range line just pins its axis label to the edge */
    if(group.some(x_hist)&&lo>0)lo=0;
    if(!isFinite(lo)){lo=0;hi=1;}if(hi===lo){hi=lo+1;}
    group.forEach(x=>{const f=x.o&&x.o.autoscaleInfoProvider;if(typeof f==='function'){try{const base=()=>({priceRange:{minValue:lo,maxValue:hi}});const info=f(base);if(info&&info.priceRange&&Number.isFinite(info.priceRange.minValue)&&Number.isFinite(info.priceRange.maxValue)){lo=info.priceRange.minValue;hi=info.priceRange.maxValue;}}catch(e){}}});
    const log=opt.priceMode===1&&s.scaleId==='right'&&lo>0&&hi>0&&!group.some(x_hist);
    if(hi===lo)hi=lo+1;
    // Reserve room for existing below-bar arrows and their text inside the price pane.
    if((bandOn()||axisMarkers.length)&&s.scaleId==='right'){
      const h=plotH(),m=marginsFor(s),bottom=h*(1-m.bottom),span=bottom-h*m.top;
      const lowLimit=priceHeight(h)-(axisMarkers.length?48:28);   /* CHANGE V: a non-empty axis-marker list reserves a dedicated 20px strip at the bottom of the price pane */
      if(span>0&&lowLimit<bottom&&lowLimit>h*m.top){
        const f=(bottom-lowLimit)/span;let low=Infinity;
        group.forEach(x=>{if(!x.markers?.length)return;
          x.markers.forEach(mark=>{if(mark.position==='aboveBar')return;
            const i=times.indexOf(T(mark.time));if(i<range.from-1||i>range.to+1)return;
            const k=x.idx.indexOf(i);if(k<0)return;const d=x.data[k],v=d.low??d.value;
            if(Number.isFinite(v)&&v<low)low=v;
          });
        });
        if(Number.isFinite(low))lo=Math.min(lo,log&&low>0?Math.exp((Math.log(low)-f*Math.log(hi))/(1-f)):(low-f*hi)/(1-f));
        if(axisMarkers.length){
          const floor=priceHeight(h)-20, frac=(bottom-floor)/span;
          if(frac>0&&frac<1){
            const rawLow=group.reduce((min,x)=>vis(x).reduce((v,k)=>{
              const d=x.data[k];return hasV(x.kind,d)?Math.min(v,d.low??d.value):v;
            },min),Infinity);
            if(Number.isFinite(rawLow))lo=Math.min(lo,log&&rawLow>0?Math.exp((Math.log(rawLow)-frac*Math.log(hi))/(1-frac)):(rawLow-frac*hi)/(1-frac));
          }
        }
      }
    }
    const ex=scaleExt[s.scaleId];if(ex){if(ex.hi>hi)hi=ex.hi;if(ex.lo<lo)lo=ex.lo;}   /* v391: main-scale extension so the axis has a label at/above the data max and at/below the data min */
    return {lo,hi,log:log&&lo>0};}
  let scaleExt={};
  const x_hist=s=>s.kind==='hist';
  const isMaOverlay=x=>x.kind==='line'&&!!(x.api&&/^((EMA|SMA) \d+|CMP SPY)$/.test(String(x.api.__ctName||'')));   /* CHANGE I+V: MiniEMA/MiniSMA overlay series and the S&P compare line never widen the main right price scale; they are clipped at the plot edge */
  function yOf(s,v){
    const sc=s._sc||(s._sc=scaleOf(s)),h=plotH(),m=marginsFor(s),top=h*m.top,bot=h*(1-m.bottom);
    const portion=sc.log?(v>0?(Math.log(v)-Math.log(sc.lo))/(Math.log(sc.hi)-Math.log(sc.lo)):-1):(v-sc.lo)/(sc.hi-sc.lo);
    return bot-portion*(bot-top);
  }
  function pOfY(s,y){
    const sc=s._sc||(s._sc=scaleOf(s)),h=plotH(),m=marginsFor(s),top=h*m.top,bot=h*(1-m.bottom),part=(bot-y)/(bot-top);
    return sc.log?Math.exp(Math.log(sc.lo)+part*(Math.log(sc.hi)-Math.log(sc.lo))):sc.lo+part*(sc.hi-sc.lo);
  }
  function logTicks(s,ph){
    const lo=pOfY(s,ph-7),hi=pOfY(s,7);if(!(lo>0&&hi>lo&&Number.isFinite(hi)))return [];
    const n=Math.max(2,Math.floor((ph-14)/48)),a=Math.log10(lo),b=Math.log10(hi),step=niceStep(b-a,n);
    const ticks=[];for(let i=Math.ceil(a/step),end=Math.floor(b/step);i<=end&&ticks.length<30;i++)ticks.push(10**(i*step));return ticks;
  }
  const seriesColor=s=>s.o.color||s.o.lineColor||(s.kind==='candle'||s.kind==='bar'?(s.o.upColor||SC_COLORS.up):'#94a3b8');
  function lastVal(s){for(let k=s.data.length-1;k>=0;k--){const d=s.data[k];if(hasV(s.kind,d))return d.value!==undefined?d.value:d.close;}return null;}
  // CHANGE I: right-axis pills (price-line tags such as Cost, last-value labels). Returns pill centres yc; pill box = [yc-8, yc+8].
  function axisPillsFor(ph){const out=[];if(!opt.priceVisible)return out;
    series.forEach(s=>s.lines.forEach(l=>{if(l.o.axisLabelVisible===false)return;out.push(Math.min(Math.max(yOf(s,l.o.price),8),ph-8));}));
    series.forEach(s=>{if(s.scaleId!=='right'||s.o.lastValueVisible===false)return;const v=lastVal(s);if(v==null)return;out.push(Math.min(Math.max(yOf(s,v),8),ph-8));});
    return out;}
  const pillCoversY=(pills,y)=>{const h2=opt.fs/2;return pills.some(yc=>y+h2>yc-8-2&&y-h2<yc+8+2);};   /* pill box expanded by 2px vs label box [y-fs/2, y+fs/2] */
  function draw(){if(destroyed||!W||!range)return;const d=DPR();
  // CHANGE J: assigning canvas.width/height always clears the bitmap; resize only when the pixel size really changed, otherwise clear in place.
  const cw=Math.floor(W*d),chh=Math.floor(H*d);if(cv.width!==cw)cv.width=cw;if(cv.height!==chh)cv.height=chh;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,W,H);
    ctx.fillStyle=opt.bg;ctx.fillRect(0,0,W,H);ctx.font=opt.fs+'px '+opt.font;
    scaleExt={};series.forEach(s=>s._sc=null);
    const main=series.find(s=>s.scaleId==='right')||series[0];
    const fmtM=fmtFor(main);
    let axTop=null,axBot=null;   // lowest/highest drawn tick values, used for the price-axis width
    let stLock=null;   /* CHANGE I: nice tick step of the CHANGE H scale; kept while padding */
    if(main&&scaleOf(main).log){const ticks=logTicks(main,priceHeight(plotH()));axBot=ticks[0]??null;axTop=ticks.at(-1)??null;}
    else if(main){const ph0=priceHeight(plotH());
      const sid=main.scaleId;
      const setExt=(lo,hi)=>{if(lo===null&&hi===null)delete scaleExt[sid];else scaleExt[sid]={lo:lo===null?Infinity:lo,hi:hi===null?-Infinity:hi};main._sc=null;};
      for(let pass=0;pass<3;pass++){
        const e0=scaleExt[sid];delete scaleExt[sid];main._sc=null;const raw=scaleOf(main);if(e0)scaleExt[sid]=e0;main._sc=null;
        const vTop=pOfY(main,0),vBot=pOfY(main,ph0);const st=niceStep(vTop-vBot,Math.max(ph0/52,2));
        let tH=null,tL=null;
        for(let v=Math.ceil(vBot/st)*st;v<=vTop+st*1e-9;v+=st){const y=yOf(main,v);if(y<7||y>ph0-7)continue;if(tL===null)tL=v;tH=v;}
        axTop=tH;axBot=tL;
        if(sid!=='right')break;
        let ch=false;const nx={lo:Infinity,hi:-Infinity};
        if(tH===null||tH<raw.hi-st*1e-9){nx.hi=Math.ceil(raw.hi/st-1e-9)*st;ch=true;}
        if(tL===null||tL>raw.lo+st*1e-9){nx.lo=Math.floor(raw.lo/st+1e-9)*st;ch=true;}
        if(!ch)break;
        const cur=scaleExt[sid]||{lo:Infinity,hi:-Infinity};scaleExt[sid]={lo:Math.min(cur.lo,nx.lo),hi:Math.max(cur.hi,nx.hi)};
        series.forEach(s=>s._sc=null);
      }
      // CHANGE I: pill-covered ticks are not labeled ticks; pad the failing side until a drawn label exists above max and below min.
      if(sid==='right'&&axisPillsFor(ph0).length){
        const e0=scaleExt[sid];delete scaleExt[sid];main._sc=null;const raw=scaleOf(main);if(e0)scaleExt[sid]=e0;main._sc=null;
        const base=scaleOf(main);const baseSpan=base.hi-base.lo;
        const stBase=niceStep(pOfY(main,0)-pOfY(main,ph0),Math.max(ph0/52,2));
        let padded=false;
        let elo=e0&&isFinite(e0.lo)?e0.lo:null,ehi=e0&&isFinite(e0.hi)?e0.hi:null;
        for(let it=0;it<2000;it++){
          const vTop=pOfY(main,0),vBot=pOfY(main,ph0);let st=niceStep(vTop-vBot,Math.max(ph0/52,2));
          if(padded&&stBase<st)st=stBase;
          const pillsP=axisPillsFor(ph0);
          let tH=null,tL=null;
          for(let v=Math.ceil(vBot/st)*st;v<=vTop+st*1e-9;v+=st){const y=yOf(main,v);if(y<7||y>ph0-7)continue;if(pillCoversY(pillsP,Math.round(y)+.5))continue;if(tL===null)tL=v;tH=v;}
          axTop=tH;axBot=tL;
          const topOk=tH!==null&&tH>=raw.hi-st*1e-9,botOk=tL!==null&&tL<=raw.lo+st*1e-9;
          if(topOk&&botOk)break;
          const cur=scaleOf(main);const d=Math.max((cur.hi-cur.lo)*0.003,1e-12);
          if(!botOk){const n=cur.lo-d;if(base.lo-n>3*baseSpan)break;elo=n;}
          if(!topOk){const n=cur.hi+d;if(n-base.hi>3*baseSpan)break;ehi=n;}
          setExt(elo,ehi);padded=true;
        }
        if(padded)stLock=stBase;
      }}
    if(opt.priceVisible&&main){const sc0=scaleOf(main);const wv=Math.max(ctx.measureText(fmtM(sc0.hi)).width,ctx.measureText(fmtM(sc0.lo)).width,axTop===null?0:ctx.measureText(fmtM(axTop)).width,axBot===null?0:ctx.measureText(fmtM(axBot)).width)+16;const nw=Math.ceil(Math.max(opt.minW,wv));if(nw!==PWv){PWv=nw;series.forEach(s=>s._sc=null);}}
    const pw=plotW(),ph=plotH(),pricePh=priceHeight(ph);
    if(opt.border){ctx.strokeStyle=opt.grid;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,ph+.5);ctx.lineTo(W,ph+.5);ctx.stroke();}
    if(opt.pBorder&&opt.priceVisible){ctx.strokeStyle=opt.grid;ctx.beginPath();ctx.moveTo(pw+.5,0);ctx.lineTo(pw+.5,ph);ctx.stroke();}
    // CHANGE I: axis pills collected before the axis labels are drawn
    const axisPills=axisPillsFor(pricePh);
    const pillCovers=y=>pillCoversY(axisPills,y);
    // grid + price axis
    if(main){
      const vTop=pOfY(main,0),vBot=pOfY(main,pricePh),log=scaleOf(main).log;
      let st=niceStep(vTop-vBot,Math.max(pricePh/52,2));if(stLock!==null&&stLock<st)st=stLock;
      ctx.textAlign='right';ctx.textBaseline='middle';
      function tick(v){const y=Math.round(yOf(main,v))+.5;if(y<7||y>pricePh-7)return;
        if(opt.gridH){ctx.strokeStyle=opt.grid;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(pw,y);ctx.stroke();}
        if(opt.priceVisible&&!pillCovers(y)){ctx.fillStyle=opt.text;ctx.fillText(fmtM(v),W-8,y);}}
      if(log)logTicks(main,pricePh).forEach(tick);
      else for(let v=Math.ceil(vBot/st)*st;v<=vTop+st*1e-9;v+=st)tick(v);
    }
    const crossIndex=cross&&main?Math.round(iOfX(cross.x)):-1;
    let dateTag=null;
    if(times[crossIndex]!==undefined){const text=fmtT(times[crossIndex],true),w=Math.min(pw,tw(text)+14),x=Math.round(xOf(crossIndex))+.5;
      dateTag={text,w,cx:Math.min(Math.max(x,w/2),pw-w/2)};}
    // time axis
    if(times.length){ctx.fillStyle=opt.text;ctx.textAlign='center';ctx.textBaseline='middle';const mode=visibleYearMode();let labelLast='';
      const label=i=>mode===2?String(new Date(times[i]*1000).getUTCFullYear()):mode===1?monthYear.format(times[i]*1000):fmtT(times[i]);
      const tick=(text,x)=>{if(opt.gridV){ctx.strokeStyle=opt.gridVc;ctx.beginPath();ctx.moveTo(Math.round(x)+.5,0);ctx.lineTo(Math.round(x)+.5,ph);ctx.stroke();}if(!dateTag||Math.abs(x-dateTag.cx)>(dateTag.w+tw(text))/2+3)ctx.fillText(text,x,ph+AH/2+1);};
      if(mode===2){
        // CHANGE Q: anchor long-range ticks to UTC year boundaries and leave 12px beyond a year label.
        const first=Math.max(1,Math.ceil(range.from)),end=Math.min(times.length-1,Math.floor(range.to));
        const starts=[];
        let prevYear=new Date(times[first-1]*1000).getUTCFullYear();
        for(let i=first;i<=end;i++){
          const year=new Date(times[i]*1000).getUTCFullYear();
          if(year!==prevYear)starts.push({year,x:xOf(i)});
          prevYear=year;
        }
        const minGap=tw('0000')+12;
        for(const step of [1,2,5,10]){
          const kept=starts.filter(({year})=>year%step===0);
          if(!kept.length||kept.some(({year,x},i)=>i>0&&(year-kept[i-1].year!==step||x-kept[i-1].x<minGap)))continue;
          for(const {year,x} of kept){
            const text=String(year),edge=tw(text)/2+4;
            if(x<edge||x>pw-edge)continue;
            labelLast=text;tick(text,x);
          }
          break;
        }
      }else{
        const every=Math.max(1,Math.ceil(90/bw()));let last=-1e9;
        for(let i=Math.max(0,Math.ceil(range.from));i<=Math.min(times.length-1,range.to);i++){
          if(i%every)continue;const x=xOf(i);if(x-last<80)continue;const text=label(i),edge=mode?Math.max(24,tw(text)/2+4):24;
          if(x<edge||x>pw-edge||(mode&&text===labelLast))continue;
          last=x;labelLast=text;tick(text,x);
        }
      }
      // A very narrow plot can lose every regular tick to edge clipping.
      if(mode&&!labelLast){const i=Math.round(iOfX(pw/2));if(times[i]!==undefined){const text=label(i),edge=tw(text)/2+4,x=xOf(i);if(x>=edge&&x<=pw-edge)tick(text,x);}}
    }
    ctx.save();ctx.beginPath();ctx.rect(0,0,pw,pricePh);ctx.clip();
    // Existing study primitives draw into the same clipped price pane.
    const target={useMediaCoordinateSpace:fn=>fn({context:ctx,mediaSize:{width:pw,height:pricePh}})};
    series.forEach(s=>{
      for(const primitive of s.primitives||[])for(const view of primitive.paneViews?.()||[])view.renderer?.()?.draw?.(target);
      if(!bandOn()||s!==volumeBand)drawSeries(s);
    });
    ctx.restore();
    if(bandOn()){
      ctx.save();ctx.beginPath();ctx.rect(0,pricePh,pw,ph-pricePh);ctx.clip();drawSeries(volumeBand);
      const ml=volumeBand.o.volumePane&&volumeBand.o.volumePane.maLine;
      if(ml){   /* CHANGE V: volume MA polyline over the bars, broken at nulls */
        ctx.strokeStyle=ml.color||'#e2e8f0';ctx.lineWidth=ml.width||1;ctx.lineJoin='round';ctx.beginPath();let started=false;
        visibleBandBars(volumeBand).forEach(k=>{const m=volumeBand.data[k].ma;if(!Number.isFinite(m)){started=false;return;}const x=xOf(volumeBand.idx[k]),y=Math.max(pricePh+ctx.lineWidth/2,Math.min(ph-ctx.lineWidth/2,yOf(volumeBand,m)));if(started)ctx.lineTo(x,y);else{ctx.moveTo(x,y);started=true;}});
        ctx.stroke();}
      ctx.restore();
      const lineY=Math.round(pricePh)+.5;ctx.strokeStyle=opt.grid;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,lineY);ctx.lineTo(W,lineY);ctx.stroke();
      const max=volumeBand._sc?.volumeMax;
      if(opt.priceVisible&&volumeBand.o.volumePane.showMax&&max>0){ctx.fillStyle=opt.text;ctx.textBaseline='middle';tx(volumeBand.o.volumePane.formatMax(max),W-8,pricePh+9,'right');}
    }
    // price lines
    series.forEach(s=>s.lines.forEach(l=>{const y0=yOf(s,l.o.price),y=Math.round(y0)+.5;if(y>=0&&y<=pricePh){ctx.strokeStyle=l.o.color||'#8b93a1';ctx.lineWidth=l.o.lineWidth||1;ctx.setLineDash(l.o.lineStyle===2?[5,4]:l.o.lineStyle===1?[2,3]:[]);ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(pw,y);ctx.stroke();ctx.setLineDash([]);}
      if(l.o.axisLabelVisible!==false&&opt.priceVisible){const yc=Math.min(Math.max(y0,8),pricePh-8);const num=fmtFor(s)(l.o.price),title=l.o.title?String(l.o.title):'',nw=tw(num),lw=title?tw(title)+8:0,bw2=Math.max(PW()-1,nw+lw+12);ctx.fillStyle=l.o.color||'#8b93a1';ctx.fillRect(W-bw2-1,yc-8,bw2,16);ctx.fillStyle='#fff';tx(num,W-6,yc,'right');if(title)tx(title,W-6-nw-8,yc,'right');}}));
    // last-value labels (lwc default: on for series on the right scale)
    if(opt.priceVisible)series.forEach(s=>{if(s.scaleId!=='right'||s.o.lastValueVisible===false)return;const v=lastVal(s);if(v==null)return;let y=yOf(s,v);if(y<8)y=8;if(y>pricePh-8)y=pricePh-8;const t=fmtFor(s)(v),nw=tw(t)+12,bw2=Math.max(PW()-1,nw);ctx.fillStyle=seriesColor(s);ctx.fillRect(W-bw2-1,y-8,bw2,16);ctx.fillStyle='#fff';tx(t,W-6,y,'right');});
    if(axisMarkers.length){   /* CHANGE V: E/D markers, one 14x14 rounded chip per event, centred in the reserved strip; +16px per extra event on the same bar */
      ctx.save();ctx.beginPath();ctx.rect(0,0,pw,pricePh);ctx.clip();
      const groups=new Map();
      axisMarkers.forEach(m=>{const i=times.indexOf(T(m.time));if(i<0||xOf(i)<0||xOf(i)>pw)return;let g=groups.get(i);if(!g)groups.set(i,g=[]);g.push(m);});
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold 9px '+opt.font;
      groups.forEach((g,i)=>{
        // Keep the whole pair readable at the chart edge without changing its 16px spacing.
        const start=Math.max(7,Math.min(xOf(i),pw-7-(g.length-1)*16));
        g.forEach((m,k)=>{const x=start+k*16,y=pricePh-10;
        ctx.fillStyle=m.color||'#8b93a1';ctx.beginPath();if(ctx.roundRect)ctx.roundRect(x-7,y-7,14,14,3);else ctx.rect(x-7,y-7,14,14);ctx.fill();
        ctx.fillStyle='#fff';ctx.fillText(String(m.text||''),x,y);});});
      ctx.restore();ctx.font=opt.fs+'px '+opt.font;
    }
    // crosshair
    if(cross&&main){const x=Math.round(xOf(Math.round(iOfX(cross.x))))+.5,y=cross.y,inPrice=!bandOn()||y<=pricePh;ctx.strokeStyle=xhair();ctx.setLineDash([3,3]);ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,ph);if(inPrice){ctx.moveTo(0,y);ctx.lineTo(pw,y);}ctx.stroke();ctx.setLineDash([]);
      if(opt.priceVisible&&y<=ph&&inPrice){const t=fmtFor(cross.s||main)(pOfY(cross.s||main,y)),tagY=bandOn()?Math.min(y,pricePh-9):y;ctx.fillStyle=lblBg();ctx.fillRect(pw+1,tagY-9,PW()-1,18);ctx.fillStyle=lblTx();ctx.textAlign='center';ctx.fillText(t,pw+PW()/2,tagY);}
      if(dateTag){const {text,w,cx}=dateTag;ctx.fillStyle=lblBg();ctx.fillRect(cx-w/2,ph+2,w,18);ctx.fillStyle=lblTx();ctx.textAlign='center';ctx.fillText(text,cx,ph+12,Math.max(1,w-8));}}
    if(opt.legend){let lx=10;const ly=12;ctx.textAlign='left';ctx.textBaseline='middle';series.forEach(s=>{if(!s.o.title)return;const c=seriesColor(s);ctx.fillStyle=c;if(s.kind==='area'||s.kind==='hist'){ctx.fillRect(lx,ly-5,10,10);}else{ctx.fillRect(lx,ly-1,14,3);}const off=(s.kind==='area'||s.kind==='hist')?15:19;ctx.fillStyle=opt.text;tx(String(s.o.title),lx+off,ly,'left');lx+=off+tw(String(s.o.title))+16;});}
  }
  function drawSeries(s){const ks=s===volumeBand&&bandOn()?visibleBandBars(s):vis(s);if(!ks.length)return;const o=s.o,w=bw(),bwid=Math.max(1,Math.min(w*.72,16));
    if(s.kind==='line'||s.kind==='area'){const lc=o.color||o.lineColor||'#2563eb';
      const runs=[];let cur=[];ks.forEach(k=>{if(hasV(s.kind,s.data[k]))cur.push(k);else if(cur.length){runs.push(cur);cur=[];}});if(cur.length)runs.push(cur);
      runs.forEach(run=>{ctx.beginPath();run.forEach((k,j)=>{const x=xOf(s.idx[k]),y=yOf(s,s.data[k].value);if(j)ctx.lineTo(x,y);else ctx.moveTo(x,y);});
        if(s.kind==='area'){const lastX=xOf(s.idx[run[run.length-1]]),firstX=xOf(s.idx[run[0]]),base=priceHeight(plotH());ctx.save();ctx.lineTo(lastX,base);ctx.lineTo(firstX,base);ctx.closePath();const gr=ctx.createLinearGradient(0,0,0,base);gr.addColorStop(0,o.topColor||lc+'55');gr.addColorStop(1,o.bottomColor||lc+'00');ctx.fillStyle=gr;ctx.fill();ctx.restore();
          ctx.beginPath();run.forEach((k,j)=>{const x=xOf(s.idx[k]),y=yOf(s,s.data[k].value);if(j)ctx.lineTo(x,y);else ctx.moveTo(x,y);});}
        if(o.lineVisible!==false){ctx.strokeStyle=lc;ctx.lineWidth=o.lineWidth||2;ctx.lineJoin='round';ctx.lineCap='round';ctx.setLineDash(o.lineStyle===2?[5,4]:o.lineStyle===1?[2,3]:[]);
          if(!run.some(k=>s.data[k].color))ctx.stroke();
          else run.forEach((k,j)=>{if(!j)return;const p=run[j-1];ctx.strokeStyle=s.data[k].color||lc;ctx.beginPath();ctx.moveTo(xOf(s.idx[p]),yOf(s,s.data[p].value));ctx.lineTo(xOf(s.idx[k]),yOf(s,s.data[k].value));ctx.stroke();});
          ctx.setLineDash([]);}});
      if(o.pointMarkersVisible){ctx.fillStyle=lc;ks.forEach(k=>{if(!hasV(s.kind,s.data[k]))return;ctx.beginPath();ctx.arc(xOf(s.idx[k]),yOf(s,s.data[k].value),o.pointMarkersRadius||2,0,7);ctx.fill();});}}
    else if(s.kind==='hist'){const base=yOf(s,0);ks.forEach(k=>{const d=s.data[k];if(!hasV(s.kind,d)||(s===volumeBand&&d.value===0))return;const x=xOf(s.idx[k]),y=yOf(s,d.value);ctx.fillStyle=d.color||o.color||'#94a3b8';ctx.fillRect(x-bwid/2,Math.min(y,base),bwid,Math.max(1,Math.abs(base-y)));});}
    else{ks.forEach(k=>{const d=s.data[k];if(!hasV(s.kind,d))return;const x=xOf(s.idx[k]),up=d.close>=d.open,c=d.color||(up?(o.upColor||SC_COLORS.up):(o.downColor||SC_COLORS.down));const yo=yOf(s,d.open),yc=yOf(s,d.close),yh=yOf(s,d.high),yl=yOf(s,d.low);
      ctx.strokeStyle=d.wickColor||(up?(o.wickUpColor||c):(o.wickDownColor||c));ctx.lineWidth=1;const xs=Math.round(x)+.5;ctx.beginPath();ctx.moveTo(xs,yh);ctx.lineTo(xs,yl);ctx.stroke();
      if(s.kind==='candle'){ctx.fillStyle=c;const top=Math.min(yo,yc),hh=Math.max(1,Math.abs(yo-yc));ctx.beginPath();if(ctx.roundRect&&bwid>6)ctx.roundRect(x-bwid/2,top,bwid,hh,1.5);else ctx.rect(x-bwid/2,top,bwid,hh);ctx.fill();}
      else{ctx.strokeStyle=c;ctx.beginPath();ctx.moveTo(x-bwid/2,yo);ctx.lineTo(x,yo);ctx.moveTo(x,yc);ctx.lineTo(x+bwid/2,yc);ctx.stroke();}});}
    (s.markers||[]).forEach(m=>{const i=times.indexOf(T(m.time));if(i<0)return;const k=s.idx.indexOf(i);if(k<0)return;const d=s.data[k];if(!hasV(s.kind,d))return;const x=xOf(i),above=m.position==='aboveBar',v=d.high!==undefined?(above?d.high:d.low):d.value,y=yOf(s,v)+(above?-12:12);ctx.fillStyle=m.color||'#2563eb';ctx.beginPath();const up=m.shape==='arrowUp'||!above;ctx.moveTo(x,up?y-6:y+6);ctx.lineTo(x-5,up?y+4:y-4);ctx.lineTo(x+5,up?y+4:y-4);ctx.closePath();ctx.fill();if(m.text){ctx.fillStyle=m.color||'#2563eb';ctx.textAlign='center';ctx.fillText(m.text,x,above?y-14:y+14);}});
  }
  function sched(){if(!raf)raf=requestAnimationFrame(()=>{raf=0;draw();});}
  function fire(){const r=api.timeScale().getVisibleLogicalRange();listeners.forEach(f=>{try{f(r);}catch(e){}});}
  function lowerIdx(arr,l){let lo=0,hi=arr.length;while(lo<hi){const m=(lo+hi)>>1;if(arr[m]<l)lo=m+1;else hi=m;}return lo;}
  function mk(kind){return function(opts){opts=opts||{};const s={kind,o:Object.assign({},opts),data:[],idx:[],lines:[],markers:null,scaleId:opts.priceScaleId===undefined?'right':opts.priceScaleId,margins:null,_sc:null};
    if(s.scaleId===''){s.margins={top:.8,bottom:0};s.scaleId='ov'+series.length;}
    series.push(s);if(kind==='hist'&&s.scaleId==='vol'&&opts.volumePane)volumeBand=s;
    const good=d=>d&&d.time!==undefined;
    const sa={setData(d){s.data=(d||[]).filter(good);rebuild();},
      update(d){if(!good(d))return;const t=T(d.time),n=s.data.length,lastT=n?T(s.data[n-1].time):-Infinity;
        if(n&&lastT===t){s.data[n-1]=d;s._sc=null;sched();return;}
        if(t>lastT){s.data.push(d);
          if(!times.length||t>times[times.length-1]){times.push(t);s.idx.push(times.length-1);if(range&&times.length-1>range.to-opt.rightOffset-1&&Math.abs(range.to-(times.length-2)-opt.rightOffset)<1.5){range={from:range.from+1,to:range.to+1};}}
          else s.idx.push(times.indexOf(t));
          if(!range)range={from:0,to:times.length-1+opt.rightOffset};s._sc=null;sched();return;}
        s.data.push(d);s.data.sort((x,y)=>T(x.time)-T(y.time));rebuild();},
      applyOptions(p){Object.assign(s.o,p);s._sc=null;sched();},
      createPriceLine(p){const l={o:Object.assign({},p)};l.applyOptions=function(q){Object.assign(l.o,q);sched();};l.options=function(){return l.o;};s.lines.push(l);sched();return l;},removePriceLine(l){s.lines=s.lines.filter(x=>x!==l);sched();},
      seriesType(){return KIND[kind];},
      attachPrimitive(p){if(!p)return;(s.primitives??=[]).push(p);p.attached?.({chart:api,series:sa,requestUpdate:sched});sched();},
      setMarkers(m){s.markers=m;sched();},markers(){return s.markers||[];},
      data(){return s.data;},
      dataByIndex(l,dir){l=Math.round(l);const k=lowerIdx(s.idx,l);if(k<s.idx.length&&s.idx[k]===l)return s.data[k];if(dir<0)return k>0?s.data[k-1]:null;if(dir>0)return k<s.idx.length?s.data[k]:null;return null;},
      options(){return s.o;},
      priceFormatter(){return {format:v=>fmtFor(s)(v)};},
      priceToCoordinate(v){return range?yOf(s,v):null;},coordinateToPrice(y){return range?pOfY(s,y):null;},
      priceScale(){return priceScaleApi(s);}};
    s.api=sa;return sa;};}
  function priceScaleApi(s){return {applyOptions(p){if(p){if(p.scaleMargins&&s)s.margins=p.scaleMargins;if(p.mode!==undefined&&(!s||s.scaleId==='right')){opt.priceMode=p.mode===1?1:0;series.forEach(x=>x._sc=null);}if(p.minimumWidth!==undefined)opt.minW=p.minimumWidth;if(p.visible!==undefined)opt.priceVisible=p.visible!==false;if(p.borderVisible!==undefined)opt.pBorder=p.borderVisible!==false;}sched();},width(){return PW();},options(){return {minimumWidth:opt.minW,visible:opt.priceVisible,mode:opt.priceMode};}};}
  function applyTS(p){if(!p)return;if(p.timeVisible!==undefined)opt.timeVisible=!!p.timeVisible;if(p.secondsVisible!==undefined)opt.secondsVisible=!!p.secondsVisible;if(p.fixLeftEdge!==undefined)opt.fixL=!!p.fixLeftEdge;if(p.fixRightEdge!==undefined)opt.fixR=!!p.fixRightEdge;if(p.minBarSpacing!==undefined)opt.minBS=p.minBarSpacing||0;if(p.rightOffset!==undefined)opt.rightOffset=p.rightOffset;if(p.borderVisible!==undefined)opt.border=p.borderVisible!==false;if(range){clampRange();}}
  const api={
    addCandlestickSeries:mk('candle'),addLineSeries:mk('line'),addAreaSeries:mk('area'),addHistogramSeries:mk('hist'),addBarSeries:mk('bar'),
    removeSeries(sa){const i=series.findIndex(x=>x.api===sa);if(i<0)return;if(series[i]===volumeBand)volumeBand=null;series.splice(i,1);rebuild();},
    setAxisMarkers(list){axisMarkers=Array.isArray(list)?list.slice():[];sched();},   /* CHANGE V: [{time,text,color,tip}]; tip is kept for the caller's tooltip, the engine only draws */
    applyOptions(p){if(!p)return;
      if(p.layout){if(p.layout.background&&p.layout.background.color)opt.bg=p.layout.background.color;if(p.layout.textColor)opt.text=p.layout.textColor;if(p.layout.fontSize)opt.fs=p.layout.fontSize;if(p.layout.fontFamily)opt.font=p.layout.fontFamily;}
      if(p.grid){if(p.grid.horzLines){if(p.grid.horzLines.color)opt.grid=p.grid.horzLines.color;if(p.grid.horzLines.visible!==undefined)opt.gridH=p.grid.horzLines.visible!==false;}if(p.grid.vertLines){if(p.grid.vertLines.color)opt.gridVc=p.grid.vertLines.color;if(p.grid.vertLines.visible!==undefined)opt.gridV=p.grid.vertLines.visible!==false;}}
      if(p.localization){if(p.localization.locale)opt.locale=p.localization.locale;if(p.localization.priceFormatter!==undefined)opt.fmt=p.localization.priceFormatter||null;}
      applyTS(p.timeScale);
      if(p.rightPriceScale)priceScaleApi(null).applyOptions(p.rightPriceScale);
      if(p.handleScroll!==undefined)opt.scroll=p.handleScroll!==false&&!(typeof p.handleScroll==='object'&&p.handleScroll.pressedMouseMove===false);
      if(p.handleScale!==undefined)opt.scale=p.handleScale!==false&&!(typeof p.handleScale==='object'&&p.handleScale.mouseWheel===false);
      if(p.legend!==undefined)opt.legend=!!p.legend;
      draw();},
    options(){return {layout:{background:{color:opt.bg},textColor:opt.text,fontSize:opt.fs,fontFamily:opt.font},timeScale:{timeVisible:opt.timeVisible,secondsVisible:opt.secondsVisible,fixLeftEdge:opt.fixL,fixRightEdge:opt.fixR,minBarSpacing:opt.minBS,rightOffset:opt.rightOffset,borderVisible:opt.border},rightPriceScale:{visible:opt.priceVisible,minimumWidth:opt.minW,borderVisible:opt.pBorder,mode:opt.priceMode},handleScroll:opt.scroll,handleScale:opt.scale};},
    priceScale(id){return priceScaleApi(null);},
    setCrosshairPosition(price,time,sa){const i=times.indexOf(T(time));const s=(sa&&series.find(x=>x.api===sa))||series[0];if(i<0||!range||!s)return;cross={x:xOf(i),y:yOf(s,price),s};sched();fireCross({time,price,series:sa||null});},
    clearCrosshairPosition(){cross=null;sched();fireCross(null);},
    subscribeCrosshairMove(f){if(typeof f!=='function')return {unsubscribe(){}};crossListeners.push(f);return {unsubscribe(){const k=crossListeners.indexOf(f);if(k>=0)crossListeners.splice(k,1);}};},
    timeScale(){return {fitContent(){range={from:0,to:Math.max(times.length-1,1)+0};draw();},setVisibleLogicalRange(r){range={from:r.from,to:r.to};clampRange();sched();fire();},getVisibleLogicalRange(){return range&&{from:range.from,to:range.to};},
      subscribeVisibleLogicalRangeChange(f){listeners.push(f);},unsubscribeVisibleLogicalRangeChange(f){listeners=listeners.filter(x=>x!==f);},timeToCoordinate(t){const i=times.indexOf(T(t));return i<0||!range?null:xOf(i);},coordinateToLogical(x){return range?iOfX(x):null;},applyOptions(p){applyTS(p);sched();},width(){return plotW();}};},
    paneSize(){return {width:plotW(),height:plotH()};},resize(w,h){W=w;H=h;draw();},remove(){destroyed=true;ro.disconnect();root.remove();}};
  const ro=new ResizeObserver(()=>{const r=el.getBoundingClientRect();W=Math.floor(r.width);H=Math.floor(r.height);draw();});ro.observe(el);
  function pos(e){const r=cv.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
  root.addEventListener('pointermove',e=>{const p=pos(e);if(drag&&range&&opt.scroll){const di=(p.x-drag.x)/bw();range={from:drag.r.from-di,to:drag.r.to-di};clampRange();fire();}if(e.pointerType==='mouse'){cross=p.x<plotW()&&p.y<plotH()?{x:p.x,y:p.y,s:null}:null;sched();}});
  root.addEventListener('pointerdown',e=>{if(!opt.scroll)return;const p=pos(e);drag={x:p.x,r:Object.assign({},range)};root.setPointerCapture&&root.setPointerCapture(e.pointerId);});
  root.addEventListener('pointerup',()=>{drag=null;});root.addEventListener('pointerleave',e=>{if(e.pointerType==='mouse'){cross=null;sched();}});
  root.addEventListener('wheel',e=>{if(!range||!opt.scale)return;e.preventDefault();const p=pos(e),c=iOfX(p.x),f=Math.exp(e.deltaY*.0015);range={from:c-(c-range.from)*f,to:c+(range.to-c)*f};clampRange();fire();sched();},{passive:false});
  return api;}
g.SavageCharts={createChart,version:'0.3.1-stage3'};
if(typeof g.LightweightCharts==='undefined')g.LightweightCharts=g.SavageCharts;
})(window);
