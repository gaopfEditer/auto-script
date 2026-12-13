import fs from 'node:fs';
import path from 'node:path';
import { dedupeBackfillCards } from '../src/backfill-card-dedup.js';
import { filterQualityBackfillCards } from '../src/backfill-card-quality.js';
import { runUnifiedBatchBacktestOnSignal } from '../src/backfill-batch-eval.js';
const root='/Users/maotouying/frontend/code/1.operations/auto-script/telegram/.backfill_cache';
const CID='-1001503727738';
const outDir=path.join(import.meta.dirname,'results');
fs.mkdirSync(outDir,{recursive:true});
const j=JSON.parse(fs.readFileSync(path.join(root,'seven-month2.json'),'utf8'));
const g=j.groups[0];
const d=dedupeBackfillCards(filterQualityBackfillCards(g.cards||[]));
const cached=new Set(fs.readdirSync(path.join(root,'backtest',CID)).map(f=>f.replace(/\.json$/,'')));
const missing=d.filter(c=>!cached.has(String(c.digest)));
const TMO=Number(process.env.CARD_TMO_MS||60000);
console.log('missing at start',missing.length);
for(const c of missing){
  const rf=path.join(outDir,`${c.digest}.json`);
  if(fs.existsSync(rf)) continue;
  const t0=Date.now();
  const noEntry=!String(c.entry??'').trim();
  let timer;
  const r=await Promise.race([
    runUnifiedBatchBacktestOnSignal({...c},{channelId:CID,channelName:g.name,sourceType:'telegram',backtestCacheRoot:path.join(root,'backtest'),forceMarketEntry:noEntry}).then(x=>({x}),e=>({err:String(e?.message??e)})),
    new Promise(res=>{timer=setTimeout(()=>res({timeout:true}),TMO)})
  ]);
  clearTimeout(timer);
  const ms=Date.now()-t0;
  const rec={digest:c.digest,symbol:c.symbol,direction:c.direction,signalAt:c.signalAt,ms,timeout:!!r.timeout,thrown:r.err||null,item:r.x||null};
  fs.writeFileSync(rf,JSON.stringify(rec));
  const it=r.x||{};
  console.log(`${new Date().toISOString()} ${c.digest} ${c.symbol} ${c.direction??'-'} ms=${ms} ${r.timeout?'TIMEOUT':''} entered=${it.entered} outcome=${it.outcome} pnl=${it.pnlPct} err=${it.error??r.err??''}`);
}
console.log('DONE');
process.exit(0);
