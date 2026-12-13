import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const root='/Users/maotouying/frontend/code/1.operations/auto-script/telegram/.backfill_cache';
const sig='/Users/maotouying/frontend/code/1.operations/auto-script/discord-collector/data/telegram-sig';
const CID='-1001503727738';
const {items,stats}=JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'assembled.json'),'utf8'));
const now=new Date().toISOString();
const extra={...stats,backtestCacheHits:356,backtestAttempted:items.length,backtestNote:'all 367 cards attempted with per-card timeout; 356 decided (cache), 10 K线暂缺 (PROS/SEVEN/SKYAI/UNITAS), 1 pnl outlier invalidated (BTC)'};
delete extra.backtestNote; extra.backtestNote='all 367 cards attempted with per-card timeout; 356 decided (cache), 10 K线暂缺 (PROS/SEVEN/SKYAI/UNITAS), 1 pnl outlier invalidated (BTC)';

// seven file
const sp=path.join(root,'seven-month2.json');
const seven=JSON.parse(fs.readFileSync(sp,'utf8'));
seven.groups[0]={...seven.groups[0],backtestItems:items,...extra};
delete seven.backtestSource;
seven.backtestEnrichedAt=now;
fs.writeFileSync(sp,JSON.stringify(seven));

// month2 latest: only Seven group
const mp=path.join(root,'month2.latest.json');
const before=JSON.parse(fs.readFileSync(mp,'utf8'));
const othersBefore=crypto.createHash('sha1').update(JSON.stringify(before.groups.filter(g=>String(g.chatId)!==CID))).digest('hex');
const m2=JSON.parse(fs.readFileSync(mp,'utf8'));
let found=false;
m2.groups=m2.groups.map(g=>{ if(String(g.chatId)!==CID) return g; found=true; return {...seven.groups[0]}; });
if(!found) throw new Error('seven missing in month2');
m2.sevenCacheAssembledAt=now;
fs.writeFileSync(mp,JSON.stringify(m2));
const after=JSON.parse(fs.readFileSync(mp,'utf8'));
const othersAfter=crypto.createHash('sha1').update(JSON.stringify(after.groups.filter(g=>String(g.chatId)!==CID))).digest('hex');
console.log('others unchanged', othersBefore===othersAfter, 'groups', after.groups.length);

// rank-60
const decided=items.filter(it=>it.entered && !it.backtestInvalid && it.pnlPct!=null && Number(it.pnlPct)!==0 && (it.outcome==='take_profit'||it.outcome==='stop_loss'||Number(it.pnlPct)>0||Number(it.pnlPct)<0));
const wins=decided.filter(it=>Number(it.pnlPct)>0.01).length;
const count=decided.length;
const total=decided.reduce((s,it)=>s+(Number(it.pnlPct)||0),0);
const win_rate=count?Math.round(wins/count*1000)/10:0;
const r=Math.round(total*100)/100;
const pl=`${Math.round(total*10)/10}%`;
console.log('rank60 seven',{count,wins,losses:count-wins,win_rate,r,pl});
const rp=path.join(sig,'rank-60.json');
const rk=JSON.parse(fs.readFileSync(rp,'utf8'));
rk.syncedAt=now;
rk.data.list=rk.data.list.map(x=>String(x.chatId)===CID?{...x,count,win_rate,r,pl,ranked:count>=5}:x);
rk.data.list.sort((a,b)=>(Number(b.r)||0)-(Number(a.r)||0));
rk.data.seven={...(rk.data.seven||{}),backtestCacheHits:356,backtestCacheMisses:11,backtestAttempted:367,decided:count,wins,losses:count-wins,klineMiss:stats.backtestKlineMiss,invalid:stats.backtestErrors};
fs.writeFileSync(rp,JSON.stringify(rk,null,2)+'\n');

const history=decided.map(it=>({id:String(it.digest||''),coin:String(it.symbol||'').replace(/USDT.*$/i,'').trim(),symbol:it.symbol,side:it.direction,status:'done',r:null,pnl_pct:it.pnlPct,at:it.signalAt,open_time:it.signalAt||'',close_time:it.flat?.closedAt||it.backtest?.closedAt||'',text:String(it.preview||'').slice(0,200),entry_px:it.entryPriceUsed??null,exit_px:null,settled:true,source:'backfill-cache/month2'}));
const bp=path.join(sig,'blogger',encodeURIComponent('Seven-加密貨幣社區'),'60.json');
const bl=JSON.parse(fs.readFileSync(bp,'utf8'));
bl.syncedAt=now;
bl.data.stat={...bl.data.stat,count,win_rate,r,pl};
bl.data.history=history;
fs.writeFileSync(bp,JSON.stringify(bl,null,2)+'\n');
console.log('written');
