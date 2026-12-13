import fs from 'node:fs';
import path from 'node:path';
import { dedupeBackfillCards } from '../src/backfill-card-dedup.js';
import { filterQualityBackfillCards } from '../src/backfill-card-quality.js';
import { runUnifiedBatchBacktestOnSignal } from '../src/backfill-batch-eval.js';
const root='/Users/maotouying/frontend/code/1.operations/auto-script/telegram/.backfill_cache';
const CID='-1001503727738';
const j=JSON.parse(fs.readFileSync(path.join(root,'seven-month2.json'),'utf8'));
const g=j.groups[0];
const d=dedupeBackfillCards(filterQualityBackfillCards(g.cards||[]));
const cached=new Set(fs.readdirSync(path.join(root,'backtest',CID)).map(f=>f.replace(/\.json$/,'')));
const missing=d.filter(c=>!cached.has(String(c.digest)));
const n=Number(process.argv[2]||3);
const tmo=Number(process.argv[3]||90000);
for(const c of missing.slice(0,n)){
  const t0=Date.now();
  const noEntry=!String(c.entry??'').trim();
  let timer;
  const r=await Promise.race([
    runUnifiedBatchBacktestOnSignal({...c},{channelId:CID,channelName:g.name,sourceType:'telegram',backtestCacheRoot:path.join(root,'backtest'),forceMarketEntry:noEntry}).then(x=>({x})),
    new Promise(res=>{timer=setTimeout(()=>res({timeout:true}),tmo)})
  ]);
  clearTimeout(timer);
  const it=r.x||{};
  console.log(JSON.stringify({digest:c.digest,sym:c.symbol,dir:c.direction,entry:c.entry,at:c.signalAt,ms:Date.now()-t0,timeout:!!r.timeout,entered:it.entered,outcome:it.outcome,pnl:it.pnlPct,err:it.error,fromCache:it.fromCache}));
}
process.exit(0);
