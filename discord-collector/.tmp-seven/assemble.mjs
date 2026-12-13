import fs from 'node:fs';
import path from 'node:path';
import { dedupeBackfillCards } from '../src/backfill-card-dedup.js';
import { filterQualityBackfillCards, sanitizeBacktestOutcome } from '../src/backfill-card-quality.js';
const root='/Users/maotouying/frontend/code/1.operations/auto-script/telegram/.backfill_cache';
const CID='-1001503727738';
const seven=JSON.parse(fs.readFileSync(path.join(root,'seven-month2.json'),'utf8'));
const g=seven.groups[0];
const cards=dedupeBackfillCards(filterQualityBackfillCards(g.cards||[]));
const items=[];
let fromCache=0, fromRun=0;
for(const row of cards){
  const dg=String(row.digest);
  const cp=path.join(root,'backtest',CID,dg+'.json');
  let item=null;
  if(fs.existsSync(cp)){ item=JSON.parse(fs.readFileSync(cp,'utf8')).item; fromCache++; }
  else {
    const rp=path.join(import.meta.dirname,'results',dg+'.json');
    if(fs.existsSync(rp)){ item=JSON.parse(fs.readFileSync(rp,'utf8')).item; fromRun++; }
  }
  if(!item) { console.log('MISSING',dg); continue; }
  items.push(sanitizeBacktestOutcome({...row}, {...item}));
}
// replicate backtestBackfillGroupUnified counters
let backtestsRun=0,wins=0,losses=0,notEntered=0,errors=0,klineMiss=0,skipped=0;
const isKlineMiss=(it)=> it.klineFailed || /K线暂缺|K线全部|FUTURES_ALL|no_klines/i.test(String(it.error??it.errorDetail??''));
for(const item of items){
  if(item.backtestInvalid){errors++;continue;}
  backtestsRun++;
  if(item.skipped) skipped++;
  else if(isKlineMiss(item)) klineMiss++;
  else if(item.error && !item.entered) errors++;
  else if(!item.entered) notEntered++;
  else if(item.pnlPct!=null && Number(item.pnlPct)>0) wins++;
  else if(item.pnlPct!=null && Number(item.pnlPct)<0) losses++;
  else if(item.outcome==='take_profit') wins++;
  else if(item.outcome==='stop_loss') losses++;
}
let total=0,pnlN=0;
for(const it of items){const p=Number(it.pnlPct); if(it.pnlPct!=null && Number.isFinite(p)){total+=p;pnlN++;}}
const stats={backtestsRun,wins,losses,notEntered,backtestErrors:errors,backtestKlineMiss:klineMiss,backtestSkipped:skipped,winRate:(wins+losses)?wins/(wins+losses):null,totalPnlPct:pnlN?Math.round(total*100)/100:null,pnlSummedCount:pnlN,backtestMode:'batch_backtest'};
console.log({cards:cards.length,items:items.length,fromCache,fromRun,...stats,decided:wins+losses});
fs.writeFileSync(path.join(import.meta.dirname,'assembled.json'),JSON.stringify({items,stats}));
