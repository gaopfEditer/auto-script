/**
 * Desktop footer for the msg-relay-service priority queue.
 * Protocol (do not invent another):
 *   GET {base}/queue/priority/sources
 *   GET {base}/queue/priority?source=&limit=  (default 200, max 3000; today 200, 30d 3000; newest page)
 *   WS  {base as ws}/ws/priority?token=       (no replay; live priority_card frames)
 * Auth: Authorization: Bearer / X-Relay-Secret, WS token query param.
 */
export var STORAGE_KEYS = {
  baseUrl: 'taskos.desktop.priority.baseUrl',
  secret: 'taskos.desktop.priority.secret',
  autoscriptFeedBase: 'taskos.desktop.priority.autoscriptFeedBase',
  seen: 'taskos.desktop.priority.seen',
  notify: 'taskos.desktop.priority.notify',
  range: 'taskos.desktop.priority.range',
  footerTab: 'taskos.desktop.priority.footerTab',
  debug: 'taskos.desktop.priority.debug'
};

export var PRIORITY_FOOTER_TABS = Object.freeze([
  Object.freeze({ id: 'main', name: '主要关注' }),
  Object.freeze({ id: 'copy', name: '跟单信号' }),
  Object.freeze({ id: 'telegram', name: 'Telegram信号' }),
  Object.freeze({ id: 'strategy', name: '策略推荐' })
]);

export var DEFAULT_FOOTER_TAB = 'main';
export var BINANCE_COPY_ROOT_SOURCE_ID = 'binance_copy_trading';
export var BINANCE_COPY_ROOT_DISPLAY_NAME = '全部';

export var KOLVIP_STRATEGY_SOURCES = Object.freeze([
  Object.freeze({ id: 'strategy_dabiaoke', name: '大镖客会员策略' }),
  Object.freeze({ id: 'strategy_drhash', name: 'Dr.Hash会员群' })
]);

/** Public relay on the VPS. Used only when the user has not saved a base URL. */
export var DEFAULT_BASE_URL = 'https://op.g.ezcoin.ink';

export var DEFAULT_SOURCES = Object.freeze([
  Object.freeze({ id: 'pangmao', name: '胖猫社区' })
]);

export var OI_REPORT_SOURCE_ID = 'oi_report';
export var OI_REPORT_SOURCE = Object.freeze({ id: 'oi_report', name: 'BTC/ETH 5m 放量影线' });
export var DEFAULT_OI_WEB_BASE_URL = 'http://127.0.0.1:8765';
/** Local first; the existing Mac FRP path is used when this machine has no :8765. */
export var OI_WEB_BASE_CANDIDATES = Object.freeze([
  DEFAULT_OI_WEB_BASE_URL,
  'http://45.207.196.71:39134'
]);
export var OI_REPORT_POLL_MS = 15000;

export var DISPLAY_TIME_ZONE = 'Asia/Hong_Kong';
export var DEFAULT_AUTOSCRIPT_FEED_BASE_URL = 'http://127.0.0.1:3852';
/** Local first; the existing Mac FRP path is used when this machine has no :3852. */
export var AUTOSCRIPT_FEED_BASE_CANDIDATES = Object.freeze([
  DEFAULT_AUTOSCRIPT_FEED_BASE_URL,
  'http://45.207.196.71:39137'
]);
export var AUTOSCRIPT_FEED_POLL_MS = 10000;
export var AUTOSCRIPT_FEED_WS_RECONNECT_MS = 2500;
export var AUTOSCRIPT_FEED_FRP_FALLBACK = 'http://45.207.196.71:39137';
/** 同一来源系统通知最短间隔，避免活跃频道连弹 */
export var PRIORITY_NOTIFY_SOURCE_GAP_MS = 25000;
/** live-feed priority_card 合并 footer 重绘的最短间隔，避免 WebSocket 突发占满 WebContent */
export var PRIORITY_LIVE_RENDER_COALESCE_MS = 300;

/**
 * 纯函数：决定 live 渲染是否应立即执行、等待已有定时器，或新建定时器。
 * @returns {{ action: 'flush' | 'wait' | 'scheduled', delayMs?: number }}
 */
export function planPriorityLiveRender(options) {
  var now = options && options.now != null ? Number(options.now) : 0;
  var lastFlushAt = options && options.lastFlushAt != null ? Number(options.lastFlushAt) : 0;
  var timerActive = !!(options && options.timerActive);
  var intervalMs = options && options.intervalMs > 0
    ? Number(options.intervalMs)
    : PRIORITY_LIVE_RENDER_COALESCE_MS;
  if (timerActive) return { action: 'wait' };
  if (now - lastFlushAt >= intervalMs) return { action: 'flush' };
  return { action: 'scheduled', delayMs: intervalMs - (now - lastFlushAt) };
}

export var AUTOSCRIPT_CARD_SOURCE = Object.freeze({ id: 'autoscript_cards', name: '信号卡片' });
export var AUTOSCRIPT_ORDER_SOURCE = Object.freeze({ id: 'autoscript_orders', name: '自动挂单/下单' });
export var AUTOSCRIPT_CDP_SOURCE = Object.freeze({ id: 'autoscript_cdp', name: 'CDP 发布' });
export var AUTOSCRIPT_FEED_SOURCES = Object.freeze([
  AUTOSCRIPT_CARD_SOURCE,
  AUTOSCRIPT_ORDER_SOURCE,
  AUTOSCRIPT_CDP_SOURCE
]);
export var KOLVIP_AUTOTRADE_SOURCES = Object.freeze([
  Object.freeze({ id: 'kolvip_huajie', name: '华尔街女王' }),
  Object.freeze({ id: 'kolvip_lingxia', name: '零下二度VIP禁言群' }),
  Object.freeze({ id: 'kolvip_kacang', name: 'kacang-团队' }),
  Object.freeze({ id: 'kolvip_fxgold', name: 'FX-黄金信号' }),
  Object.freeze({ id: 'kolvip_binancekiller', name: '币安杀手' }),
  Object.freeze({ id: 'kolvip_aoying', name: '熬鹰' })
]);

/** 与 auto-script/telegram/channel_profiles.json 频道条目对齐；Telegram 页签占位与统计 */
export var TELEGRAM_FEED_SOURCES = Object.freeze([
  Object.freeze({ id: 'tg_1001766481463', name: '砸锅卖铁去炒币' }),
  Object.freeze({ id: 'tg_1003938902957', name: 'Nine Call' }),
  Object.freeze({ id: 'tg_1003790448483', name: '胖猫社区' }),
  Object.freeze({ id: 'tg_1001720924085', name: 'Leo-加密貨幣頻道' }),
  Object.freeze({ id: 'tg_1002666021235', name: 'Ashley的旺財情報局' }),
  Object.freeze({ id: 'tg_1003962150986', name: '熊貓說交易🐼' }),
  Object.freeze({ id: 'tg_1001908181865', name: 'Aura_幣圈策略' }),
  Object.freeze({ id: 'tg_1002355647897', name: '[KAI]的幣圈策略分享' }),
  Object.freeze({ id: 'tg_1006046756625', name: '核動力鈔級玩家' })
]);

export var QUEUE_LIMIT = 200;
export var QUEUE_LIMIT_MAX = 3000;
export var QUEUE_LIMIT_BY_RANGE = Object.freeze({
  today: 200,
  '24h': 2000,
  week: 2500,
  '30d': 3000,
  all: 3000
});
export var SEEN_CAP = 800;
export var DEFAULT_ITEM_RANGE = 'today';
export var ITEM_RANGE_OPTIONS = Object.freeze([
  Object.freeze({ id: 'today', name: '今天' }),
  Object.freeze({ id: '24h', name: '近24h' }),
  Object.freeze({ id: 'week', name: '近一周' }),
  Object.freeze({ id: '30d', name: '近30天' })
]);
export var LIST_FOLD_LIMIT = 4;
export var TEXT_FOLD_LINES = 4;

var SYMBOL_KEYS = ['symbol', 'pair', 'ticker', 'coin', '币种', '交易对'];
var DIRECTION_KEYS = ['direction', 'side', 'dir', '方向'];
var YIELD_KEYS = ['yield', 'yield_pct', 'pnl', 'profit', '收益', '收益率'];
var TEXT_BODY_KEYS = ['text', 'body', 'content', 'summary', 'message', '内容', '备注'];
var TEXT_TITLE_KEYS = ['title', '摘要'];
var CHANNEL_KEYS = ['channel', 'channelName', 'channel_name', '频道名称', '频道'];
var PRICE_KEYS = ['price', 'currentPrice', 'current_price', 'lastPrice', 'markPrice', '当前价格', '现价'];
var ENTRY_KEYS = ['entry', '入场'];

export function normalizeBaseUrl(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  try {
    var u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    var path = u.pathname.replace(/\/+$/, '');
    if (path === '/') path = '';
    return u.origin + path;
  } catch (e) {
    return '';
  }
}

/** What the settings field shows. Blank storage shows the public relay; a saved value is kept. */
export function displayBaseUrl(storedBase) {
  var raw = storedBase == null ? '' : String(storedBase).trim();
  if (!raw) return DEFAULT_BASE_URL;
  return normalizeBaseUrl(raw) || raw;
}

/**
 * Connection config. A missing or blank saved base uses DEFAULT_BASE_URL and does not
 * write storage. A saved custom URL is returned unchanged. Connect only when a secret
 * is present — the secret is never defaulted.
 */
export function resolvePriorityConfig(storedBase, storedSecret) {
  var secret = String(storedSecret == null ? '' : storedSecret).trim();
  var raw = storedBase == null ? '' : String(storedBase).trim();
  if (!raw) {
    return {
      base: DEFAULT_BASE_URL,
      secret: secret,
      usedDefault: true,
      connect: !!secret
    };
  }
  var normalized = normalizeBaseUrl(raw);
  if (!normalized) {
    return { base: '', secret: secret, usedDefault: false, connect: false };
  }
  return {
    base: normalized,
    secret: secret,
    usedDefault: false,
    connect: !!secret
  };
}

/** Blank / missing means notifications stay on. */
export function parseNotifyFlag(raw) {
  if (raw == null || raw === '') return true;
  var s = String(raw).trim().toLowerCase();
  return !(s === '0' || s === 'false' || s === 'off' || s === 'no');
}

/**
 * The OS keychain is authoritative once `present` is true (including a cleared secret).
 * When nothing has been saved there yet, copy a secret or custom base out of localStorage.
 */
export function reconcilePriorityStore(shared, local) {
  var localSecret = String(local && local.secret != null ? local.secret : '').trim();
  var localBase = String(local && local.baseUrl != null ? local.baseUrl : '').trim();
  var localNotify = !local || local.notify !== false;
  var sharedOk = !!(shared && typeof shared === 'object');
  var present = !!(sharedOk && shared.present);
  var localAutoscript = String(local && local.autoscriptFeedBaseUrl != null ? local.autoscriptFeedBaseUrl : '').trim();
  if (present) {
    return {
      baseUrl: String(shared.baseUrl == null ? '' : shared.baseUrl).trim(),
      secret: String(shared.secret == null ? '' : shared.secret).trim(),
      autoscriptFeedBaseUrl: String(shared.autoscriptFeedBaseUrl == null ? '' : shared.autoscriptFeedBaseUrl).trim(),
      notify: shared.notify !== false,
      migrate: false,
      storePresent: true
    };
  }
  if (localSecret || localBase || localAutoscript) {
    return {
      baseUrl: localBase,
      secret: localSecret,
      autoscriptFeedBaseUrl: localAutoscript,
      notify: localNotify,
      migrate: true,
      storePresent: false
    };
  }
  return {
    baseUrl: '',
    secret: '',
    autoscriptFeedBaseUrl: '',
    notify: localNotify,
    migrate: false,
    storePresent: false
  };
}

export function priorityNotice(item, sourceName) {
  var view = describeItem(item, sourceName || '');
  var name = view.sourceName || '优先队列';
  var title = 'Task OS · ' + name;
  var parts = [];
  if (isCdpRunSummary(item)) {
    var sig = enrichCdpSignalFields(item, []);
    var main = formatCdpRunMainLine(sig);
    if (main) parts.push(main);
    var summary = buildCdpPlatformSummary(item, [item]);
    if (summary) parts.push(summary.split('\n')[0]);
  } else {
    var pmeta = metaOf(item);
    if (pmeta.via === 'copy_trading' && pmeta.isClose) parts.push('平仓提醒');
    if (view.symbol) parts.push(view.symbol);
    if (view.direction) parts.push(view.direction);
    if (view.yieldValue) parts.push(view.yieldValue);
  }
  var body = parts.join(' ');
  if (!body) body = view.text || '新优先卡片';
  if (body.length > 180) body = body.slice(0, 180) + '…';
  return { title: title, body: body };
}

/** 仅交易/信号类条目弹系统通知，频道闲聊只更新列表不打扰。 */
export function shouldNotifyPriorityItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (isCdpFeedFragment(item)) return false;
  if (item.source === OI_REPORT_SOURCE_ID) return true;
  return isTradeCard(item) || isSignalCard(item);
}

/** Live frames only. Snapshot / backfill origins, known ids, and seen ids stay quiet. */
export function noticeForPriorityArrival(origin, item, options) {
  if (origin !== 'live') return null;
  var opts = options || {};
  if (opts.notify === false) return null;
  if (!shouldNotifyPriorityItem(item)) return null;
  if (!item || typeof item.id !== 'string' || !item.id) return null;
  if (opts.knownIds && opts.knownIds[item.id]) return null;
  if (opts.seenIds && opts.seenIds[item.id]) return null;
  return priorityNotice(item, opts.sourceName || '');
}

export function noticesForPriorityItems(origin, items, options) {
  if (origin !== 'live') return [];
  var opts = options || {};
  if (opts.notify === false) return [];
  var known = Object.create(null);
  var seed = opts.knownIds || {};
  Object.keys(seed).forEach(function (id) {
    if (id) known[id] = true;
  });
  var out = [];
  (items || []).forEach(function (item) {
    var seen = opts.seenIds || null;
    if (!seen && typeof opts.seenFor === 'function') seen = opts.seenFor(item) || {};
    var sourceName = opts.sourceName || '';
    if (!sourceName && typeof opts.sourceNameFor === 'function') sourceName = opts.sourceNameFor(item) || '';
    var note = noticeForPriorityArrival('live', item, {
      notify: true,
      knownIds: known,
      seenIds: seen || {},
      sourceName: sourceName
    });
    if (!note || !item || !item.id) return;
    out.push({ id: item.id, source: item.source, title: note.title, body: note.body });
    known[item.id] = true;
  });
  return out;
}

/**
 * 合并/节流同源通知，避免高活跃频道连续弹窗。
 * @param {Array<{id:string,source?:string,title?:string,body?:string}>} notes
 * @param {{ sourceGapMs?: number, now?: number, lastBySource?: Record<string, number> }} [options]
 */
export function consolidatePriorityNotices(notes, options) {
  var opts = options || {};
  var gap = opts.sourceGapMs != null ? opts.sourceGapMs : PRIORITY_NOTIFY_SOURCE_GAP_MS;
  var now = opts.now != null ? opts.now : Date.now();
  var lastBySource = opts.lastBySource && typeof opts.lastBySource === 'object'
    ? opts.lastBySource
    : Object.create(null);
  var grouped = Object.create(null);
  (notes || []).forEach(function (note) {
    if (!note || !note.id) return;
    var src = String(note.source || '').trim() || '_';
    if (!grouped[src]) grouped[src] = [];
    grouped[src].push(note);
  });
  var out = [];
  Object.keys(grouped).forEach(function (src) {
    var batch = grouped[src];
    var last = lastBySource[src] || 0;
    if (batch.length && now - last < gap) return;
    if (batch.length === 1) {
      out.push(batch[0]);
      lastBySource[src] = now;
      return;
    }
    var title = batch[0].title || 'Task OS';
    var preview = String(batch[batch.length - 1].body || '').trim();
    var body = batch.length + ' 条新动态';
    if (preview) {
      body += '：' + (preview.length > 120 ? preview.slice(0, 120) + '…' : preview);
    }
    out.push({ id: batch[batch.length - 1].id, source: src, title: title, body: body });
    lastBySource[src] = now;
  });
  return out;
}

function itemIdSet(items) {
  var set = Object.create(null);
  (items || []).forEach(function (item) {
    if (item && typeof item.id === 'string' && item.id) set[item.id] = true;
  });
  return set;
}

function requestNotificationPermission() {
  return new Promise(function (resolve) {
    try {
      if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
        resolve(true);
        return;
      }
      if (Notification.permission === 'granted') {
        resolve(true);
        return;
      }
      Promise.resolve(Notification.requestPermission()).then(function (state) {
        resolve(state === 'granted' || (typeof Notification !== 'undefined' && Notification.permission === 'granted'));
      }, function () {
        resolve(false);
      });
    } catch (e) {
      resolve(true);
    }
  });
}

/** Display labels from the server list. Not a setting the user can rename. */
export function sourceLabelText(sources) {
  var list = sources && sources.length ? sources : DEFAULT_SOURCES;
  var names = [];
  list.forEach(function (source) {
    var name = source && source.name ? String(source.name).trim() : '';
    if (!name && source && source.id) name = String(source.id).trim();
    if (name) names.push(name);
  });
  return names.length ? names.join('、') : DEFAULT_SOURCES[0].name;
}

export function sourcesUrl(base) {
  var root = normalizeBaseUrl(base);
  if (!root) return '';
  return root + '/queue/priority/sources';
}

export function queueUrl(base, source, limit) {
  var root = normalizeBaseUrl(base);
  if (!root) return '';
  var u = new URL(root + '/queue/priority');
  if (source) u.searchParams.set('source', source);
  var n = Number(limit);
  if (!isFinite(n) || n <= 0) n = QUEUE_LIMIT;
  if (n > QUEUE_LIMIT_MAX) n = QUEUE_LIMIT_MAX;
  u.searchParams.set('limit', String(Math.floor(n)));
  return u.toString();
}

/** Larger windows need a higher per-source fetch cap; today stays small. */
export function queueLimitForRange(rangeKey) {
  var key = parseRangeKey(rangeKey);
  var n = QUEUE_LIMIT_BY_RANGE[key];
  if (!n || n < 1) return QUEUE_LIMIT;
  return n > QUEUE_LIMIT_MAX ? QUEUE_LIMIT_MAX : n;
}

export function oiReportQueueUrl(base) {
  var root = normalizeBaseUrl(base || DEFAULT_OI_WEB_BASE_URL);
  if (!root) return '';
  return root + '/api/report-queue?kind=st_vol_wick&symbols=BTCUSDT,ETHUSDT';
}

export function normalizeOiPopSymbol(raw) {
  var s = String(raw || '').trim().toUpperCase().replace(/[\/-]/g, '');
  if (s.slice(-2) === '.P') s = s.slice(0, -2);
  if (s === 'BTC' || s === 'ETH') return s + 'USDT';
  return s;
}

export function isOiPopShortItem(item) {
  return isOiVolWickItem(item);
}

export function isOiVolWickItem(item) {
  if (!item || typeof item !== 'object') return false;
  var sym = normalizeOiPopSymbol(item.symbol);
  if (sym !== 'BTCUSDT' && sym !== 'ETHUSDT') return false;
  var kind = String(item.kind || '').trim();
  var pattern = String(item.pattern || '').trim();
  if (kind === 'st_vol_wick') return true;
  return pattern === '放量射击之星' || pattern === '放量倒锤子' || pattern === '放量上影' || pattern === '放量下影';
}

export function isoFromMillis(ms) {
  var n = Number(ms);
  if (!isFinite(n) || n <= 0) return '';
  if (n < 1e12) n *= 1000;
  var d = new Date(n);
  if (isNaN(d.getTime())) return '';
  return d.toISOString();
}

export function mapOiReportItem(item, sourceId, report) {
  if (!item || typeof item.id !== 'string' || !item.id) return null;
  var sid = sourceId || OI_REPORT_SOURCE_ID;
  var interval = String(item.interval || '').trim();
  var pattern = String(item.pattern || item.kind || '').trim();
  var volume = String(item.volumeSurgeLabel || '').trim();
  if (!volume) {
    if (item.volumeSurge === true || item.volumeSurge === 'yes' || item.volumeSurge === 'true') volume = '放量';
    else if (item.volumeSurge === false || item.volumeSurge === 'no') volume = '否';
    else volume = '未知';
  }
  var side = String(item.sideLabel || item.side || '').trim();
  if (side === 'bull' || side === 'long' || side === 'buy') side = '多';
  if (side === 'bear' || side === 'short' || side === 'sell') side = '空';
  var parts = [];
  if (interval) parts.push('周期 ' + interval);
  parts.push('放量 ' + volume);
  if (pattern) parts.push('形态 ' + pattern);
  if (side) parts.push('方向 ' + side);
  if (item.oiAnomaly) parts.push('OI异常');
  var created = isoFromMillis(item.timeMs) || isoFromMillis(report && report.windowEndMs) || '';
  return {
    id: item.id,
    source: sid,
    createdAt: created,
    card: {
      symbol: item.symbol || '',
      direction: side,
      interval: interval,
      pattern: pattern,
      volumeSurgeLabel: volume,
      title: pattern,
      text: parts.join(' · ')
    },
    meta: {
      via: 'oi_report',
      interval: interval,
      pattern: pattern,
      volumeSurgeLabel: volume,
      oiAnomaly: !!item.oiAnomaly
    }
  };
}

export function parseOiReportQueue(body, sourceId) {
  var sid = sourceId || OI_REPORT_SOURCE_ID;
  var reports = body && Array.isArray(body.reports) ? body.reports.slice() : [];
  if (body && body.pending && typeof body.pending === 'object') {
    reports = [body.pending].concat(reports);
  }
  var out = [];
  var seen = Object.create(null);
  reports.forEach(function (report) {
    ((report && report.items) || []).forEach(function (item) {
      if (!isOiVolWickItem(item)) return;
      var mapped = mapOiReportItem(item, sid, report);
      if (mapped && !seen[mapped.id]) {
        seen[mapped.id] = true;
        out.push(mapped);
      }
    });
  });
  return out;
}

export function withOiReportSource(sources) {
  var list = [];
  var seen = Object.create(null);
  function add(source) {
    if (!source || typeof source.id !== 'string' || !source.id) return;
    if (seen[source.id]) return;
    seen[source.id] = true;
    list.push({ id: source.id, name: source.name || source.id });
  }
  add(OI_REPORT_SOURCE);
  (sources && sources.length ? sources : DEFAULT_SOURCES).forEach(add);
  return list;
}

export function isAutoscriptFeedSourceId(id) {
  var s = String(id || '');
  if (AUTOSCRIPT_FEED_SOURCES.some(function (src) { return src.id === s; })) return true;
  return KOLVIP_AUTOTRADE_SOURCES.some(function (src) { return src.id === s; });
}

export function itemBelongsToFeedSource(item, sourceId) {
  if (!item || !sourceId) return false;
  var s = String(item.source || '');
  var want = String(sourceId);
  if (want === BINANCE_COPY_ROOT_SOURCE_ID) {
    return s === BINANCE_COPY_ROOT_SOURCE_ID || s.indexOf('copy_lead_') === 0;
  }
  return s === want;
}

export function prioritySourceTab(sourceId) {
  var s = String(sourceId || '');
  if (!s) return 'main';
  if (s === BINANCE_COPY_ROOT_SOURCE_ID || s.indexOf('copy_lead_') === 0) return 'copy';
  if (s.indexOf('tg_') === 0) return 'telegram';
  if (s.indexOf('strategy_') === 0) return 'strategy';
  return 'main';
}

export function isExtendedAutoscriptFeedSourceId(id) {
  if (isAutoscriptFeedSourceId(id)) return true;
  var tab = prioritySourceTab(id);
  return tab === 'copy' || tab === 'telegram' || tab === 'strategy';
}

export function isLocalPrioritySourceId(id) {
  return id === OI_REPORT_SOURCE_ID || isExtendedAutoscriptFeedSourceId(id);
}

/**
 * msg-relay /queue/priority/sources does not list copy_lead_* (or other live-feed)
 * ids. Filtering a relay snapshot to that catalog must not drop already-visible
 * local / autoscript / copy-trade rows.
 */
export function itemSurvivesRelayKnownSources(item, knownSources) {
  if (!item || !item.source) return false;
  if (knownSources && knownSources[item.source]) return true;
  return isLocalPrioritySourceId(item.source);
}

/** Windows 等无本机 :3852 的机器先连 Mac FRP，避免反复先撞 localhost。 */
export function preferRemoteAutoscriptFeed(userAgent) {
  var ua = String(
    userAgent == null
      ? (typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '')
      : userAgent
  );
  return /\bWindows\b/i.test(ua);
}

/**
 * @param {string} [savedBase] 用户在设置里保存的 auto-script 实时源根地址
 * @param {{ preferRemote?: boolean, userAgent?: string }} [options]
 */
export function buildAutoscriptFeedBaseCandidates(savedBase, options) {
  var opts = options || {};
  var preferRemote = opts.preferRemote != null
    ? !!opts.preferRemote
    : preferRemoteAutoscriptFeed(opts.userAgent);
  /** @type {string[]} */
  var list = [];
  function push(base) {
    var n = normalizeBaseUrl(base);
    if (!n || list.indexOf(n) !== -1) return;
    list.push(n);
  }
  push(savedBase || '');
  var defaults = AUTOSCRIPT_FEED_BASE_CANDIDATES.slice();
  if (preferRemote) defaults.reverse();
  defaults.forEach(push);
  return list;
}

/**
 * msg-relay 历史上跟单走本地 live-feed；autoscript 未连通时允许用中转队列作回退。
 */
export function mergeRelayQueueWithLocalItems(nextItems, localNow, autoscriptConfigured) {
  var relayOnly = (nextItems || []).filter(function (item) {
    return item && !isLocalPrioritySourceId(item.source);
  });
  if (autoscriptConfigured) {
    return mergeItems(relayOnly, localNow || []);
  }
  var relayExtended = (nextItems || []).filter(function (item) {
    return item && isExtendedAutoscriptFeedSourceId(item.source);
  });
  var localNonExtended = (localNow || []).filter(function (item) {
    return item && !isExtendedAutoscriptFeedSourceId(item.source);
  });
  return mergeItems(mergeItems(relayOnly, relayExtended), localNonExtended);
}

/**
 * Merge auto-script live-feed rows into relay queue items without wiping the last good rows
 * on transient empty / partial poll failures.
 *
 * @param {object[]} existingItems
 * @param {object[]} incomingItems
 * @param {{ confirmedEmpty?: boolean, replaceSourceIds?: string[] }} [options]
 */
export function mergeAutoscriptFeedSnapshot(existingItems, incomingItems, options) {
  var existing = existingItems || [];
  var incoming = incomingItems || [];
  var opts = options || {};
  var replaceIds = Array.isArray(opts.replaceSourceIds) ? opts.replaceSourceIds : null;

  if (replaceIds && replaceIds.length) {
    var merged = existing.slice();
    replaceIds.forEach(function (sid) {
      if (!sid) return;
      merged = replaceSourceItems(merged, sid, incoming.filter(function (item) {
        return itemBelongsToFeedSource(item, sid);
      }));
    });
    return dedupeCopyTradingItems(merged);
  }

  if (!incoming.length) {
    if (opts.confirmedEmpty) {
      return existing.filter(function (item) {
        return item && !isExtendedAutoscriptFeedSourceId(item.source);
      });
    }
    return existing.slice();
  }

  var merged = existing.filter(function (item) {
    return item && !isExtendedAutoscriptFeedSourceId(item.source);
  });
  var sourceIds = Object.create(null);
  incoming.forEach(function (item) {
    if (item && item.source) sourceIds[item.source] = true;
  });
  Object.keys(sourceIds).forEach(function (sid) {
    merged = replaceSourceItems(merged, sid, incoming.filter(function (item) {
      return itemBelongsToFeedSource(item, sid);
    }));
  });
  return dedupeCopyTradingItems(merged);
}

/**
 * Options for periodic autoscript polls: only replace sources that returned data,
 * and clear extended rows only when every catalog source answered empty.
 *
 * @param {Array<{sourceId?:string,ok?:boolean}>} groups
 * @param {object[]} nextItems
 * @param {number} catalogLength
 */
export function buildAutoscriptFeedPollMergeOptions(groups, nextItems, catalogLength) {
  var replaceSourceIds = [];
  var seen = Object.create(null);
  var okCount = 0;
  (groups || []).forEach(function (g) {
    if (!g || !g.sourceId) return;
    if (!g.ok) return;
    okCount += 1;
    if (seen[g.sourceId]) return;
    // ok-empty can be a transient live-feed hole (restart or in-flight copy
    // refresh). Only replace a source when this poll actually returned rows.
    if (!g.items || !g.items.length) return;
    seen[g.sourceId] = true;
    replaceSourceIds.push(g.sourceId);
  });
  (nextItems || []).forEach(function (item) {
    var sid = item && item.source;
    if (!sid || !isExtendedAutoscriptFeedSourceId(sid) || seen[sid]) return;
    seen[sid] = true;
    replaceSourceIds.push(sid);
  });
  var len = Number(catalogLength) || 0;
  var next = nextItems || [];
  return {
    replaceSourceIds: replaceSourceIds,
    confirmedEmpty: !next.length && len > 0 && okCount === len,
  };
}

export function parseFooterTabKey(raw) {
  var key = String(raw || '').trim();
  for (var i = 0; i < PRIORITY_FOOTER_TABS.length; i++) {
    if (PRIORITY_FOOTER_TABS[i].id === key) return key;
  }
  return DEFAULT_FOOTER_TAB;
}

export function footerTabLabel(tabId) {
  for (var i = 0; i < PRIORITY_FOOTER_TABS.length; i++) {
    if (PRIORITY_FOOTER_TABS[i].id === tabId) return PRIORITY_FOOTER_TABS[i].name;
  }
  return PRIORITY_FOOTER_TABS[0].name;
}

function knownCatalogSourceName(sourceId) {
  var id = String(sourceId || '').trim();
  if (!id) return '';
  if (id === BINANCE_COPY_ROOT_SOURCE_ID) return BINANCE_COPY_ROOT_DISPLAY_NAME;
  if (id === OI_REPORT_SOURCE.id) return OI_REPORT_SOURCE.name;
  var lists = [TELEGRAM_FEED_SOURCES, KOLVIP_STRATEGY_SOURCES, KOLVIP_AUTOTRADE_SOURCES, AUTOSCRIPT_FEED_SOURCES];
  for (var li = 0; li < lists.length; li++) {
    for (var i = 0; i < lists[li].length; i++) {
      if (lists[li][i].id === id) return lists[li][i].name || id;
    }
  }
  for (var d = 0; d < DEFAULT_SOURCES.length; d++) {
    if (DEFAULT_SOURCES[d].id === id) return DEFAULT_SOURCES[d].name || id;
  }
  return '';
}

/** 气泡跟单行/页签：copy_lead_* 用卡片 channel/title（带单员配置名），不展示原始 id */
export function resolveFeedSourceDisplayName(sourceId, hintItem) {
  var id = String(sourceId || '').trim();
  if (!id) return '';
  var catalog = knownCatalogSourceName(id);
  if (catalog && catalog !== id) return catalog;
  if (id.indexOf('copy_lead_') === 0 && hintItem) {
    var card = cardOf(hintItem);
    var label = stringFrom(firstEntry(card, CHANNEL_KEYS)) || stringFrom(firstEntry(card, TEXT_TITLE_KEYS));
    if (label && label !== id && !/^copy_lead_/i.test(label)) return label;
  }
  if (id.indexOf('copy_lead_') === 0) return '带单员';
  return catalog || id;
}

export function latestItemForSource(items, sourceId) {
  var want = String(sourceId || '').trim();
  if (!want) return null;
  var best = null;
  var bestTs = -1;
  (items || []).forEach(function (it) {
    if (!it || String(it.source || '').trim() !== want) return;
    var ts = itemTimestampMs(it);
    if (ts >= bestTs) {
      bestTs = ts;
      best = it;
    }
  });
  return best;
}

function feedSourceRowName(source, items, hintItem) {
  var id = source && source.id ? String(source.id) : '';
  if (!id) return '';
  if (id === BINANCE_COPY_ROOT_SOURCE_ID) return BINANCE_COPY_ROOT_DISPLAY_NAME;
  var catalogName = source && source.name ? String(source.name).trim() : '';
  if (catalogName && catalogName !== id && !/^copy_lead_/i.test(catalogName)) return catalogName;
  if (id.indexOf('copy_lead_') === 0 && catalogName && catalogName !== id) return catalogName;
  var hint = hintItem || latestItemForSource(items, id);
  return resolveFeedSourceDisplayName(id, hint);
}

function truthyFavoriteFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function favoriteFromRecord(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (truthyFavoriteFlag(obj.favorite)) return true;
  if (truthyFavoriteFlag(obj.isFavorite) || truthyFavoriteFlag(obj.is_favorite)) return true;
  if (truthyFavoriteFlag(obj.pinned)) return true;
  return false;
}

/** live-feed / catalog：带单员是否置顶收藏（缺省 false） */
export function copyLeadFavoriteFromItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (favoriteFromRecord(item)) return true;
  if (favoriteFromRecord(metaOf(item))) return true;
  if (favoriteFromRecord(cardOf(item))) return true;
  var meta = metaOf(item);
  var card = cardOf(item);
  if (favoriteFromRecord(meta.lead)) return true;
  if (favoriteFromRecord(meta.channel)) return true;
  var channel = card.channel;
  if (channel && typeof channel === 'object' && !Array.isArray(channel)) {
    if (favoriteFromRecord(channel)) return true;
    if (favoriteFromRecord(channel.lead)) return true;
  }
  return false;
}

export function isCopyLeadSourceId(sourceId) {
  return String(sourceId || '').indexOf('copy_lead_') === 0;
}

/** @param {Array<{id?:string,favorite?:boolean}>|null} catalogSources
 *  @param {Array<{source?:string}>|null} items */
export function buildCopyLeadFavoriteIndex(catalogSources, items) {
  var fav = Object.create(null);
  (catalogSources || []).forEach(function (src) {
    if (!src || !src.id) return;
    var tab = prioritySourceTab(src.id);
    if (tab === 'copy' && isCopyLeadSourceId(src.id) && favoriteFromRecord(src)) {
      fav[src.id] = true;
    }
    if (tab === 'telegram' && String(src.id).indexOf('tg_') === 0 && favoriteFromRecord(src)) {
      fav[src.id] = true;
    }
  });
  (items || []).forEach(function (item) {
    if (!item || !item.source) return;
    var sid = String(item.source);
    if (!isCopyLeadSourceId(sid) && sid.indexOf('tg_') !== 0) return;
    if (copyLeadFavoriteFromItem(item)) fav[sid] = true;
  });
  return fav;
}

function catalogTotalRSortKey(row) {
  if (!row || typeof row !== 'object') return null;
  var keys = ['total_r', 'totalR', 'actual_r', 'actualR', 'r'];
  for (var i = 0; i < keys.length; i++) {
    var n = Number(row[keys[i]]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function catalogProfileOrder(row) {
  if (!row || typeof row !== 'object') return null;
  var n = Number(row.profileOrder);
  return Number.isFinite(n) ? n : null;
}

export var COPY_LEAD_FAVORITE_MARK = '🌟 ';

export function withCopyLeadFavoriteStar(displayName, sourceId, favoriteIndex) {
  var base = String(displayName == null ? '' : displayName);
  var sid = String(sourceId || '');
  var showStar =
    favoriteIndex &&
    favoriteIndex[sid] &&
    (isCopyLeadSourceId(sid) || sid.indexOf('tg_') === 0);
  if (!showStar) return base;
  if (base.indexOf(COPY_LEAD_FAVORITE_MARK) === 0) return base;
  return COPY_LEAD_FAVORITE_MARK + base;
}

/**
 * @param {string} tabId
 * @param {Array<{id:string,name?:string}>} sources
 * @param {Array<{source?:string}>} [items]
 */
export function arrangeSourcesForFooterTab(tabId, sources, items) {
  var tab = parseFooterTabKey(tabId);
  var list = sources && sources.length ? sources.slice() : DEFAULT_SOURCES.slice();
  if (tab === 'main') {
    return arrangePrioritySources(list.filter(function (src) {
      return src && prioritySourceTab(src.id) === 'main';
    }));
  }
  var seen = Object.create(null);
  /** @type {Array<{id:string,name:string}>} */
  var out = [];
  function add(source, hintItem) {
    if (!source || !source.id || seen[source.id]) return;
    if (prioritySourceTab(source.id) !== tab) return;
    seen[source.id] = true;
    out.push({ id: source.id, name: feedSourceRowName(source, items, hintItem) });
  }
  list.forEach(function (source) { add(source); });
  (items || []).forEach(function (item) {
    if (!item || !item.source) return;
    if (prioritySourceTab(item.source) !== tab) return;
    add({ id: item.source, name: item.source }, item);
  });
  if (tab === 'copy' && !seen[BINANCE_COPY_ROOT_SOURCE_ID]) {
    add({ id: BINANCE_COPY_ROOT_SOURCE_ID, name: BINANCE_COPY_ROOT_DISPLAY_NAME });
  }
  if (tab === 'telegram') {
    TELEGRAM_FEED_SOURCES.forEach(function (src) {
      if (!seen[src.id]) add(src);
    });
  }
  if (tab === 'strategy') {
    KOLVIP_STRATEGY_SOURCES.forEach(function (src) {
      if (!seen[src.id]) add(src);
    });
  }
  var favoriteIndex =
    tab === 'copy' || tab === 'telegram' ? buildCopyLeadFavoriteIndex(list, items) : null;
  function catalogRow(id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) return list[i];
    }
    return null;
  }
  out.sort(function (a, b) {
    if (tab === 'copy') {
      if (a.id === BINANCE_COPY_ROOT_SOURCE_ID) return -1;
      if (b.id === BINANCE_COPY_ROOT_SOURCE_ID) return 1;
    }
    if (tab === 'copy' || tab === 'telegram') {
      var af = favoriteIndex && favoriteIndex[a.id];
      var bf = favoriteIndex && favoriteIndex[b.id];
      if (af && !bf) return -1;
      if (!af && bf) return 1;
      var ar = catalogTotalRSortKey(catalogRow(a.id));
      var br = catalogTotalRSortKey(catalogRow(b.id));
      if (ar != null && br != null && br !== ar) return br - ar;
      if (br != null && ar == null) return 1;
      if (ar != null && br == null) return -1;
      if (tab === 'telegram') {
        var ap = catalogProfileOrder(catalogRow(a.id));
        var bp = catalogProfileOrder(catalogRow(b.id));
        if (ap != null && bp != null && ap !== bp) return ap - bp;
      }
    }
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
  return out;
}

export function localPriorityAlwaysOn() {
  var map = { oi_report: true };
  AUTOSCRIPT_FEED_SOURCES.forEach(function (src) { map[src.id] = true; });
  KOLVIP_AUTOTRADE_SOURCES.forEach(function (src) { map[src.id] = true; });
  KOLVIP_STRATEGY_SOURCES.forEach(function (src) { map[src.id] = true; });
  TELEGRAM_FEED_SOURCES.forEach(function (src) { map[src.id] = true; });
  map[BINANCE_COPY_ROOT_SOURCE_ID] = true;
  return map;
}

function mergeCatalogSourceFields(prev, next) {
  if (!next) return prev;
  if (!prev) return next;
  var name = next.name && next.name !== next.id ? next.name : prev.name;
  var row = {
    id: prev.id,
    name: name || prev.id
  };
  if (next.stats || prev.stats) row.stats = next.stats || prev.stats;
  var keys = ['win_rate', 'winRate', 'total_r', 'totalR', 'settled', 'wins', 'favorite', 'profileOrder'];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (next[k] != null) row[k] = next[k];
    else if (prev[k] != null) row[k] = prev[k];
  }
  return row;
}

export function mergeFeedCatalogSources(listed) {
  var have = Object.create(null);
  var out = [];
  (listed || []).forEach(function (src) {
    if (!src || !src.id) return;
    var row = {
      id: src.id,
      name: src.name || src.id
    };
    if (src.stats) row.stats = src.stats;
    var keys = ['win_rate', 'winRate', 'total_r', 'totalR', 'settled', 'wins', 'ranges', 'rangeStats', 'favorite', 'profileOrder'];
    for (var ki = 0; ki < keys.length; ki++) {
      if (src[keys[ki]] != null) row[keys[ki]] = src[keys[ki]];
    }
    if (have[src.id]) {
      var idx = have[src.id];
      out[idx] = mergeCatalogSourceFields(out[idx], row);
      return;
    }
    have[src.id] = out.length;
    out.push(row);
  });
  TELEGRAM_FEED_SOURCES.concat(KOLVIP_STRATEGY_SOURCES).forEach(function (src) {
    if (!src || !src.id || have[src.id]) return;
    have[src.id] = true;
    out.push({ id: src.id, name: src.name || src.id });
  });
  if (!have[BINANCE_COPY_ROOT_SOURCE_ID]) {
    out.push({ id: BINANCE_COPY_ROOT_SOURCE_ID, name: BINANCE_COPY_ROOT_DISPLAY_NAME });
  }
  return out;
}

/**
 * 气泡行顺序：OI → 信号卡片/挂单下单/CDP 发布 → 胖猫社区及其他中转来源 → kolvip 白名单频道。
 */
export function arrangePrioritySources(sources) {
  var list = [];
  var seen = Object.create(null);
  function add(source) {
    if (!source || typeof source.id !== 'string' || !source.id) return;
    if (seen[source.id]) return;
    seen[source.id] = true;
    list.push({ id: source.id, name: source.name || source.id });
  }
  add(OI_REPORT_SOURCE);
  AUTOSCRIPT_FEED_SOURCES.forEach(add);
  var incoming = sources && sources.length ? sources : DEFAULT_SOURCES;
  incoming.forEach(function (source) {
    if (!source || isLocalPrioritySourceId(source.id)) return;
    add(source);
  });
  if (!seen.pangmao) add(DEFAULT_SOURCES[0]);
  KOLVIP_AUTOTRADE_SOURCES.forEach(add);
  return list;
}

export function autoscriptFeedSourcesUrl(base) {
  var root = normalizeBaseUrl(base || DEFAULT_AUTOSCRIPT_FEED_BASE_URL);
  if (!root) return '';
  return root + '/queue/priority/sources';
}

export function autoscriptFeedQueueUrl(base, source, limit) {
  return queueUrl(base || DEFAULT_AUTOSCRIPT_FEED_BASE_URL, source, limit);
}

/** Local feed may omit the token when no secret is configured. */
export function autoscriptFeedWebSocketUrl(base, secret) {
  var root = normalizeBaseUrl(base || DEFAULT_AUTOSCRIPT_FEED_BASE_URL);
  if (!root) return '';
  var u = new URL(root + '/ws/priority');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.search = '';
  var token = String(secret || '').trim();
  if (token) u.searchParams.set('token', token);
  return u.toString();
}

/** Live socket only: no source filter, no replay/since. */
export function toWebSocketUrl(base, secret) {
  var root = normalizeBaseUrl(base);
  var token = String(secret || '').trim();
  if (!root || !token) return '';
  var u = new URL(root + '/ws/priority');
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.search = '';
  u.searchParams.set('token', token);
  return u.toString();
}

function firstEntry(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (var i = 0; i < keys.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(obj, keys[i])) continue;
    var value = obj[keys[i]];
    if (value == null) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    if (typeof value === 'number' && !isFinite(value)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    return { key: keys[i], value: value };
  }
  return null;
}

function stringFrom(entry) {
  if (!entry) return '';
  if (typeof entry.value === 'number') return String(entry.value);
  return String(entry.value).trim();
}

function cardOf(item) {
  var card = item && item.card;
  if (!card || typeof card !== 'object' || Array.isArray(card)) return {};
  return card;
}

function metaOf(item) {
  var meta = item && item.meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
  return meta;
}

export function isTradeCard(item) {
  if (!item || typeof item !== 'object') return false;
  var card = cardOf(item);
  var meta = metaOf(item);
  var kind = String(meta.kind || '').trim();
  if (kind === 'card' || kind === 'order' || kind === 'cdp') return true;
  if (meta.via === 'ocr' || meta.via === 'text' || meta.via === 'card' || meta.via === 'order' || meta.via === 'cdp' || meta.via === 'copy_trading') return true;
  if (firstEntry(card, SYMBOL_KEYS) || firstEntry(card, DIRECTION_KEYS) || firstEntry(card, YIELD_KEYS)) return true;
  if (meta.yield_pct != null && meta.yield_pct !== '' && (typeof meta.yield_pct === 'number' || typeof meta.yield_pct === 'string')) {
    return true;
  }
  return false;
}

function fullCardText(card) {
  var title = stringFrom(firstEntry(card, TEXT_TITLE_KEYS));
  var body = stringFrom(firstEntry(card, TEXT_BODY_KEYS));
  if (title && body && title !== body) return title + ' ' + body;
  return body || title || '';
}

/**
 * auto-script live-feed 在跟单气泡正文末尾追加的一行：
 *   倍数：3.27（本笔开仓价值 543000 / 平均开仓价值 165803.8 USDT，上月日历月）
 * 展示时把这一行从正文移除，只把数值（3.27）放到 priority-item-meta 末尾。
 * 只认带「（本笔开仓价值 …」说明的整行，避免误删其它以「倍数：」开头的内容。
 */
var COPY_OPEN_NOTIONAL_MULTIPLE_LINE = /^[ \t]*倍数[：:][ \t]*(\d+(?:\.\d+)?)[ \t]*（本笔开仓价值[^\n]*$/gm;

export function splitCopyOpenNotionalMultipleLine(text) {
  var raw = String(text == null ? '' : text);
  var multiple = '';
  if (raw.indexOf('本笔开仓价值') < 0) return { text: raw, multiple: multiple };
  COPY_OPEN_NOTIONAL_MULTIPLE_LINE.lastIndex = 0;
  var kept = raw.replace(COPY_OPEN_NOTIONAL_MULTIPLE_LINE, function (_line, value) {
    if (!multiple) multiple = value;
    return '';
  });
  if (multiple) kept = kept.replace(/(\r?\n)+$/, '');
  return { text: kept, multiple: multiple };
}

function copyTradingCardDisplayText(card, meta) {
  var raw = splitCopyOpenNotionalMultipleLine(fullCardText(card)).text;
  if (!meta || meta.via !== 'copy_trading') return raw;
  var isClose = !!meta.isClose || meta.event === 'copy_close' || meta.event === 'copy_settled';
  if (!isClose) return raw;
  var exitPx = meta.closePx != null ? meta.closePx : (card.close_px != null ? card.close_px : '');
  if (exitPx !== '' && exitPx != null) {
    var ex = String(exitPx);
    raw = raw.replace(/入场[：:]\s*([\d.]+)/g, '出场：' + ex);
  } else {
    raw = raw.replace(/入场([：:])/g, '出场$1');
  }
  return raw;
}

function shortText(card, meta) {
  var text = meta && meta.via === 'copy_trading'
    ? copyTradingCardDisplayText(card, meta)
  : splitCopyOpenNotionalMultipleLine(fullCardText(card)).text;
  if (text.length > 160) text = text.slice(0, 160) + '…';
  return text;
}

function yieldText(card, meta) {
  var hit = firstEntry(card, YIELD_KEYS);
  if (hit) {
    var raw = String(hit.value);
    if (hit.key === 'yield_pct' || hit.key === '收益率') return raw + '%';
    return raw;
  }
  if (meta.yield_pct != null && meta.yield_pct !== '' && (typeof meta.yield_pct === 'number' || typeof meta.yield_pct === 'string')) {
    return String(meta.yield_pct) + '%';
  }
  return '';
}

var CDP_PLATFORM_LABELS = {
  gate: 'Gate',
  okx: 'OKX',
  binance_square: '币安广场',
  bitget: 'Bitget',
  x: 'X / Twitter',
  twitter: 'X / Twitter'
};

export function parseCdpItemId(id, item) {
  var raw = typeof id === 'string' ? id : (item && typeof item.id === 'string' ? item.id : '');
  if (typeof raw !== 'string' || raw.indexOf('cdp:') !== 0) return null;
  var parts = raw.split(':');
  var event = parts[1] || '';
  var tail = parts.length >= 4 ? parts[parts.length - 1] : '';
  var jobId = parts.length >= 4 ? parts.slice(2, parts.length - 1).join(':') : (parts[2] || '');
  if (item) {
    var metaJob = String((metaOf(item).jobId || metaOf(item).job_id || '')).trim();
    if (metaJob) jobId = metaJob;
  }
  return { event: event, jobId: jobId, tail: tail };
}

function cdpNormalizeJobId(jobId) {
  return String(jobId || '').replace(/:/g, '-');
}

export function isCdpSourceItem(item) {
  return !!(item && item.source === AUTOSCRIPT_CDP_SOURCE.id);
}

export function cdpEventName(item) {
  var meta = metaOf(item);
  if (meta.event) return String(meta.event).trim();
  var parsed = parseCdpItemId(item && item.id, item);
  return parsed ? parsed.event : '';
}

/** 列表里只展示整次发布的 run_end；platform_ok/fail 等碎片仅用于汇总。 */
export function isCdpRunSummary(item) {
  return isCdpSourceItem(item) && cdpEventName(item) === 'run_end';
}

export function isCdpFeedFragment(item) {
  return isCdpSourceItem(item) && !isCdpRunSummary(item);
}

function cdpLabelPlatform(code) {
  var key = String(code == null ? '' : code).trim().toLowerCase();
  if (!key || key === '?' || key === 'all') return '';
  return CDP_PLATFORM_LABELS[key] || String(code).trim();
}

function cdpPickFields(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  return stringFrom(firstEntry(obj, keys));
}

function cdpMergeSiblingSignal(target, donor) {
  if (!donor || typeof donor !== 'object') return;
  var card = cardOf(donor);
  var meta = metaOf(donor);
  var nested = meta.signal && typeof meta.signal === 'object' && !Array.isArray(meta.signal) ? meta.signal : null;
  var snap = meta.card && typeof meta.card === 'object' && !Array.isArray(meta.card) ? meta.card : null;
  if (!target.channel) {
    target.channel = cdpPickFields(card, CHANNEL_KEYS)
      || cdpPickFields(nested, CHANNEL_KEYS)
      || cdpPickFields(snap, CHANNEL_KEYS)
      || String(meta.channel || meta.channelName || '').trim();
  }
  if (!target.symbol) {
    target.symbol = compactHintSymbol(
      cdpPickFields(card, SYMBOL_KEYS)
        || cdpPickFields(nested, SYMBOL_KEYS)
        || cdpPickFields(snap, SYMBOL_KEYS)
        || String(meta.symbol || '').trim()
    ) || cdpPickFields(card, SYMBOL_KEYS);
  }
  if (!target.direction) {
    target.direction = compactHintDirection(
      cdpPickFields(card, DIRECTION_KEYS)
        || cdpPickFields(nested, DIRECTION_KEYS)
        || cdpPickFields(snap, DIRECTION_KEYS)
        || String(meta.direction || '').trim()
    ) || cdpPickFields(card, DIRECTION_KEYS);
  }
  if (!target.openedRaw) {
    target.openedRaw = meta.cardOpenedAt || meta.openedAt || meta.signalAt || meta.orderTime
      || cdpPickFields(card, ['openedAt', 'cardOpenedAt', '开单时间', 'signalTime'])
      || cdpPickFields(nested, ['openedAt', 'cardOpenedAt', '开单时间', 'signalTime']);
  }
  if (!target.cardId) {
    target.cardId = cdpPickFields(card, ['cardId', '卡片']) || String(meta.cardId || '').trim();
  }
}

function cdpPlatformDetail(it, ev) {
  if (ev === 'platform_ok') return 'done';
  var view = describeItem(it, '');
  var st = String(view.status || metaOf(it).status || '').toLowerCase();
  if (st === 'ok' || st === 'success' || st === 'filled') return 'done';
  var reason = String(view.reason || '').trim();
  if (!reason || /^error$/i.test(reason) || st === 'fail' || st === 'failed' || st === 'error') {
    return 'error';
  }
  if (/发布成功|done/i.test(reason)) return 'done';
  return 'error';
}

function cdpReadPublishCounts(item) {
  var card = cardOf(item);
  var meta = metaOf(item);
  var sc = meta.successCount != null ? meta.successCount : meta.success_count;
  var tot = meta.total != null ? meta.total : meta.totalCount;
  if (sc != null && tot != null && isFinite(Number(sc)) && isFinite(Number(tot))) {
    return { success: Number(sc), total: Number(tot) };
  }
  var raw = cdpPickFields(card, ['text', 'body', 'message'])
    || cdpPickFields(card, TEXT_TITLE_KEYS)
    || shortText(card);
  var m = String(raw).match(/成功\s*(\d+)\s*\/\s*(\d+)/);
  if (m) return { success: Number(m[1]), total: Number(m[2]) };
  return null;
}

export function enrichCdpSignalFields(item, allItems) {
  var card = cardOf(item);
  var meta = metaOf(item);
  var nested = meta.signal && typeof meta.signal === 'object' && !Array.isArray(meta.signal) ? meta.signal : null;
  var snap = meta.card && typeof meta.card === 'object' && !Array.isArray(meta.card) ? meta.card : null;
  var parsed = parseCdpItemId(item && item.id, item);
  var jobId = parsed && parsed.jobId ? parsed.jobId : '';

  var channel = cdpPickFields(card, CHANNEL_KEYS)
    || cdpPickFields(nested, CHANNEL_KEYS)
    || cdpPickFields(snap, CHANNEL_KEYS)
    || String(meta.channel || meta.channelName || '').trim();
  var symbol = cdpPickFields(card, SYMBOL_KEYS)
    || cdpPickFields(nested, SYMBOL_KEYS)
    || cdpPickFields(snap, SYMBOL_KEYS)
    || String(meta.symbol || '').trim();
  var direction = cdpPickFields(card, DIRECTION_KEYS)
    || cdpPickFields(nested, DIRECTION_KEYS)
    || cdpPickFields(snap, DIRECTION_KEYS)
    || String(meta.direction || '').trim();
  symbol = compactHintSymbol(symbol) || symbol;
  direction = compactHintDirection(direction) || direction;

  var openedRaw = meta.cardOpenedAt || meta.openedAt || meta.signalAt || meta.orderTime
    || cdpPickFields(card, ['openedAt', 'cardOpenedAt', '开单时间', 'signalTime'])
    || cdpPickFields(nested, ['openedAt', 'cardOpenedAt', '开单时间', 'signalTime']);
  var cardId = cdpPickFields(card, ['cardId', '卡片'])
    || String(meta.cardId || '').trim();

  if (allItems && jobId) {
    var bucket = { channel: channel, symbol: symbol, direction: direction, openedRaw: openedRaw, cardId: cardId };
    for (var s = 0; s < allItems.length; s++) {
      var sib = allItems[s];
      if (!sib || sib === item) continue;
      var pj = parseCdpItemId(sib.id, sib);
      if (!pj || cdpNormalizeJobId(pj.jobId) !== cdpNormalizeJobId(jobId)) continue;
      cdpMergeSiblingSignal(bucket, sib);
    }
    channel = bucket.channel;
    symbol = bucket.symbol;
    direction = bucket.direction;
    openedRaw = bucket.openedRaw;
    cardId = bucket.cardId;
  }

  if (allItems && (!channel || !symbol || !direction || !openedRaw) && cardId) {
    for (var i = 0; i < allItems.length; i++) {
      var it = allItems[i];
      if (!it || it.source !== AUTOSCRIPT_CARD_SOURCE.id) continue;
      var cid = cdpPickFields(cardOf(it), ['cardId', '卡片']) || String(metaOf(it).cardId || '').trim();
      if (cid !== cardId && String(it.id) !== 'card:' + cardId && !String(it.id).endsWith(':' + cardId)) continue;
      var linked = describeItem(it, '');
      if (!channel) channel = linked.channel;
      if (!symbol) symbol = compactHintSymbol(linked.symbol) || linked.symbol;
      if (!direction) direction = compactHintDirection(linked.direction) || linked.direction;
      if (!openedRaw && linked.time) openedRaw = linked.time;
      break;
    }
  }

  var openedAt = '';
  if (openedRaw) {
    var ts = itemTimestampMs({ createdAt: openedRaw });
    openedAt = isFinite(ts) ? formatTime(new Date(ts).toISOString()) : String(openedRaw);
  }
  return {
    channel: channel,
    symbol: symbol,
    direction: direction,
    openedAt: openedAt,
    cardId: cardId,
    jobId: jobId
  };
}

export function cdpSignalMissingHint(signal) {
  if (!signal) return '';
  var miss = [];
  if (!signal.channel) miss.push('频道');
  if (!signal.symbol) miss.push('币种');
  if (!signal.direction) miss.push('方向');
  if (!signal.openedAt) miss.push('开单时间');
  if (!miss.length) return '';
  return '待补：' + miss.join('、') + '（3852 run_end 需带 signal/card 或 cardId）';
}

export function formatCdpRunMainLine(signal) {
  if (!signal) signal = {};
  var channel = signal.channel ? truncateChannelName(signal.channel) : '—';
  var symbol = signal.symbol || '—';
  var direction = signal.direction || '—';
  var opened = signal.openedAt ? signal.openedAt : '—';
  var line = channel + ' · ' + symbol + ' · ' + direction + ' · 开单 ' + opened;
  var cid = String(signal.cardId || '').trim();
  if (cid) line += ' · #' + cid;
  return line;
}

export function buildCdpPlatformSummary(item, allItems) {
  var parsed = parseCdpItemId(item && item.id, item);
  var jobId = parsed && parsed.jobId ? parsed.jobId : '';
  var meta = metaOf(item);
  var lines = [];
  var byCode = Object.create(null);

  (allItems || []).forEach(function (it) {
    if (!isCdpSourceItem(it)) return;
    var pi = parseCdpItemId(it.id, it);
    if (!pi || !pi.jobId) return;
    if (jobId && cdpNormalizeJobId(pi.jobId) !== cdpNormalizeJobId(jobId)) return;
    var ev = cdpEventName(it);
    if (ev !== 'platform_ok' && ev !== 'platform_fail' && ev !== 'platform_skip') return;
    var code = (pi.tail || describeItem(it, '').platform || '').trim();
    var label = cdpLabelPlatform(code) || code;
    var mark = ev === 'platform_ok' ? '✓' : (ev === 'platform_fail' ? '✗' : '–');
    var detail = cdpPlatformDetail(it, ev);
    byCode[code || label] = mark + ' ' + label + '：' + detail;
  });

  ['gate', 'okx', 'binance_square', 'bitget', 'x', 'twitter'].forEach(function (code) {
    if (byCode[code]) {
      lines.push(byCode[code]);
      delete byCode[code];
    }
  });
  Object.keys(byCode).sort().forEach(function (code) { lines.push(byCode[code]); });

  var counts = cdpReadPublishCounts(item);
  if (counts) {
    lines.unshift('发布汇总 · 成功 ' + counts.success + '/' + counts.total);
  }

  if (!lines.length && Array.isArray(meta.platforms)) {
    meta.platforms.forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      var name = cdpLabelPlatform(row.platform || row.name) || String(row.platform || row.name || '');
      var ok = row.ok === true || row.status === 'ok' || row.status === 'success';
      lines.push((ok ? '✓ ' : '✗ ') + name);
    });
  }

  if (!lines.length) {
    var fallback = shortText(cardOf(item)).replace(/发布结束\s*/g, '').trim();
    if (fallback) lines.push(fallback);
  }
  return lines.join('\n');
}

export function formatFeedOriginLabel(raw) {
  var s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return '';
  if (s === 'tg' || s.indexOf('telegram') >= 0) return 'Telegram';
  if (s.indexOf('kolvip') >= 0) return 'KOLVIP';
  if (s.indexOf('discord') >= 0) return 'Discord';
  if (s.indexOf('binance') >= 0 || s === 'copy' || s.indexOf('copy_') === 0) return '币安带单';
  return String(raw).trim();
}

/** 信号卡片 / 挂单 / CDP 的 kolvip·telegram 等来源标签 */
export function normChanLabel(s) {
  return String(s == null ? '' : s).replace(/\s+/g, '').trim();
}

export function resolveFeedOrigin(item) {
  if (!item || typeof item !== 'object') return '';
  var meta = metaOf(item);
  var card = cardOf(item);
  var keys = ['signalOrigin', 'feedOrigin', 'origin', 'sourceType', 'source_type'];
  var i;
  for (i = 0; i < keys.length; i++) {
    var v = meta[keys[i]] != null ? meta[keys[i]] : card[keys[i]];
    var label = formatFeedOriginLabel(v);
    if (label) return label;
  }
  var src = String(item.source || '');
  if (src.indexOf('tg_') === 0) return 'Telegram';
  if (src.indexOf('kolvip_') === 0) return 'KOLVIP';
  if (src.indexOf('strategy_') === 0) return '策略';
  if (meta.telegramChatId) return 'Telegram';
  var cid = String(meta.channelId || '').trim();
  if (/^kolvip/i.test(cid) || cid.indexOf('kolvip-scan-') === 0) return 'KOLVIP';
  if (/^-?\d{10,}$/.test(cid)) return 'Telegram';
  return '';
}

export function describeItem(item, sourceName) {
  var card = cardOf(item);
  var meta = metaOf(item);
  var channel = stringFrom(firstEntry(card, CHANNEL_KEYS));
  if (!channel && meta.channel) channel = stringFrom(meta.channel);
  var tsMs = itemTimestampMs(item);
  var timeIso = isFinite(tsMs) ? new Date(tsMs).toISOString() : (item && typeof item.createdAt === 'string' ? item.createdAt : '');
  var srcLabel = sourceName || (item && item.source) || '';
  if (channel && srcLabel && normChanLabel(channel) === normChanLabel(srcLabel)) channel = '';
  return {
    id: item && typeof item.id === 'string' ? item.id : '',
    time: timeIso,
    sourceName: sourceName || (item && item.source) || '',
    feedOrigin: resolveFeedOrigin(item),
    channel: channel,
    symbol: stringFrom(firstEntry(card, SYMBOL_KEYS)),
    direction: stringFrom(firstEntry(card, DIRECTION_KEYS)),
    price: stringFrom(firstEntry(card, PRICE_KEYS)),
    yieldValue: yieldText(card, meta),
    text: shortText(card, meta),
    openNotionalMultiple: splitCopyOpenNotionalMultipleLine(fullCardText(card)).multiple,
    via: meta.via === 'ocr' || meta.via === 'text' ? meta.via : (meta.via === 'copy_trading' ? 'copy' : ''),
    isClose: !!meta.isClose || meta.event === 'copy_close' || meta.event === 'copy_settled',
    interval: stringFrom(firstEntry(card, ['interval', '周期'])) || String(meta.interval || '').trim(),
    volumeSurge: stringFrom(firstEntry(card, ['volumeSurgeLabel', '是否放量'])) || String(meta.volumeSurgeLabel || '').trim(),
    pattern: stringFrom(firstEntry(card, ['pattern', '形态'])) || String(meta.pattern || '').trim(),
    kind: String(meta.kind || meta.via || '').trim(),
    status: stringFrom(firstEntry(card, ['status', '状态'])) || String(meta.result || meta.status || '').trim(),
    exchange: stringFrom(firstEntry(card, ['exchange', '交易所'])) || String(meta.exchange || '').trim(),
    platform: stringFrom(firstEntry(card, ['platform', '平台'])) || String(meta.platform || '').trim(),
    reason: stringFrom(firstEntry(card, ['reason', '原因'])) || String(meta.reason || '').trim(),
    entry: (meta.via === 'copy_trading' && (meta.isClose || meta.event === 'copy_close' || meta.event === 'copy_settled'))
      ? ''
      : (stringFrom(firstEntry(card, ENTRY_KEYS)) || String(meta.entry || '').trim()),
    cardId: stringFrom(firstEntry(card, ['cardId', '卡片'])) || String(meta.cardId || '').trim()
  };
}

var dateTimeFormatCache = Object.create(null);

function dateTimeFormatCacheKey(locale, zone, optionTag) {
  return locale + '\x1e' + zone + '\x1e' + optionTag;
}

function cachedDateTimeFormat(locale, zone, options, optionTag) {
  var key = dateTimeFormatCacheKey(locale, zone, optionTag);
  var hit = dateTimeFormatCache[key];
  if (hit) return hit;
  var fmt = new Intl.DateTimeFormat(locale, options);
  dateTimeFormatCache[key] = fmt;
  return fmt;
}

/** @param {string} iso
 *  @param {string} [timeZone] */
export function formatTime(iso, timeZone) {
  var d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso || '');
  var zone = timeZone || DISPLAY_TIME_ZONE;
  var parts = cachedDateTimeFormat('en-GB', zone, {
    timeZone: zone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }, 'mdHm-h23').formatToParts(d);
  var month = '';
  var day = '';
  var hour = '';
  var minute = '';
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
    else if (part.type === 'hour') hour = part.value;
    else if (part.type === 'minute') minute = part.value;
  }
  return month + '-' + day + ' ' + hour + ':' + minute;
}

/** Test hook: count of cached Intl.DateTimeFormat instances. */
export function dateTimeFormatCacheSize() {
  return Object.keys(dateTimeFormatCache).length;
}

/** Test hook: drop cached formatters. */
export function clearDateTimeFormatCache() {
  dateTimeFormatCache = Object.create(null);
}

/** Unset or unknown values use today from 00:00 Asia/Hong_Kong. */
export function parseRangeKey(raw) {
  var s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (s === 'all') return 'week';
  if (s === 'today' || s === '24h' || s === 'week' || s === '30d') return s;
  return DEFAULT_ITEM_RANGE;
}

export function rangeOptionLabel(rangeKey) {
  var key = parseRangeKey(rangeKey);
  for (var i = 0; i < ITEM_RANGE_OPTIONS.length; i++) {
    if (ITEM_RANGE_OPTIONS[i].id === key) return ITEM_RANGE_OPTIONS[i].name;
  }
  return ITEM_RANGE_OPTIONS[0].name;
}

/** Start of the calendar day in Asia/Hong_Kong (no DST, UTC+8). */
export function startOfHongKongDay(now) {
  var d = now instanceof Date ? now : new Date(now || Date.now());
  if (isNaN(d.getTime())) d = new Date();
  var day = cachedDateTimeFormat('en-CA', DISPLAY_TIME_ZONE, {
    timeZone: DISPLAY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }, 'ymd').format(d);
  return new Date(day + 'T00:00:00+08:00').getTime();
}

export function rangeStartMs(rangeKey, now) {
  var key = parseRangeKey(rangeKey);
  var at = now instanceof Date ? now.getTime() : (now != null ? Number(now) : Date.now());
  if (!isFinite(at)) at = Date.now();
  if (key === 'all') return 0;
  if (key === '24h') return at - 24 * 60 * 60 * 1000;
  if (key === 'week') return at - 7 * 24 * 60 * 60 * 1000;
  if (key === '30d') return at - 30 * 24 * 60 * 60 * 1000;
  return startOfHongKongDay(at);
}

export function itemTimestampMs(item) {
  if (!item || typeof item !== 'object') return NaN;
  var meta = item.meta && typeof item.meta === 'object' ? item.meta : null;
  var card = item.card && typeof item.card === 'object' ? item.card : null;
  var raw = null;
  if (meta && meta.messageCreatedAtMs != null && isFinite(Number(meta.messageCreatedAtMs)) && Number(meta.messageCreatedAtMs) > 0) {
    raw = Number(meta.messageCreatedAtMs);
  }
  if (raw == null || raw === '') raw = item.createdAt;
  if (raw == null || raw === '') raw = item.created_at;
  if (raw == null || raw === '') raw = meta && meta.signalAt != null ? meta.signalAt : null;
  if (raw == null || raw === '') raw = card && card.signalAt != null ? card.signalAt : null;
  if ((raw == null || raw === '') && meta && meta.timeMs != null) raw = meta.timeMs;
  if (typeof raw === 'number' && isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw) {
    var ts = Date.parse(raw);
    if (isFinite(ts)) return ts;
    var asNum = Number(raw);
    if (isFinite(asNum) && asNum > 0) return asNum < 1e12 ? asNum * 1000 : asNum;
  }
  return NaN;
}

export function isSignalCard(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.source === AUTOSCRIPT_CARD_SOURCE.id) return true;
  var meta = metaOf(item);
  var kind = String(meta.kind || '').trim();
  var via = String(meta.via || '').trim();
  return kind === 'card' || via === 'card';
}

export function latestSignalCard(items) {
  var list = Array.isArray(items) ? items : [];
  var best = null;
  var bestTs = -Infinity;
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!isSignalCard(item)) continue;
    var ts = itemTimestampMs(item);
    if (!isFinite(ts)) ts = -1;
    var preferSource = best && ts === bestTs
      && item.source === AUTOSCRIPT_CARD_SOURCE.id
      && best.source !== AUTOSCRIPT_CARD_SOURCE.id;
    if (!best || ts > bestTs || preferSource) {
      best = item;
      bestTs = ts;
    }
  }
  return best;
}

/** Compact footer hint for the newest 信号卡片. Missing fields are omitted; entry is used when no current price exists. */
/** First 5 Unicode code points; longer names get a trailing '...'. Blank names stay blank. */
export function truncateChannelName(name) {
  var raw = String(name == null ? '' : name).trim();
  if (!raw) return '';
  var chars = [...raw];
  if (chars.length <= 5) return chars.join('');
  return chars.slice(0, 5).join('') + '...';
}

/** Compact ticker only (BTC, ETHUSDT, XAU/USD). Paragraphs are rejected. */
export function compactHintSymbol(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^[A-Za-z0-9.$/_-]{1,16}$/.test(s)) return s;
  return '';
}

/** Compact 多/空/做多/LONG etc. Extracts a leading token; rejects a raw paragraph. */
export function compactHintDirection(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  var longTok = s.match(/^(做多|做空|多单|空单|long|short|buy|sell)/i);
  if (longTok) {
    var rest = s.slice(longTok[0].length);
    if (!rest || /^[\s，,。；;：:、]/.test(rest)) return longTok[0];
    return '';
  }
  var shortTok = s.match(/^(多|空)(?=$|[\s，,。；;：:、])/);
  if (shortTok) return shortTok[1];
  return '';
}

/**
 * Short numeric price or range only. If entry is a long brief, take a range
 * clearly at the start (e.g. 当前5.84-5.89附近…). Never keep 止盈/止损/理由/仓位.
 */
export function compactHintPrice(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/止盈|止损|理由|仓位|信心度|倍数|点位/.test(s) || [...s].length > 24) {
    var start = s.replace(/^当前/, '');
    var m = start.match(/^(\d+(?:\.\d+)?)(\s*[-–~至到]\s*)(\d+(?:\.\d+)?)/);
    if (m) return m[1] + '-' + m[3];
    var one = start.match(/^(\d+(?:\.\d+)?)/);
    if (one && [...one[1]].length <= 12) return one[1];
    return '';
  }
  if (/^\d+(?:\.\d+)?(?:\s*[-–~至到]\s*\d+(?:\.\d+)?)?$/.test(s)) return s;
  return '';
}

export function formatLatestCardHint(item) {
  if (!item) return '';
  var view = describeItem(item, '');
  var symbol = compactHintSymbol(view.symbol);
  var direction = compactHintDirection(view.direction);
  if (!symbol || !direction) return '';
  var parts = [];
  var channel = truncateChannelName(view.channel);
  if (channel) parts.push(channel);
  parts.push(symbol);
  var price = compactHintPrice(view.price || view.entry);
  if (price) parts.push(price);
  parts.push(direction);
  var ts = itemTimestampMs(item);
  var time = isFinite(ts) ? formatTime(new Date(ts).toISOString()) : (view.time ? formatTime(view.time) : '');
  if (time) parts.push(time);
  return parts.join(' · ');
}

export function itemInRange(item, rangeKey, now) {
  var key = parseRangeKey(rangeKey);
  if (key === 'all') return true;
  var ts = itemTimestampMs(item);
  if (!isFinite(ts)) return false;
  return ts >= rangeStartMs(key, now);
}

export function filterItemsByRange(items, rangeKey, now) {
  var key = parseRangeKey(rangeKey);
  if (key === 'all') return (items || []).slice();
  return (items || []).filter(function (item) { return itemInRange(item, key, now); });
}

var SETTLED_TRADE_STATUS = Object.freeze({
  closed: true,
  settled: true,
  win: true,
  loss: true,
  won: true,
  lost: true,
  breakeven: true,
  be: true,
  tp: true,
  sl: true,
  take_profit: true,
  stop_loss: true,
  stopped: true,
  closed_win: true,
  closed_loss: true,
  takeprofit: true,
  stoploss: true
});

var OPEN_TRADE_STATUS = Object.freeze({
  pending: true,
  open: true,
  new: true,
  active: true,
  tpsl_set: true,
  placing: true,
  submitted: true,
  partial: true,
  filled: true,
  failed: true,
  cancelled: true,
  canceled: true,
  skip: true,
  skipped: true,
  unfilled: true
});

var R_MULTIPLE_KEYS = ['rMultiple', 'r_multiple', 'r_mult', 'actual_r', 'actualR', 'expectancyR', 'rr', 'r'];
var CATALOG_WIN_RATE_KEYS = ['win_rate', 'winRate', 'win_pct', 'winPct', 'winrate'];
var CATALOG_TOTAL_R_KEYS = ['total_r', 'totalR', 'total_r_mult', 'r_total', 'expectancy_r', 'expectancyR'];
var CATALOG_SETTLED_KEYS = ['settled', 'settled_count', 'trade_count', 'trades', 'samples', 'count'];
var CATALOG_WINS_KEYS = ['wins', 'win_count', 'win_trades'];
var CATALOG_RANGE_ALIASES = Object.freeze({
  today: ['today', 'day', '1d'],
  '24h': ['24h', '24hours'],
  week: ['week', '7d', '7days'],
  '30d': ['30d', '30days', 'days', 'rank', 'rank_days', 'default', 'recent'],
  all: ['all', 'lifetime', 'total']
});
var REALIZED_PNL_USD_KEYS = ['realizedPnl', 'realized_pnl', 'pnlUsd', 'pnl_usd', 'profitUsd'];
var REALIZED_PNL_PCT_KEYS = ['pnlPct', 'pnl_pct', 'yield_pct', 'yield', '收益率'];
var INITIAL_RISK_USD_KEYS = ['initialRisk', 'initial_risk', 'riskUsd', 'risk_usd', 'stopRisk'];
var INITIAL_RISK_PCT_KEYS = ['riskPct', 'risk_pct', 'stopPct', 'stop_pct'];
var REALIZED_PNL_ANY_KEYS = REALIZED_PNL_USD_KEYS.concat(REALIZED_PNL_PCT_KEYS, ['pnl', 'profit']);
var PRICE_FIELD_KEYS = ['entryPrice', 'entry', 'stopPrice', 'stop', 'stopLoss'];
var OUTCOME_KEYS = ['outcome', 'result', 'tradeResult', 'trade_result'];

/** Parse a numeric trade field; strips % and common separators. */
export function parseTradeNumber(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number' && isFinite(raw)) return raw;
  var s = String(raw).trim().replace(/,/g, '');
  if (!s) return null;
  s = s.replace(/%$/, '');
  var num = Number(s);
  if (isFinite(num)) return num;
  var m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  num = Number(m[0]);
  return isFinite(num) ? num : null;
}

function pickTradeNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (var i = 0; i < keys.length; i++) {
    var v = parseTradeNumber(obj[keys[i]]);
    if (v != null) return v;
  }
  return null;
}

function tradeStatusToken(item) {
  var view = describeItem(item, '');
  return String(view.status || metaOf(item).status || '').trim().toLowerCase();
}

function tradeOutcomeToken(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var raw = '';
  var i;
  for (i = 0; i < OUTCOME_KEYS.length; i++) {
    if (meta[OUTCOME_KEYS[i]] != null && meta[OUTCOME_KEYS[i]] !== '') {
      raw = meta[OUTCOME_KEYS[i]];
      break;
    }
    if (card[OUTCOME_KEYS[i]] != null && card[OUTCOME_KEYS[i]] !== '') {
      raw = card[OUTCOME_KEYS[i]];
      break;
    }
  }
  var s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!s) return '';
  if (s === 'win' || s === 'won' || s === 'profit' || s === '盈利' || s === '胜') return 'win';
  if (s === 'loss' || s === 'lost' || s === 'lose' || s === '亏损' || s === '负') return 'loss';
  if (s === 'breakeven' || s === 'be' || s === '平') return 'breakeven';
  return '';
}

function finiteRealizedPnl(item) {
  var pnl = pickTradeNumber(metaOf(item), REALIZED_PNL_ANY_KEYS);
  if (pnl != null) return pnl;
  return pickTradeNumber(cardOf(item), REALIZED_PNL_ANY_KEYS);
}

function finiteScalarPriceField(obj, key) {
  if (!obj || obj[key] == null || obj[key] === '') return null;
  var s = String(obj[key]).trim();
  if (!s || [...s].length > 24) return null;
  if (/止盈|止损|理由|仓位|信心度|倍数|点位/.test(s)) return null;
  if (!/^-?\d+(?:\.\d+)?%?$/.test(s.replace(/,/g, ''))) return null;
  var n = parseTradeNumber(s);
  return n != null && n > 0 ? n : null;
}

function tradeEntryStopPrices(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var entry = finiteScalarPriceField(meta, 'entryPrice')
    || finiteScalarPriceField(meta, 'entry')
    || finiteScalarPriceField(card, 'entryPrice')
    || finiteScalarPriceField(card, 'entry');
  var stop = finiteScalarPriceField(meta, 'stopPrice')
    || finiteScalarPriceField(meta, 'stop')
    || finiteScalarPriceField(meta, 'stopLoss')
    || finiteScalarPriceField(card, 'stopPrice')
    || finiteScalarPriceField(card, 'stop')
    || finiteScalarPriceField(card, 'stopLoss');
  return { entry: entry, stop: stop };
}

function finiteRealizedPnlUsd(item) {
  var pnl = pickTradeNumber(metaOf(item), REALIZED_PNL_USD_KEYS);
  if (pnl != null) return pnl;
  return pickTradeNumber(cardOf(item), REALIZED_PNL_USD_KEYS);
}

function finiteRealizedPnlPct(item) {
  var pnl = pickTradeNumber(metaOf(item), REALIZED_PNL_PCT_KEYS);
  if (pnl != null) return pnl;
  return pickTradeNumber(cardOf(item), REALIZED_PNL_PCT_KEYS);
}

function finiteInitialRiskUsd(item) {
  var risk = pickTradeNumber(metaOf(item), INITIAL_RISK_USD_KEYS);
  if (risk != null && risk > 0) return risk;
  risk = pickTradeNumber(cardOf(item), INITIAL_RISK_USD_KEYS);
  if (risk != null && risk > 0) return risk;
  var prices = tradeEntryStopPrices(item);
  var meta = metaOf(item);
  var card = cardOf(item);
  var qty = parseTradeNumber(meta.qty || meta.size || meta.quantity || card.qty || card.size);
  if (prices.entry != null && prices.stop != null && qty != null && qty > 0) {
    return Math.abs(prices.entry - prices.stop) * qty;
  }
  return null;
}

/** Percent risk: riskPct fields, or |entry − stop| / entry as percent points (×100). */
function finiteInitialRiskPct(item) {
  var risk = pickTradeNumber(metaOf(item), INITIAL_RISK_PCT_KEYS);
  if (risk != null && risk > 0) return risk;
  risk = pickTradeNumber(cardOf(item), INITIAL_RISK_PCT_KEYS);
  if (risk != null && risk > 0) return risk;
  var prices = tradeEntryStopPrices(item);
  if (prices.entry != null && prices.stop != null) {
    return Math.abs(prices.entry - prices.stop) / Math.abs(prices.entry) * 100;
  }
  return null;
}

/**
 * Per-trade R multiple: payload rMultiple / r_* first; else realized PnL ÷ initial risk when both exist.
 * USD and percent channels are kept separate — never divide percent PnL by USD risk or vice versa.
 */
export function tradeRMultipleValue(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var i;
  for (i = 0; i < R_MULTIPLE_KEYS.length; i++) {
    var key = R_MULTIPLE_KEYS[i];
    var direct = parseTradeNumber(meta[key] != null ? meta[key] : card[key]);
    if (direct != null) return direct;
  }
  var pnlUsd = finiteRealizedPnlUsd(item);
  var riskUsd = finiteInitialRiskUsd(item);
  if (pnlUsd != null) {
    if (riskUsd != null && riskUsd > 0) return pnlUsd / riskUsd;
    return null;
  }
  var pnlPct = finiteRealizedPnlPct(item);
  var riskPct = finiteInitialRiskPct(item);
  if (pnlPct != null && riskPct != null && riskPct > 0) return pnlPct / riskPct;
  return null;
}

/** Count only settled/evaluated trades; skip pending open signals and unfilled orders. */
export function isSettledEvaluatedTrade(item) {
  if (!item || !isTradeCard(item) || isCdpFeedFragment(item)) return false;
  var meta = metaOf(item);
  var status = tradeStatusToken(item);
  if (meta.settled === true || meta.evaluated === true) return true;
  if (meta.event === 'copy_settled') return true;
  if (OPEN_TRADE_STATUS[status]) return false;
  if (SETTLED_TRADE_STATUS[status]) return true;
  var outcome = tradeOutcomeToken(item);
  if (outcome) return true;
  var view = describeItem(item, '');
  if (view.isClose) {
    if (finiteRealizedPnl(item) != null || tradeRMultipleValue(item) != null || outcome) return true;
    if (meta.event === 'copy_settled') return true;
    return false;
  }
  if (tradeRMultipleValue(item) != null && SETTLED_TRADE_STATUS[status]) return true;
  return false;
}

export function isSettledTradeWin(item) {
  if (!isSettledEvaluatedTrade(item)) return false;
  var outcome = tradeOutcomeToken(item);
  if (outcome === 'win') return true;
  if (outcome === 'loss' || outcome === 'breakeven') return false;
  var pnl = finiteRealizedPnl(item);
  if (pnl != null) return pnl > 0;
  var r = tradeRMultipleValue(item);
  if (r != null) return r > 0;
  return false;
}

function copyTradingDedupeKey(item) {
  if (!item) return '';
  var meta = metaOf(item);
  if (meta.via !== 'copy_trading' && String(item.source || '').indexOf('copy_lead_') !== 0) return '';
  var card = cardOf(item);
  var i;
  var roundKeys = ['copyRoundId', 'copy_round_id', 'roundId', 'round_id', 'tradeId', 'trade_id', 'dedupeKey', 'dedupe_key'];
  for (i = 0; i < roundKeys.length; i++) {
    var round = String(meta[roundKeys[i]] != null ? meta[roundKeys[i]] : '').trim();
    if (round) return String(item.source || '') + ':round:' + round;
  }
  var cardId = String(meta.cardId != null && meta.cardId !== '' ? meta.cardId : (card.cardId || '')).trim();
  if (cardId) return String(item.source || '') + ':card:' + cardId;
  var sym = String(card.symbol || card.pair || '').trim().toUpperCase();
  var dir = String(card.direction || card.side || '').trim().toUpperCase();
  if (sym && dir) {
    return String(item.source || '') + ':sig:' + sym + ':' + dir + ':' + String(meta.event || meta.isClose || '');
  }
  return '';
}

function copyTradingItemRank(item) {
  var meta = metaOf(item);
  var settled = isSettledEvaluatedTrade(item) ? 4 : 0;
  var close = meta.isClose || meta.event === 'copy_settled' || meta.event === 'copy_close' ? 2 : 0;
  var ts = itemTimestampMs(item);
  if (!isFinite(ts)) ts = 0;
  return settled + close + ts / 1e15;
}

function normalizeTelegramCardBodyForDedupe(card) {
  return String(fullCardText(card) || card.title || '')
    .replace(/卡片\s*#\s*\d+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

function telegramCardDisplayDedupeKey(item) {
  if (!item || prioritySourceTab(item.source) !== 'telegram') return '';
  var meta = metaOf(item);
  var card = cardOf(item);
  var isCard = meta.kind === 'card' || meta.via === 'card';
  var hash = String(meta.sourceTextHash || meta.source_text_hash || '').trim();
  if (hash) return String(item.source) + ':hash:' + hash;
  var sym = String(card.symbol || '').trim().toUpperCase();
  var dir = String(card.direction || '').trim();
  var body = normalizeTelegramCardBodyForDedupe(card);
  if (isCard && sym && body) return String(item.source) + ':sig:' + sym + ':' + body;
  var msg = String(meta.messageId || '').trim();
  if (msg) return String(item.source) + ':msg:' + msg;
  if (sym && body) return String(item.source) + ':sig:' + sym + ':' + body;
  var internal = String(meta.internalCardId || '').trim();
  if (internal) return String(item.source) + ':id:' + internal;
  var cid = String(meta.cardId || card.cardId || '').trim();
  if (cid) return String(item.source) + ':cid:' + cid;
  return '';
}

function telegramCardDisplayRank(item) {
  var meta = metaOf(item);
  var st = String(meta.status || '').toLowerCase();
  var active = st === 'active' ? 4 : st === 'archived' ? 1 : 2;
  var internal = Number(meta.internalCardId);
  var ts = itemTimestampMs(item);
  if (!isFinite(ts)) ts = 0;
  return active * 1e16 + (isFinite(internal) ? internal : 0) * 1e6 + ts;
}

export function dedupeTelegramCardDisplayItems(items) {
  var list = items || [];
  var winners = Object.create(null);
  var keyed = Object.create(null);
  list.forEach(function (item) {
    if (!item) return;
    var key = telegramCardDisplayDedupeKey(item);
    if (!key) return;
    keyed[key] = true;
    var prev = winners[key];
    if (!prev || telegramCardDisplayRank(item) >= telegramCardDisplayRank(prev)) winners[key] = item;
  });
  if (!Object.keys(winners).length) return list.slice();
  var used = Object.create(null);
  var out = [];
  list.forEach(function (item) {
    if (!item) return;
    var key = telegramCardDisplayDedupeKey(item);
    if (!key) {
      out.push(item);
      return;
    }
    if (used[key]) return;
    used[key] = true;
    out.push(winners[key] || item);
  });
  return out;
}

/** Display-only: merge same-lead copy legs within this window in the bubble list. */
export var COPY_TRADING_DISPLAY_MERGE_WINDOW_MS = 60 * 60 * 1000;

export function isCopyTradingQueueItem(item) {
  if (!item || typeof item !== 'object') return false;
  var meta = metaOf(item);
  if (meta.via === 'copy_trading') return true;
  return String(item.source || '').indexOf('copy_lead_') === 0;
}

function normalizeCopyTradingSideToken(item) {
  var view = describeItem(item, '');
  var dir = compactHintDirection(view.direction) || String(view.direction || '').trim();
  var d = dir.toLowerCase();
  if (/^(做多|多单|long|buy)$/.test(d) || d === '多') return 'long';
  if (/^(做空|空单|short|sell)$/.test(d) || d === '空') return 'short';
  var card = cardOf(item);
  var raw = String(card.side != null ? card.side : card.direction || '').trim().toLowerCase();
  if (/long|buy|做多|多/.test(raw)) return 'long';
  if (/short|sell|做空|空/.test(raw)) return 'short';
  return raw || 'unknown';
}

function copyTradingActionBucket(item) {
  var meta = metaOf(item);
  if (meta.event === 'copy_settled') return 'settled';
  if (meta.isClose || meta.event === 'copy_close') return 'close';
  return 'open';
}

export function copyTradingDisplayMergeKey(item) {
  var view = describeItem(item, '');
  var sym = compactHintSymbol(view.symbol) || String(cardOf(item).symbol || '').trim();
  sym = sym ? sym.toUpperCase() : '';
  return String(item.source || '').trim() + '|'
    + sym + '|'
    + normalizeCopyTradingSideToken(item) + '|'
    + copyTradingActionBucket(item);
}

/**
 * Greedy time-chain clustering per merge key (earliest leg stays visible; later legs folded).
 * Mixed-lead feeds may interleave rows in time order; clustering never crosses keys.
 */
export function mergeNearbyCopyTradingForDisplay(items, options) {
  var windowMs = options && options.windowMs != null
    ? Number(options.windowMs)
    : COPY_TRADING_DISPLAY_MERGE_WINDOW_MS;
  if (!isFinite(windowMs) || windowMs <= 0) windowMs = COPY_TRADING_DISPLAY_MERGE_WINDOW_MS;
  var list = (items || []).slice();
  var mergeById = Object.create(null);
  if (list.length < 2) return { items: list, mergeById: mergeById };

  var copyRows = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!isCopyTradingQueueItem(item)) continue;
    var ts = itemTimestampMs(item);
    if (!isFinite(ts)) continue;
    copyRows.push({ item: item, ts: ts, key: copyTradingDisplayMergeKey(item) });
  }
  if (copyRows.length < 2) return { items: list, mergeById: mergeById };

  var byKey = Object.create(null);
  for (var j = 0; j < copyRows.length; j++) {
    var row = copyRows[j];
    if (!byKey[row.key]) byKey[row.key] = [];
    byKey[row.key].push(row);
  }

  var clusters = [];
  Object.keys(byKey).forEach(function (key) {
    var rows = byKey[key].slice().sort(function (a, b) {
      if (a.ts === b.ts) return 0;
      return a.ts < b.ts ? -1 : 1;
    });
    var keyClusters = [];
    for (var k = 0; k < rows.length; k++) {
      var leg = rows[k];
      var cluster = keyClusters.length ? keyClusters[keyClusters.length - 1] : null;
      if (cluster && leg.ts - cluster.lastTs <= windowMs) {
        cluster.legs.push(leg);
        cluster.lastTs = leg.ts;
      } else {
        keyClusters.push({ key: key, lastTs: leg.ts, legs: [leg] });
      }
    }
    clusters = clusters.concat(keyClusters);
  });

  var hideIds = Object.create(null);
  clusters.forEach(function (cluster) {
    if (!cluster.legs || cluster.legs.length < 2) return;
    var legs = cluster.legs;
    var head = legs[0].item;
    var latest = legs[legs.length - 1];
    mergeById[head.id] = {
      extraLegs: legs.length - 1,
      latestAtMs: latest.ts,
      legIds: legs.map(function (leg) { return leg.item.id; })
    };
    for (var k = 1; k < legs.length; k++) hideIds[legs[k].item.id] = true;
  });

  if (!Object.keys(hideIds).length) return { items: list, mergeById: mergeById };
  var out = list.filter(function (it) { return it && !hideIds[it.id]; });
  return { items: out, mergeById: mergeById };
}

/** Simplified Chinese add-on marker, e.g. （+1）12-01 21:39 */
export function formatCopyTradingAddOnMarker(mergeMeta) {
  if (!mergeMeta || mergeMeta.extraLegs < 1 || !isFinite(mergeMeta.latestAtMs)) return '';
  var time = formatTime(new Date(mergeMeta.latestAtMs).toISOString());
  return '（+' + mergeMeta.extraLegs + '）' + time;
}

/** 同 lead+币+方向 的持仓腿数追踪键（开/平共用，不含 action 分桶） */
export function copyTradingPositionKey(item) {
  if (!isCopyTradingQueueItem(item)) return '';
  var view = describeItem(item, '');
  var sym = compactHintSymbol(view.symbol) || String(cardOf(item).symbol || '').trim();
  sym = sym ? sym.toUpperCase() : '';
  return String(item.source || '').trim() + '|' + sym + '|' + normalizeCopyTradingSideToken(item);
}

/** 本笔平仓后仓位倍数余额占比低于此阈值时，视为全部平仓。 */
export var COPY_POSITION_REMAINING_FULL_THRESHOLD = 0.2;

function parseCopyItemNotionalMultiple(item) {
  return parseCopyItemNotionalMultipleLoose(item, true);
}

function parseCopyItemNotionalMultipleLoose(item, requireNotionalLine) {
  if (!item) return null;
  var card = cardOf(item);
  var split = splitCopyOpenNotionalMultipleLine(fullCardText(card));
  if (requireNotionalLine && !split.multiple) return null;
  var n = parseTradeNumber(split.multiple);
  if (n != null && n > 0) return n;
  return null;
}

function parseCopyItemEntryPx(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var fromMeta = parseTradeNumber(meta.avgEntryPx);
  if (fromMeta != null && fromMeta > 0) return fromMeta;
  var fromCard = parseTradeNumber(card.avg_entry_px);
  if (fromCard != null && fromCard > 0) return fromCard;
  var entry = parseTradeNumber(stringFrom(firstEntry(card, ENTRY_KEYS)));
  if (entry != null && entry > 0) return entry;
  var metaEntry = parseTradeNumber(meta.entry);
  if (metaEntry != null && metaEntry > 0) return metaEntry;
  return null;
}

function parseCopySettlementObjectPx(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (var i = 0; i < keys.length; i++) {
    var n = parseTradeNumber(obj[keys[i]]);
    if (n != null && n > 0) return n;
  }
  return null;
}

function parseCopyOpenFromCardText(card) {
  var title = stringFrom(firstEntry(card, TEXT_TITLE_KEYS));
  var body = stringFrom(firstEntry(card, TEXT_BODY_KEYS));
  var blob = (title + ' ' + body).trim();
  if (!blob) return null;
  var m = blob.match(/开[^→\n@]*@\s*([\d.]+)/)
    || blob.match(/(?:均价|开仓)[：:\s]*([\d.]+)/);
  if (!m) return null;
  var n = parseTradeNumber(m[1]);
  return n != null && n > 0 ? n : null;
}

function parseCopyFeedAvgEntryPx(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var fromMeta = parseTradeNumber(meta.avgEntryPx);
  if (fromMeta != null && fromMeta > 0) return fromMeta;
  var fromCard = parseTradeNumber(card.avg_entry_px);
  if (fromCard != null && fromCard > 0) return fromCard;
  var fromRound = parseCopySettlementObjectPx(meta.copyRound, [
    'open_entry_px', 'entry_px', 'avg_entry_px', 'open_avg_px',
  ]);
  if (fromRound != null) return fromRound;
  var fromSettle = parseCopySettlementObjectPx(meta.copySettlement, [
    'entry_px', 'open_entry_px', 'avg_entry_px', 'open_avg_px',
  ]);
  if (fromSettle != null) return fromSettle;
  var fromText = parseCopyOpenFromCardText(card);
  if (fromText != null) return fromText;
  return null;
}

function parseCopyExitFromCardText(card) {
  var title = stringFrom(firstEntry(card, TEXT_TITLE_KEYS));
  var body = stringFrom(firstEntry(card, TEXT_BODY_KEYS));
  var blob = (title + ' ' + body).trim();
  if (!blob) return null;
  var m = blob.match(/→\s*平\s*([\d.]+)/)
    || blob.match(/平[^→\n@]*@\s*([\d.]+)/)
    || blob.match(/(?:平仓价|出场)[：:\s]*([\d.]+)/);
  if (!m) return null;
  var n = parseTradeNumber(m[1]);
  return n != null && n > 0 ? n : null;
}

function parseCopyItemExitPx(item) {
  var meta = metaOf(item);
  var card = cardOf(item);
  var fromMeta = parseTradeNumber(meta.closePx);
  if (fromMeta != null && fromMeta > 0) return fromMeta;
  var fromCard = parseTradeNumber(card.close_px);
  if (fromCard != null && fromCard > 0) return fromCard;
  var fromRound = parseCopySettlementObjectPx(meta.copyRound, [
    'close_exit_px', 'exit_px', 'close_px',
  ]);
  if (fromRound != null) return fromRound;
  var fromSettle = parseCopySettlementObjectPx(meta.copySettlement, [
    'exit_px', 'close_exit_px', 'close_px',
  ]);
  if (fromSettle != null) return fromSettle;
  var fromText = parseCopyExitFromCardText(card);
  if (fromText != null) return fromText;
  if (copyTradingActionBucket(item) === 'close' || copyTradingActionBucket(item) === 'settled') {
    var entry = parseTradeNumber(stringFrom(firstEntry(card, ENTRY_KEYS)));
    if (entry != null && entry > 0) return entry;
  }
  return null;
}

export function formatCopyTradePrice(px) {
  var n = Number(px);
  if (!isFinite(n) || n <= 0) return '';
  if (n >= 1000) return n.toFixed(2);
  if (n >= 1) return String(n);
  var s = n.toPrecision(6);
  return s.replace(/\.?0+$/, '');
}

/** 带单 content_id：界面只显示尾号，完整值放 title */
export function formatCopyContentRefForDisplay(cardId) {
  var s = String(cardId == null ? '' : cardId).trim();
  if (!s) return '';
  if (s.length <= 12 && !/^[a-f0-9]{14,}$/i.test(s)) return s;
  return '…' + s.slice(-6);
}

/** @param {unknown} direction */
export function copyDirectionPnlPct(direction, entryPx, exitPx) {
  var e = Number(entryPx);
  var x = Number(exitPx);
  if (!isFinite(e) || !isFinite(x) || e <= 0) return null;
  var d = String(direction == null ? '' : direction).toLowerCase();
  var isShort = /空|short|sell/.test(d) || d === '做空';
  var pct = isShort ? ((e - x) / e) * 100 : ((x - e) / e) * 100;
  return isFinite(pct) ? pct : null;
}

export function formatCopyPnlPctDisplay(pct) {
  if (pct == null || !isFinite(Number(pct))) return '';
  var n = Number(pct);
  var sign = n > 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

/**
 * 平仓展示：合并模拟仓位与 live-feed 下发的均价/出场/盈亏。
 * @param {{ avgEntryPx?: number|null, exitPx?: number|null, pnlPct?: number|null }} [posState]
 */
export function resolveCopyCloseDisplayMetrics(item, posState) {
  var feedAvg = parseCopyFeedAvgEntryPx(item);
  var simAvg = posState && posState.avgEntryPx != null ? posState.avgEntryPx : null;
  var avg = feedAvg != null ? feedAvg : simAvg;
  var feedExit = parseCopyItemExitPx(item);
  var simExit = posState && posState.exitPx != null ? posState.exitPx : null;
  var exitPx = feedExit != null ? feedExit : simExit;
  var pnl = copyItemYieldPct(item, avg, exitPx);
  return {
    avgEntryPx: avg != null && isFinite(avg) ? avg : null,
    exitPx: exitPx != null && isFinite(exitPx) ? exitPx : null,
    pnlPct: pnl != null && isFinite(pnl) ? pnl : null,
    closeKind: posState && posState.closeKind ? posState.closeKind : null,
    legCount: posState && posState.legCount != null ? posState.legCount : null,
    remainingRatio: posState && posState.remainingRatio != null ? posState.remainingRatio : null,
  };
}

function copyItemYieldPct(item, avgEntryPx, exitPx) {
  var fromPrices = copyDirectionPnlPct(describeItem(item, '').direction, avgEntryPx, exitPx);
  if (fromPrices != null && avgEntryPx != null && exitPx != null) return fromPrices;
  var meta = metaOf(item);
  var card = cardOf(item);
  var fromMeta = parseTradeNumber(meta.yield_pct);
  if (fromMeta != null && isFinite(fromMeta)) return fromMeta;
  var hit = firstEntry(card, YIELD_KEYS);
  if (hit) {
    var y = parseTradeNumber(hit.value);
    if (y != null && isFinite(y)) return y;
  }
  return fromPrices;
}

/**
 * 按时间顺序模拟开/平/结算：加权均价、倍数余额、部分/全平。
 * @param {unknown[]} items
 * @returns {Record<string, { legCount: number, avgEntryPx: number|null, exitPx: number|null, pnlPct: number|null, closeKind: 'partial'|'full'|null, remainingRatio: number }>}
 */
export function computeCopyTradingPositionStateByItemId(items) {
  /** @type {Record<string, { legCount: number, multSum: number, avgEntry: number|null }>} */
  var pos = Object.create(null);
  /** @type {Record<string, object>} */
  var byId = Object.create(null);
  var rows = [];
  (items || []).forEach(function (item) {
    if (!item || !item.id || !isCopyTradingQueueItem(item)) return;
    var ts = itemTimestampMs(item);
    if (!isFinite(ts)) return;
    rows.push({ item: item, ts: ts });
  });
  rows.sort(function (a, b) {
    if (a.ts === b.ts) return 0;
    return a.ts < b.ts ? -1 : 1;
  });
  rows.forEach(function (row) {
    var item = row.item;
    var pk = copyTradingPositionKey(item);
    if (!pk) return;
    var bucket = copyTradingActionBucket(item);
    var st = pos[pk] || { legCount: 0, multSum: 0, avgEntry: null };
    if (bucket === 'open') {
      var openMult = parseCopyItemNotionalMultiple(item);
      if (openMult == null) openMult = 1;
      var openPx = parseCopyItemEntryPx(item);
      if (openPx != null && isFinite(openPx)) {
        if (st.multSum > 0 && st.avgEntry != null) {
          st.avgEntry = (st.avgEntry * st.multSum + openPx * openMult) / (st.multSum + openMult);
        } else {
          st.avgEntry = openPx;
        }
      }
      st.multSum += openMult;
      st.legCount += 1;
      pos[pk] = st;
      byId[item.id] = {
        legCount: st.legCount,
        avgEntryPx: st.avgEntry,
        exitPx: null,
        pnlPct: null,
        closeKind: null,
        remainingRatio: 1,
      };
    } else if (bucket === 'close') {
      var beforeMult = st.multSum;
      var avgAtClose = parseCopyFeedAvgEntryPx(item);
      if (avgAtClose == null) avgAtClose = st.avgEntry;
      var closeMult = parseCopyItemNotionalMultiple(item);
      if (closeMult == null && st.legCount > 0 && beforeMult > 0) {
        closeMult = beforeMult / st.legCount;
      }
      if (closeMult == null) closeMult = beforeMult > 0 ? beforeMult : 1;
      closeMult = Math.min(closeMult, beforeMult > 0 ? beforeMult : closeMult);
      var exitPx = parseCopyItemExitPx(item);
      var remainingRatio = beforeMult > 0 ? Math.max(0, (beforeMult - closeMult) / beforeMult) : 0;
      var fullByRatio = beforeMult > 0 && remainingRatio < COPY_POSITION_REMAINING_FULL_THRESHOLD;
      var fullByMult = beforeMult <= 0 || closeMult >= beforeMult;
      if (fullByRatio || fullByMult) {
        st.multSum = 0;
        st.legCount = 0;
        st.avgEntry = null;
        remainingRatio = 0;
      } else {
        st.multSum = Math.max(0, beforeMult - closeMult);
        st.legCount = Math.max(0, st.legCount - 1);
      }
      pos[pk] = st;
      var pnlPct = copyItemYieldPct(item, avgAtClose, exitPx);
      byId[item.id] = {
        legCount: st.legCount,
        avgEntryPx: avgAtClose,
        exitPx: exitPx,
        pnlPct: pnlPct,
        closeKind: remainingRatio === 0 ? 'full' : 'partial',
        remainingRatio: remainingRatio,
      };
    } else if (bucket === 'settled') {
      var settleExit = parseCopyItemExitPx(item);
      var settleAvg = parseCopyFeedAvgEntryPx(item);
      if (settleAvg == null) settleAvg = st.avgEntry;
      var settlePnl = copyItemYieldPct(item, settleAvg, settleExit);
      st.multSum = 0;
      st.legCount = 0;
      st.avgEntry = null;
      pos[pk] = st;
      byId[item.id] = {
        legCount: 0,
        avgEntryPx: settleAvg,
        exitPx: settleExit,
        pnlPct: settlePnl,
        closeKind: 'full',
        remainingRatio: 0,
      };
    }
  });
  return byId;
}

/**
 * 按时间顺序模拟开/平/结算，记录每条 feed 腿执行后的总倍数（腿数）。
 * @param {unknown[]} items
 * @returns {Record<string, number>}
 */
export function computeCopyTradingLegDepthByItemId(items) {
  var states = computeCopyTradingPositionStateByItemId(items);
  /** @type {Record<string, number>} */
  var depths = Object.create(null);
  Object.keys(states).forEach(function (id) {
    depths[id] = states[id].legCount;
  });
  return depths;
}

/**
 * @param {Record<string, number>} legDepthByItemId
 * @param {Record<string, { legIds?: string[] }>} mergeById
 * @param {Record<string, unknown>} itemById
 * @param {{ id?: string }} item
 */
export function copyTradingLegDepthForDisplayItem(item, legDepthByItemId, mergeById, itemById) {
  if (!item || !item.id || !legDepthByItemId) return null;
  var ids = mergeById && mergeById[item.id] && Array.isArray(mergeById[item.id].legIds)
    ? mergeById[item.id].legIds
    : [item.id];
  var lastId = ids[ids.length - 1];
  var d = legDepthByItemId[lastId];
  if (d == null && item.id) d = legDepthByItemId[item.id];
  return d != null && isFinite(d) ? d : null;
}

/**
 * @param {Record<string, { legCount?: number }>} stateByItemId
 * @param {Record<string, { legIds?: string[] }>} mergeById
 * @param {Record<string, unknown>} itemById
 * @param {{ id?: string }} item
 */
export function copyTradingPositionStateForDisplayItem(item, stateByItemId, mergeById, itemById) {
  if (!item || !item.id || !stateByItemId) return null;
  var ids = mergeById && mergeById[item.id] && Array.isArray(mergeById[item.id].legIds)
    ? mergeById[item.id].legIds
    : [item.id];
  var lastId = ids[ids.length - 1];
  var st = stateByItemId[lastId];
  if (!st && item.id) st = stateByItemId[item.id];
  return st && typeof st === 'object' ? st : null;
}

/** 开仓/平仓倍数旁总腿数，如 0.45 (4)、0.13 (3) */
export function formatCopyOpenMultipleLabel(multiple, legCount, isClose) {
  var m = String(multiple == null ? '' : multiple).trim();
  var n = Number(legCount);
  var hasN = isFinite(n) && n >= 0;
  if (isClose && hasN && !m) return '(' + n + ')';
  if (m && hasN && n > 0) return m + ' (' + n + ')';
  if (m) return m;
  if (hasN && n > 0) return '(' + n + ')';
  return '';
}

/** Defensive collapse when live-feed emits both open and settled rows for the same copy round. */
export function dedupeCopyTradingItems(items) {
  var list = items || [];
  var winners = Object.create(null);
  var keyed = Object.create(null);
  list.forEach(function (item) {
    if (!item) return;
    var key = copyTradingDedupeKey(item);
    if (!key) return;
    var prev = winners[key];
    if (!prev || copyTradingItemRank(item) >= copyTradingItemRank(prev)) winners[key] = item;
    keyed[key] = true;
  });
  if (!Object.keys(winners).length) return list.slice();
  var used = Object.create(null);
  var out = [];
  list.forEach(function (item) {
    if (!item) return;
    var key = copyTradingDedupeKey(item);
    if (!key) {
      out.push(item);
      return;
    }
    if (used[key]) return;
    used[key] = true;
    out.push(winners[key] || item);
  });
  return out;
}

/** Newest first, so the opened list and footer counts share one order. */
function sortFeedItemsNewestFirst(items) {
  return (items || []).slice().sort(function (a, b) {
    var ta = itemTimestampMs(a);
    var tb = itemTimestampMs(b);
    if (!isFinite(ta) && !isFinite(tb)) return 0;
    if (!isFinite(ta)) return 1;
    if (!isFinite(tb)) return -1;
    return tb - ta;
  });
}

/**
 * Rows shown after opening a source: drop CDP fragments, defensive dedupe,
 * then merge nearby copy legs (same lead + symbol + side + open/close, 1h).
 * 消息 / 新卡 must count this list, not raw queue legs.
 */
/** Telegram 页签：隐藏直播 chatter / 战报营销，保留信号卡片（含核动力等频道）。 */
export function isTelegramFeedDisplayItem(item) {
  if (!item || prioritySourceTab(item.source) !== 'telegram') return true;
  if (isTelegramFeedNoiseItem(item)) return false;
  return isTradeCard(item) || isSignalCard(item);
}

export function isTelegramFeedNoiseItem(item) {
  if (!item || prioritySourceTab(item.source) !== 'telegram') return false;
  var card = cardOf(item);
  var meta = metaOf(item);
  var text = String(
    fullCardText(card) || card.title || meta.preview || ''
  ).trim();
  if (!text) {
    var kind = String(meta.kind || '').trim();
    if (kind === 'message' || meta.via === 'message') return true;
    return !isTradeCard(item) && !isSignalCard(item);
  }
  if (/^待[補补]充$/i.test(text)) return true;
  if (/^active\s+\d+$/i.test(text)) return true;
  if (/^卡片\s*#\d+/.test(text) && /勝率|胜率为|哈哈|沒有一單|没有一单|1️⃣0️⃣0️⃣|待[補补]充/i.test(text)) {
    return true;
  }
  if (/^卡片\s*#\d+/.test(text) && /[\d０-９][️⃣\ufe0f\u20e3]/.test(text) && /勝率|胜率/.test(text)) return true;
  if (/Ashley帶你賺U|頻道戰績重磅公布|開\d+單[，,]\s*賺\d+單/i.test(text)) return true;
  if (/NOT開始幸好|旺旺情報局.*(套保|沖動|冲动)/i.test(text)) return true;
  if (/🏆\s*勝率\s*100|胜率\s*100\s*哈哈/i.test(text)) return true;
  if (/核动力[鈔钞級级]玩家.*(今日繼續止盈|止盈拿下)|(@bitgetnico).*止盈拿下/i.test(text)) return true;
  if (/訂單流日內|黃金出現共振|可供最新思考/i.test(text)) return true;
  var kindMsg = String(meta.kind || '').trim();
  if ((kindMsg === 'message' || meta.via === 'message') && !isSignalCard(item)) {
    if (!firstEntry(card, SYMBOL_KEYS) && !firstEntry(card, DIRECTION_KEYS)) return true;
    if (/頻道戰績|重磅公布|累計盈利|帶你賺/i.test(text)) return true;
    if (/(?:^|\n)#\w+\s*(多單|空單)\s*TP\d+/m.test(text) && !/進場|开仓|入场|市價|市价|止损|止損|止盈/.test(text)) return true;
  }
  return false;
}

export function displayFeedItems(items, sourceId) {
  var filtered = (items || []).filter(function (item) {
    if (!item) return false;
    if (isCdpFeedFragment(item)) return false;
    if (!isTelegramFeedDisplayItem(item)) return false;
    return !sourceId || itemBelongsToFeedSource(item, sourceId);
  });
  var sorted = sortFeedItemsNewestFirst(dedupeTelegramCardDisplayItems(dedupeCopyTradingItems(filtered)));
  var packed = mergeNearbyCopyTradingForDisplay(sorted);
  var itemById = Object.create(null);
  sorted.forEach(function (item) {
    if (item && item.id) itemById[item.id] = item;
  });
  packed.itemById = itemById;
  return packed;
}

/** 某来源经 Telegram 展示过滤 + 时间范围后的条数（气泡空状态提示用） */
export function countDisplayFeedItemsForSource(items, sourceId, rangeKey, now) {
  if (!sourceId) return 0;
  var pool = (items || []).filter(function (item) {
    return item && itemBelongsToFeedSource(item, sourceId);
  });
  var packed = displayFeedItems(pool, sourceId);
  var rows = packed.items || [];
  return filterItemsByRange(rows, rangeKey, now).length;
}

function displayRowIsNewCard(item, mergeById, itemById, seenMap) {
  if (!item || !item.id) return false;
  var ids = mergeById && mergeById[item.id] && Array.isArray(mergeById[item.id].legIds)
    ? mergeById[item.id].legIds
    : [item.id];
  for (var i = 0; i < ids.length; i++) {
    var leg = (itemById && itemById[ids[i]]) || (ids[i] === item.id ? item : null);
    if (!leg || !leg.id || !isTradeCard(leg)) continue;
    var seen = seenSet(seenMap, leg.source || item.source);
    if (!seen[leg.id]) return true;
  }
  return false;
}

export function sourceSettledTradeStats(items, sourceId, rangeKey, now) {
  var pool = sourceId === BINANCE_COPY_ROOT_SOURCE_ID || String(sourceId).indexOf('copy_lead_') === 0
    ? dedupeCopyTradingItems(items)
    : (items || []);
  var settled = 0;
  var wins = 0;
  var totalR = 0;
  var hasR = false;
  pool.forEach(function (item) {
    if (!item || !itemBelongsToFeedSource(item, sourceId)) return;
    if (rangeKey && !itemInRange(item, rangeKey, now)) return;
    if (!isSettledEvaluatedTrade(item)) return;
    settled += 1;
    if (isSettledTradeWin(item)) wins += 1;
    var r = tradeRMultipleValue(item);
    if (r != null && isFinite(r)) {
      totalR += r;
      hasR = true;
    }
  });
  return { settled: settled, wins: wins, totalR: hasR ? totalR : null };
}

function pickCatalogNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (var i = 0; i < keys.length; i++) {
    var v = parseTradeNumber(obj[keys[i]]);
    if (v != null) return v;
  }
  return null;
}

function normalizeCatalogWinRatePct(raw) {
  var v = parseTradeNumber(raw);
  if (v == null) return null;
  if (v > 0 && v <= 1) return v * 100;
  return v;
}

function catalogStatsFromRecord(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  var winRatePct = null;
  for (var wi = 0; wi < CATALOG_WIN_RATE_KEYS.length; wi++) {
    if (!Object.prototype.hasOwnProperty.call(obj, CATALOG_WIN_RATE_KEYS[wi])) continue;
    winRatePct = normalizeCatalogWinRatePct(obj[CATALOG_WIN_RATE_KEYS[wi]]);
    if (winRatePct != null) break;
  }
  var totalR = pickCatalogNumber(obj, CATALOG_TOTAL_R_KEYS);
  var settled = pickCatalogNumber(obj, CATALOG_SETTLED_KEYS);
  var wins = pickCatalogNumber(obj, CATALOG_WINS_KEYS);
  if (winRatePct == null && totalR == null && settled == null && wins == null) return null;
  return {
    winRatePct: winRatePct,
    totalR: totalR,
    settled: settled != null && settled > 0 ? Math.round(settled) : 0,
    wins: wins != null && wins >= 0 ? Math.round(wins) : 0
  };
}

function catalogRangeCandidates(rangeKey) {
  var key = parseRangeKey(rangeKey);
  var out = [key];
  var aliases = CATALOG_RANGE_ALIASES[key];
  if (aliases) out = out.concat(aliases);
  return out;
}

function pickNestedCatalogStats(source, rangeKey) {
  if (!source || typeof source !== 'object') return null;
  var buckets = [source.stats, source.ranges, source.rangeStats];
  var keys = catalogRangeCandidates(rangeKey);
  var i;
  var bi;
  for (bi = 0; bi < buckets.length; bi++) {
    var bucket = buckets[bi];
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (i = 0; i < keys.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(bucket, keys[i])) continue;
      var nested = catalogStatsFromRecord(bucket[keys[i]]);
      if (nested) return nested;
    }
    var flat = catalogStatsFromRecord(bucket);
    if (flat) return flat;
  }
  return catalogStatsFromRecord(source);
}

export function parseFeedSourceCatalogStats(source, rangeKey) {
  return pickNestedCatalogStats(source, rangeKey);
}

function mergeCatalogAndQueueStats(catalog, computed) {
  var settled = computed && computed.settled > 0 ? computed.settled : 0;
  var wins = computed && computed.wins > 0 ? computed.wins : 0;
  var totalR = computed && computed.totalR != null ? computed.totalR : null;
  var winRatePct = null;
  if (catalog) {
    if (catalog.winRatePct != null && isFinite(catalog.winRatePct)) winRatePct = catalog.winRatePct;
    if (catalog.settled > 0) {
      settled = catalog.settled;
      wins = catalog.wins > 0
        ? catalog.wins
        : (winRatePct != null ? Math.round(winRatePct * catalog.settled / 100) : wins);
    }
    if (catalog.totalR != null && isFinite(catalog.totalR)) totalR = catalog.totalR;
  }
  var out = { settled: settled, wins: wins, totalR: totalR };
  if (winRatePct != null) out.winRatePct = winRatePct;
  return out;
}

export function resolveSourceDisplayStats(items, sourceId, rangeKey, now, catalogSource, allSources) {
  var computed = sourceSettledTradeStats(items, sourceId, rangeKey, now);
  var catalog = catalogSource ? pickNestedCatalogStats(catalogSource, rangeKey) : null;
  var id = String(sourceId || '').trim();
  if (!catalog && id === BINANCE_COPY_ROOT_SOURCE_ID) {
    var agg = { settled: 0, wins: 0, totalR: null, winRatePct: null };
    var hasPct = false;
    var rSum = 0;
    var hasR = false;
    (allSources || []).forEach(function (src) {
      if (!src || !src.id || src.id === BINANCE_COPY_ROOT_SOURCE_ID) return;
      if (String(src.id).indexOf('copy_lead_') !== 0) return;
      var row = pickNestedCatalogStats(src, rangeKey);
      if (!row) return;
      if (row.settled > 0) {
        agg.settled += row.settled;
        agg.wins += row.wins > 0 ? row.wins : Math.round((row.winRatePct || 0) * row.settled / 100);
      } else if (row.winRatePct != null) {
        hasPct = true;
      }
      if (row.totalR != null && isFinite(row.totalR)) {
        rSum += row.totalR;
        hasR = true;
      }
    });
    if (agg.settled > 0) {
      agg.winRatePct = Math.round(agg.wins * 100 / agg.settled);
      catalog = agg;
    } else if (hasPct || hasR) {
      catalog = { settled: 0, wins: 0, totalR: hasR ? rSum : null, winRatePct: null };
    }
  }
  if (!catalog || (catalog.settled < 1 && catalog.winRatePct == null && catalog.totalR == null)) {
    return computed;
  }
  return mergeCatalogAndQueueStats(catalog, computed);
}

export function formatSourceStatsSuffix(stats) {
  if (!stats) return '';
  var pct = null;
  if (stats.winRatePct != null && isFinite(stats.winRatePct)) pct = Math.round(stats.winRatePct);
  else if (stats.settled >= 1) pct = Math.round(stats.wins * 100 / stats.settled);
  if (pct == null) return '';
  if (stats.totalR != null && isFinite(stats.totalR)) {
    return '（' + pct + '%|' + stats.totalR.toFixed(1) + 'R）';
  }
  return '（' + pct + '%）';
}

export function formatSourceNameWithStats(baseName, stats) {
  var base = String(baseName == null ? '' : baseName);
  var suffix = formatSourceStatsSuffix(stats);
  return suffix ? base + suffix : base;
}

export function foldList(items, limit, expanded) {
  var list = items || [];
  var cap = Number(limit);
  if (!isFinite(cap) || cap <= 0) cap = LIST_FOLD_LIMIT;
  if (expanded || list.length <= cap) {
    return { items: list, hidden: 0, folded: false };
  }
  return { items: list.slice(0, cap), hidden: list.length - cap, folded: true };
}


export function footerTabUnseenCount(tabId, items, seenMap) {
  var all = footerTabUnseenCounts(items, seenMap);
  var tab = parseFooterTabKey(tabId);
  return all[tab] || 0;
}

/** 单次遍历各页签未读新卡数，避免切换 tab 时重复扫描条目 */
export function footerTabUnseenCounts(items, seenMap) {
  var out = { main: 0, copy: 0, telegram: 0, strategy: 0 };
  var packed = displayFeedItems(items, null);
  packed.items.forEach(function (item) {
    if (!item) return;
    if (!displayRowIsNewCard(item, packed.mergeById, packed.itemById, seenMap)) return;
    var tab = prioritySourceTab(item.source);
    if (!out.hasOwnProperty(tab)) return;
    out[tab] += 1;
  });
  return out;
}

/** 单次遍历各来源消息/新卡计数，供 footer 多行复用 */
export function buildSourceCountIndex(items, seenMap) {
  var index = Object.create(null);
  function tally(sourceId, isNew) {
    if (!sourceId) return;
    if (!index[sourceId]) index[sourceId] = { messages: 0, newCards: 0 };
    index[sourceId].messages += 1;
    if (isNew) index[sourceId].newCards += 1;
  }
  var packed = displayFeedItems(items, null);
  packed.items.forEach(function (item) {
    if (!item || !item.source) return;
    var isNew = displayRowIsNewCard(item, packed.mergeById, packed.itemById, seenMap);
    tally(item.source, isNew);
    if (item.source === BINANCE_COPY_ROOT_SOURCE_ID || String(item.source).indexOf('copy_lead_') === 0) {
      tally(BINANCE_COPY_ROOT_SOURCE_ID, isNew);
    }
  });
  return index;
}

export function sourceCountsFromIndex(index, sourceId) {
  var row = index && index[sourceId];
  if (!row) return { messages: 0, newCards: 0 };
  return { messages: row.messages, newCards: row.newCards };
}

export function sourceCounts(items, sourceId, seenMap) {
  return sourceCountsFromIndex(buildSourceCountIndex(items, seenMap), sourceId);
}

export function seenSet(map, sourceId) {
  var set = Object.create(null);
  var list = map && Array.isArray(map[sourceId]) ? map[sourceId] : [];
  list.forEach(function (id) {
    if (typeof id === 'string' && id) set[id] = true;
  });
  return set;
}

export function markSeen(map, sourceId, ids, cap) {
  var limit = cap || SEEN_CAP;
  var next = {};
  var sourceKeys = map && typeof map === 'object' ? Object.keys(map) : [];
  sourceKeys.forEach(function (key) {
    next[key] = Array.isArray(map[key]) ? map[key].filter(function (id) { return typeof id === 'string' && id; }) : [];
  });
  var list = next[sourceId] ? next[sourceId].slice() : [];
  var have = Object.create(null);
  list.forEach(function (id) { have[id] = true; });
  (ids || []).forEach(function (id) {
    if (typeof id !== 'string' || !id || have[id]) return;
    have[id] = true;
    list.push(id);
  });
  if (list.length > limit) list = list.slice(list.length - limit);
  next[sourceId] = list;
  return next;
}

export function autoscriptOrderIdentityId(item) {
  if (!item || item.source !== AUTOSCRIPT_ORDER_SOURCE.id) {
    return item && typeof item.id === 'string' ? item.id : '';
  }
  var card = item.card && typeof item.card === 'object' && !Array.isArray(item.card) ? item.card : {};
  var meta = item.meta && typeof item.meta === 'object' && !Array.isArray(item.meta) ? item.meta : {};
  var exchange = String(card.exchange || meta.exchange || '').trim().toLowerCase() || 'x';
  var key = String(card.cardId != null && card.cardId !== '' ? card.cardId : (meta.cardId || '')).trim();
  if (key) return 'order:' + exchange + ':' + key;
  if (typeof item.id === 'string' && item.id.indexOf('order:') === 0) return item.id;
  return typeof item.id === 'string' ? item.id : '';
}

export function mergeItems(existing, incoming) {
  var map = Object.create(null);
  var order = [];
  function upsert(item) {
    if (!item || typeof item.id !== 'string' || !item.id) return;
    if (!Object.prototype.hasOwnProperty.call(map, item.id)) {
      order.push(item.id);
      map[item.id] = item;
      return;
    }
    var prev = map[item.id];
    if (item.source === AUTOSCRIPT_ORDER_SOURCE.id && prev && prev.source === AUTOSCRIPT_ORDER_SOURCE.id) {
      var ta = itemTimestampMs(item);
      var tb = itemTimestampMs(prev);
      if (!isFinite(ta)) ta = 0;
      if (!isFinite(tb)) tb = 0;
      map[item.id] = ta >= tb ? item : prev;
    } else {
      map[item.id] = item;
    }
  }
  (existing || []).forEach(upsert);
  (incoming || []).forEach(upsert);
  return order.map(function (id) { return map[id]; });
}

export function replaceSourceItems(existing, sourceId, incoming) {
  var rest = (existing || []).filter(function (item) {
    return item && item.source !== sourceId;
  });
  return mergeItems(rest, incoming || []);
}

function clonePlain(value, fallback) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (e) {
    return fallback;
  }
}

function priorityFrameRow(frame) {
  if (!frame || frame.type !== 'priority_card') return null;
  if (typeof frame.id !== 'string' || !frame.id) return null;
  if (typeof frame.source !== 'string' || !frame.source) return null;
  var card = frame.card && typeof frame.card === 'object' && !Array.isArray(frame.card) ? clonePlain(frame.card, {}) : {};
  var meta = frame.meta && typeof frame.meta === 'object' && !Array.isArray(frame.meta) ? clonePlain(frame.meta, {}) : {};
  var row = {
    id: frame.id,
    source: frame.source,
    card: card,
    meta: meta,
    createdAt: typeof frame.createdAt === 'string' && frame.createdAt
      ? frame.createdAt
      : (isoFromMillis(frame && frame.createdAt) || isoFromMillis(frame && frame.created_at) || '')
  };
  var stableId = autoscriptOrderIdentityId(row);
  if (stableId) row.id = stableId;
  return row;
}

export function ingestPriorityFrame(items, frame) {
  var row = priorityFrameRow(frame);
  if (!row) return items || [];
  return mergeItems(items, [row]);
}

export function parseQueueItems(body) {
  var raw = body && Array.isArray(body.items) ? body.items : [];
  /**
   * 单趟合并：旧实现对每条记录调用 ingestPriorityFrame → mergeItems，每次都重建整张 id 表，
   * 整体是 O(n²)；8 千多条的 bulk 响应要解析 5 秒以上，页面卡死。这里按 mergeItems 同样的
   * 规则（同 id 后到覆盖；auto-script 挂单按时间取新）在一张表里完成，结果与逐条合并一致。
   */
  var map = Object.create(null);
  var order = [];
  raw.forEach(function (frame) {
    var row = priorityFrameRow({
      type: 'priority_card',
      id: frame && frame.id,
      source: frame && frame.source,
      card: frame && frame.card,
      meta: frame && frame.meta,
      createdAt: frame && frame.createdAt
    });
    if (!row) return;
    if (!Object.prototype.hasOwnProperty.call(map, row.id)) {
      order.push(row.id);
      map[row.id] = row;
      return;
    }
    var prev = map[row.id];
    if (row.source === AUTOSCRIPT_ORDER_SOURCE.id && prev && prev.source === AUTOSCRIPT_ORDER_SOURCE.id) {
      var ta = itemTimestampMs(row);
      var tb = itemTimestampMs(prev);
      if (!isFinite(ta)) ta = 0;
      if (!isFinite(tb)) tb = 0;
      map[row.id] = ta >= tb ? row : prev;
    } else {
      map[row.id] = row;
    }
  });
  var out = order.map(function (id) { return map[id]; });
  return dedupeCopyTradingItems(out);
}

export function parseSources(body) {
  var raw = body && Array.isArray(body.sources) ? body.sources : [];
  var out = [];
  var seen = Object.create(null);
  raw.forEach(function (source) {
    if (!source || typeof source.id !== 'string') return;
    var id = source.id.trim();
    if (!id || seen[id]) return;
    seen[id] = true;
    var name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : id;
    var row = { id: id, name: name };
  if (source.stats && typeof source.stats === 'object') row.stats = source.stats;
    if (source.ranges && typeof source.ranges === 'object') row.ranges = source.ranges;
    if (source.rangeStats && typeof source.rangeStats === 'object') row.rangeStats = source.rangeStats;
    var passthrough = ['win_rate', 'winRate', 'total_r', 'totalR', 'settled', 'wins', 'favorite', 'profileOrder'];
    for (var pi = 0; pi < passthrough.length; pi++) {
      var pk = passthrough[pi];
      if (source[pk] != null) row[pk] = source[pk];
    }
    out.push(row);
  });
  return out;
}

export function footerRows(sources, items, seenMap, configured, alwaysOn, countIndex, rangeKey, now, catalogSources) {
  var list = sources && sources.length ? sources : DEFAULT_SOURCES;
  var catalogList = catalogSources && catalogSources.length ? catalogSources : list;
  var favoriteIndex = buildCopyLeadFavoriteIndex(catalogList, items);
  function catalogFor(id) {
    for (var i = 0; i < catalogList.length; i++) {
      if (catalogList[i] && catalogList[i].id === id) return catalogList[i];
    }
    return null;
  }
  return list.map(function (source) {
    var id = source && source.id ? source.id : 'pangmao';
    var catalog = catalogFor(id) || source;
    var name = feedSourceRowName(catalog || { id: id }, items, null);
    if (!name) name = id;
    var on = !!configured || !!(alwaysOn && alwaysOn[id]);
    if (!on) {
      return { id: id, name: name, messages: 0, newCards: 0, unconfigured: true };
    }
    var counts = countIndex
      ? sourceCountsFromIndex(countIndex, id)
      : sourceCounts(items, id, seenMap);
    var stats = resolveSourceDisplayStats(items, id, rangeKey, now, catalog, catalogList);
    var labeled = formatSourceNameWithStats(name, stats);
    return {
      id: id,
      name: withCopyLeadFavoriteStar(labeled, id, favoriteIndex),
      messages: counts.messages,
      newCards: counts.newCards,
      unconfigured: false
    };
  });
}

function quietLog(err) {
  try {
    var msg = err && err.message ? err.message : 'priority error';
    console.warn('[taskos priority] ' + msg);
  } catch (e) {}
}

var api = {
  STORAGE_KEYS: STORAGE_KEYS,
  DEFAULT_SOURCES: DEFAULT_SOURCES,
  OI_REPORT_SOURCE_ID: OI_REPORT_SOURCE_ID,
  OI_REPORT_SOURCE: OI_REPORT_SOURCE,
  DEFAULT_OI_WEB_BASE_URL: DEFAULT_OI_WEB_BASE_URL,
  OI_WEB_BASE_CANDIDATES: OI_WEB_BASE_CANDIDATES,
  oiReportQueueUrl: oiReportQueueUrl,
  parseOiReportQueue: parseOiReportQueue,
  mapOiReportItem: mapOiReportItem,
  withOiReportSource: withOiReportSource,
  arrangePrioritySources: arrangePrioritySources,
  PRIORITY_FOOTER_TABS: PRIORITY_FOOTER_TABS,
  DEFAULT_FOOTER_TAB: DEFAULT_FOOTER_TAB,
  BINANCE_COPY_ROOT_SOURCE_ID: BINANCE_COPY_ROOT_SOURCE_ID,
  KOLVIP_STRATEGY_SOURCES: KOLVIP_STRATEGY_SOURCES,
  prioritySourceTab: prioritySourceTab,
  isExtendedAutoscriptFeedSourceId: isExtendedAutoscriptFeedSourceId,
  parseFooterTabKey: parseFooterTabKey,
  footerTabLabel: footerTabLabel,
  arrangeSourcesForFooterTab: arrangeSourcesForFooterTab,
  resolveFeedSourceDisplayName: resolveFeedSourceDisplayName,
  copyLeadFavoriteFromItem: copyLeadFavoriteFromItem,
  buildCopyLeadFavoriteIndex: buildCopyLeadFavoriteIndex,
  withCopyLeadFavoriteStar: withCopyLeadFavoriteStar,
  COPY_LEAD_FAVORITE_MARK: COPY_LEAD_FAVORITE_MARK,
  isCopyLeadSourceId: isCopyLeadSourceId,
  latestItemForSource: latestItemForSource,
  isLocalPrioritySourceId: isLocalPrioritySourceId,
  itemSurvivesRelayKnownSources: itemSurvivesRelayKnownSources,
  localPriorityAlwaysOn: localPriorityAlwaysOn,
  AUTOSCRIPT_CARD_SOURCE: AUTOSCRIPT_CARD_SOURCE,
  AUTOSCRIPT_ORDER_SOURCE: AUTOSCRIPT_ORDER_SOURCE,
  AUTOSCRIPT_CDP_SOURCE: AUTOSCRIPT_CDP_SOURCE,
  KOLVIP_AUTOTRADE_SOURCES: KOLVIP_AUTOTRADE_SOURCES,
  DEFAULT_AUTOSCRIPT_FEED_BASE_URL: DEFAULT_AUTOSCRIPT_FEED_BASE_URL,
  AUTOSCRIPT_FEED_BASE_CANDIDATES: AUTOSCRIPT_FEED_BASE_CANDIDATES,
  AUTOSCRIPT_FEED_FRP_FALLBACK: AUTOSCRIPT_FEED_FRP_FALLBACK,
  preferRemoteAutoscriptFeed: preferRemoteAutoscriptFeed,
  buildAutoscriptFeedBaseCandidates: buildAutoscriptFeedBaseCandidates,
  mergeRelayQueueWithLocalItems: mergeRelayQueueWithLocalItems,
  mergeAutoscriptFeedSnapshot: mergeAutoscriptFeedSnapshot,
  buildAutoscriptFeedPollMergeOptions: buildAutoscriptFeedPollMergeOptions,
  autoscriptFeedSourcesUrl: autoscriptFeedSourcesUrl,
  autoscriptFeedQueueUrl: autoscriptFeedQueueUrl,
  autoscriptFeedWebSocketUrl: autoscriptFeedWebSocketUrl,
  DISPLAY_TIME_ZONE: DISPLAY_TIME_ZONE,
  DEFAULT_ITEM_RANGE: DEFAULT_ITEM_RANGE,
  ITEM_RANGE_OPTIONS: ITEM_RANGE_OPTIONS,
  LIST_FOLD_LIMIT: LIST_FOLD_LIMIT,
  parseRangeKey: parseRangeKey,
  rangeOptionLabel: rangeOptionLabel,
  startOfHongKongDay: startOfHongKongDay,
  itemTimestampMs: itemTimestampMs,
  rangeStartMs: rangeStartMs,
  itemInRange: itemInRange,
  filterItemsByRange: filterItemsByRange,
  parseTradeNumber: parseTradeNumber,
  tradeRMultipleValue: tradeRMultipleValue,
  isSettledEvaluatedTrade: isSettledEvaluatedTrade,
  isSettledTradeWin: isSettledTradeWin,
  sourceSettledTradeStats: sourceSettledTradeStats,
  parseFeedSourceCatalogStats: parseFeedSourceCatalogStats,
  resolveSourceDisplayStats: resolveSourceDisplayStats,
  dedupeCopyTradingItems: dedupeCopyTradingItems,
  COPY_TRADING_DISPLAY_MERGE_WINDOW_MS: COPY_TRADING_DISPLAY_MERGE_WINDOW_MS,
  isCopyTradingQueueItem: isCopyTradingQueueItem,
  copyTradingDisplayMergeKey: copyTradingDisplayMergeKey,
  mergeNearbyCopyTradingForDisplay: mergeNearbyCopyTradingForDisplay,
  formatCopyTradingAddOnMarker: formatCopyTradingAddOnMarker,
  copyTradingPositionKey: copyTradingPositionKey,
  COPY_POSITION_REMAINING_FULL_THRESHOLD: COPY_POSITION_REMAINING_FULL_THRESHOLD,
  computeCopyTradingPositionStateByItemId: computeCopyTradingPositionStateByItemId,
  copyTradingPositionStateForDisplayItem: copyTradingPositionStateForDisplayItem,
  copyDirectionPnlPct: copyDirectionPnlPct,
  formatCopyPnlPctDisplay: formatCopyPnlPctDisplay,
  formatCopyTradePrice: formatCopyTradePrice,
  formatCopyContentRefForDisplay: formatCopyContentRefForDisplay,
  resolveCopyCloseDisplayMetrics: resolveCopyCloseDisplayMetrics,
  computeCopyTradingLegDepthByItemId: computeCopyTradingLegDepthByItemId,
  copyTradingLegDepthForDisplayItem: copyTradingLegDepthForDisplayItem,
  formatCopyOpenMultipleLabel: formatCopyOpenMultipleLabel,
  splitCopyOpenNotionalMultipleLine: splitCopyOpenNotionalMultipleLine,
  formatSourceStatsSuffix: formatSourceStatsSuffix,
  formatSourceNameWithStats: formatSourceNameWithStats,
  foldList: foldList,
  normalizeBaseUrl: normalizeBaseUrl,
  sourcesUrl: sourcesUrl,
  queueUrl: queueUrl,
  queueLimitForRange: queueLimitForRange,
  QUEUE_LIMIT: QUEUE_LIMIT,
  QUEUE_LIMIT_MAX: QUEUE_LIMIT_MAX,
  QUEUE_LIMIT_BY_RANGE: QUEUE_LIMIT_BY_RANGE,
  toWebSocketUrl: toWebSocketUrl,
  isTradeCard: isTradeCard,
  isSignalCard: isSignalCard,
  latestSignalCard: latestSignalCard,
  truncateChannelName: truncateChannelName,
  compactHintSymbol: compactHintSymbol,
  compactHintDirection: compactHintDirection,
  compactHintPrice: compactHintPrice,
  formatLatestCardHint: formatLatestCardHint,
  parseCdpItemId: parseCdpItemId,
  isCdpSourceItem: isCdpSourceItem,
  isCdpRunSummary: isCdpRunSummary,
  isCdpFeedFragment: isCdpFeedFragment,
  cdpSignalMissingHint: cdpSignalMissingHint,
  enrichCdpSignalFields: enrichCdpSignalFields,
  formatCdpRunMainLine: formatCdpRunMainLine,
  buildCdpPlatformSummary: buildCdpPlatformSummary,
  autoscriptOrderIdentityId: autoscriptOrderIdentityId,
  describeItem: describeItem,
  formatFeedOriginLabel: formatFeedOriginLabel,
  resolveFeedOrigin: resolveFeedOrigin,
  formatTime: formatTime,
  sourceCounts: sourceCounts,
  buildSourceCountIndex: buildSourceCountIndex,
  displayFeedItems: displayFeedItems,
  isTelegramFeedDisplayItem: isTelegramFeedDisplayItem,
  isTelegramFeedNoiseItem: isTelegramFeedNoiseItem,
  sourceCountsFromIndex: sourceCountsFromIndex,
  footerTabUnseenCounts: footerTabUnseenCounts,
  footerRows: footerRows,
  footerTabUnseenCount: footerTabUnseenCount,
  applySnapshot: function () {},
  openList: function () {},
  closePanel: function () {},
  footerModel: function () { return []; }
};

if (typeof window !== 'undefined') window.TaskOsPriority = api;

function bootFooter() {
  if (typeof document === 'undefined') return;
  var footer = document.getElementById('priorityFooter');
  if (!footer || footer.getAttribute('data-priority-ready') === '1') return;
  footer.setAttribute('data-priority-ready', '1');
  try {
    mountFooter(footer);
  } catch (err) {
    quietLog(err);
  }
}

function mountFooter(footer) {
  var state = {
    sources: arrangePrioritySources(DEFAULT_SOURCES),
    items: [],
    networkConfigured: false,
    oiConfigured: false,
    autoscriptConfigured: false,
    holdSnapshot: false,
    lastError: ''
  };
  /** @type {Array<{id:string,name?:string}>} */
  var feedRegistry = [];
  var session = 0;
  var socket = null;
  var retryTimer = null;
  var backoff = 1000;
  var syncing = false;
  var wsBuffer = [];
  var panelMode = null;
  var listSource = null;
  var highlighted = Object.create(null);
  var listExpanded = Object.create(null);
  var textExpanded = Object.create(null);
  var listScrollPreserve = 0;

  function displayConfigured() {
    return state.networkConfigured || state.holdSnapshot;
  }

  var memory = null;
  var hydrateGen = 0;
  var connectedOnce = false;

  function tauriInvoke(cmd, payload) {
    var tauri = window.__TAURI__;
    if (!tauri || !tauri.core || !tauri.core.invoke) return null;
    return tauri.core.invoke(cmd, payload || {});
  }

  function readStoredBase() {
    try {
      return localStorage.getItem(STORAGE_KEYS.baseUrl);
    } catch (e) {
      return null;
    }
  }

  function readNotifyRaw() {
    try {
      return localStorage.getItem(STORAGE_KEYS.notify);
    } catch (e) {
      return null;
    }
  }

  function localBundle() {
    var secret = '';
    try {
      secret = localStorage.getItem(STORAGE_KEYS.secret) || '';
    } catch (e) {}
    return {
      baseUrl: readStoredBase() || '',
      secret: String(secret).trim(),
      autoscriptFeedBaseUrl: readStoredAutoscriptFeedBase(),
      notify: parseNotifyFlag(readNotifyRaw())
    };
  }

  function bundlesEqual(a, b) {
    if (!a || !b) return false;
    return (a.baseUrl || '') === (b.baseUrl || '')
      && (a.secret || '') === (b.secret || '')
      && (a.autoscriptFeedBaseUrl || '') === (b.autoscriptFeedBaseUrl || '')
      && ((a.notify !== false) === (b.notify !== false));
  }

  function writeLocalCache(bundle) {
    try {
      if (bundle.baseUrl) localStorage.setItem(STORAGE_KEYS.baseUrl, bundle.baseUrl);
      else localStorage.removeItem(STORAGE_KEYS.baseUrl);
      if (bundle.secret) localStorage.setItem(STORAGE_KEYS.secret, bundle.secret);
      else localStorage.removeItem(STORAGE_KEYS.secret);
      var autoscriptBase = normalizeBaseUrl(bundle.autoscriptFeedBaseUrl || '');
      if (autoscriptBase) localStorage.setItem(STORAGE_KEYS.autoscriptFeedBase, autoscriptBase);
      else localStorage.removeItem(STORAGE_KEYS.autoscriptFeedBase);
      localStorage.setItem(STORAGE_KEYS.notify, bundle.notify === false ? '0' : '1');
    } catch (e) {}
  }

  function readStoredAutoscriptFeedBase() {
    try {
      return normalizeBaseUrl(localStorage.getItem(STORAGE_KEYS.autoscriptFeedBase) || '') || '';
    } catch (e) {
      return '';
    }
  }

  function autoscriptFeedBaseFromMemory() {
    if (memory && memory.autoscriptFeedBaseUrl) {
      return normalizeBaseUrl(memory.autoscriptFeedBaseUrl) || '';
    }
    return readStoredAutoscriptFeedBase();
  }

  function readConfig() {
    if (memory) return resolvePriorityConfig(memory.baseUrl, memory.secret);
    var local = localBundle();
    return resolvePriorityConfig(local.baseUrl, local.secret);
  }

  function notificationsEnabled() {
    if (memory) return memory.notify !== false;
    return parseNotifyFlag(readNotifyRaw());
  }

  function persistBundle(bundle) {
    memory = {
      baseUrl: bundle.baseUrl || '',
      secret: bundle.secret || '',
      autoscriptFeedBaseUrl: normalizeBaseUrl(bundle.autoscriptFeedBaseUrl || '') || '',
      notify: bundle.notify !== false,
      storePresent: !!bundle.storePresent
    };
    var pending = tauriInvoke('save_priority_config', {
      baseUrl: memory.baseUrl,
      secret: memory.secret,
      notify: memory.notify,
      autoscriptFeedBaseUrl: memory.autoscriptFeedBaseUrl || ''
    });
    // Cache after the keychain write so the other window does not hydrate a stale entry.
    if (!pending) {
      writeLocalCache(memory);
      return Promise.resolve();
    }
    return pending.then(function () {
      memory.storePresent = true;
      writeLocalCache(memory);
    }, function (err) {
      writeLocalCache(memory);
      throw err;
    });
  }

  function finishHydrate(gen, next) {
    if (gen !== hydrateGen) return;
    var prev = memory;
    var same = !!(prev && bundlesEqual(prev, next));
    if (!same) {
      memory = {
        baseUrl: next.baseUrl || '',
        secret: next.secret || '',
        autoscriptFeedBaseUrl: normalizeBaseUrl(next.autoscriptFeedBaseUrl || '') || '',
        notify: next.notify !== false,
        storePresent: !!next.storePresent
      };
      writeLocalCache(memory);
    }
    fillSettingsForm();
    var connectionSame = !!(prev && memory
      && (prev.baseUrl || '') === (memory.baseUrl || '')
      && (prev.secret || '') === (memory.secret || '')
      && (prev.autoscriptFeedBaseUrl || '') === (memory.autoscriptFeedBaseUrl || ''));
    if (connectionSame && connectedOnce) return;
    connectedOnce = true;
    restart();
  }

  function hydrateConfig() {
    var gen = ++hydrateGen;
    var local = localBundle();
    var pending = tauriInvoke('load_priority_config');
    if (!pending) {
      finishHydrate(gen, local);
      return;
    }
    // A hung macOS keychain read otherwise never reaches finishHydrate, so the
    // footer stays on 未配置 even when this origin already has a secret.
    if (local.secret || local.baseUrl) {
      finishHydrate(gen, local);
    }
    pending.then(function (shared) {
      if (gen !== hydrateGen) return;
      var next = reconcilePriorityStore(shared, local);
      if (!next.migrate) {
        finishHydrate(gen, next);
        return;
      }
      persistBundle(next).then(function () {
        next.storePresent = true;
        finishHydrate(gen, next);
      }, function () {
        finishHydrate(gen, next);
      });
    }, function () {
      finishHydrate(gen, local);
    });
  }

  function loadSeen() {
    try {
      var raw = localStorage.getItem(STORAGE_KEYS.seen);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      var out = {};
      Object.keys(parsed).forEach(function (key) {
        if (!Array.isArray(parsed[key])) return;
        out[key] = parsed[key].filter(function (id) { return typeof id === 'string' && id; });
      });
      return out;
    } catch (e) {
      return {};
    }
  }

  function saveSeen(map) {
    try {
      localStorage.setItem(STORAGE_KEYS.seen, JSON.stringify(map));
    } catch (e) {}
  }

  /** 气泡 WebView 里 localStorage 偶发不写回；内存值保证本次会话内范围切换生效 */
  var activeRangeKey = '';

  function readRangeKey() {
    if (activeRangeKey) return parseRangeKey(activeRangeKey);
    try {
      activeRangeKey = parseRangeKey(localStorage.getItem(STORAGE_KEYS.range));
    } catch (e) {
      activeRangeKey = DEFAULT_ITEM_RANGE;
    }
    return activeRangeKey;
  }

  function writeRangeKey(key) {
    activeRangeKey = parseRangeKey(key);
    footerRowsRenderKey = '';
    try {
      localStorage.setItem(STORAGE_KEYS.range, activeRangeKey);
    } catch (e) {}
    return activeRangeKey;
  }

  function readFooterTabKey() {
    try {
      return parseFooterTabKey(localStorage.getItem(STORAGE_KEYS.footerTab));
    } catch (e) {
      return DEFAULT_FOOTER_TAB;
    }
  }

  function writeFooterTabKey(key) {
    var next = parseFooterTabKey(key);
    try {
      localStorage.setItem(STORAGE_KEYS.footerTab, next);
    } catch (e) {}
    return next;
  }

  function currentFooterTab() {
    return readFooterTabKey();
  }

  function currentRange() {
    return readRangeKey();
  }

  function visibleItems() {
    if (renderPass && renderPass.visible) return renderPass.visible;
    return filterItemsByRange(state.items, currentRange(), new Date());
  }

  function footerTabSources() {
    var tab = currentFooterTab();
    if (tab === 'main') {
      return arrangeSourcesForFooterTab('main', state.sources, state.items);
    }
    var pool = feedRegistry.length ? feedRegistry : state.sources;
    return arrangeSourcesForFooterTab(tab, pool, state.items);
  }

  function sourceName(id) {
    for (var i = 0; i < state.sources.length; i++) {
      if (state.sources[i].id === id) return state.sources[i].name || id;
    }
    return id || '';
  }

  function catalogSourceById(sourceId) {
    var want = String(sourceId || '').trim();
    if (!want) return null;
    var pool = feedRegistry.length ? feedRegistry : state.sources;
    for (var i = 0; i < pool.length; i++) {
      if (pool[i] && pool[i].id === want) return pool[i];
    }
    return null;
  }

  function sourceDisplayLabel(sourceId) {
    var id = String(sourceId || '').trim();
    if (!id) return '';
    var catalog = catalogSourceById(id);
    var base = feedSourceRowName(catalog || { id: id, name: sourceName(id) }, visibleItems(), null);
    if (!base) base = id;
    var stats = resolveSourceDisplayStats(
      visibleItems(),
      id,
      currentRange(),
      new Date(),
      catalog,
      feedRegistry.length ? feedRegistry : state.sources
    );
    var labeled = formatSourceNameWithStats(base, stats);
    var pool = feedRegistry.length ? feedRegistry : state.sources;
    return withCopyLeadFavoriteStar(labeled, id, buildCopyLeadFavoriteIndex(pool, visibleItems()));
  }

  function itemListSourceLabel(item) {
    if (!item) return '';
    var id = String(item.source || '').trim();
    var base = resolveFeedSourceDisplayName(id, item) || sourceName(id) || id;
    if (!isCopyLeadSourceId(id)) return base;
    var pool = feedRegistry.length ? feedRegistry : state.sources;
    return withCopyLeadFavoriteStar(base, id, buildCopyLeadFavoriteIndex(pool, state.items));
  }

  function ensureSource(id, hintItem) {
    if (!id) return;
    var label = resolveFeedSourceDisplayName(id, hintItem);
    for (var i = 0; i < state.sources.length; i++) {
      if (state.sources[i].id !== id) continue;
      if (label && label !== id && (state.sources[i].name === id || !state.sources[i].name)) {
        state.sources[i].name = label;
      }
      return;
    }
    state.sources = arrangePrioritySources(state.sources.concat([{ id: id, name: label || id }]));
  }

  function writeDebugState() {
    try {
      localStorage.setItem(STORAGE_KEYS.debug, JSON.stringify({
        t: Date.now(),
        hasTauri: !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke),
        configured: !!state.networkConfigured,
        lastError: String(state.lastError || '').slice(0, 160),
        sourceCount: (state.sources || []).length,
        itemCount: (state.items || []).length,
        visibleCount: visibleItems().length,
        oi: !!state.oiConfigured,
        autoscript: !!state.autoscriptConfigured,
        autoscriptBase: selectedAutoscriptBase || '',
        oiBase: selectedOiBase || '',
        range: currentRange()
      }));
    } catch (e) {}
  }

  var footerRowsRenderKey = '';
  /** @type {{ rangeKey: string, seen: object, visible: Array, tabUnseen: object, countIndex: object } | null} */
  var renderPass = null;

  function beginRenderPass() {
    var rangeKey = currentRange();
    if (renderPass && renderPass.rangeKey === rangeKey) return;
    if (renderPass) renderPass = null;
    var seen = loadSeen();
    var visible = filterItemsByRange(state.items, rangeKey, new Date());
    renderPass = {
      rangeKey: rangeKey,
      seen: seen,
      visible: visible,
      tabUnseen: footerTabUnseenCounts(visible, seen),
      countIndex: buildSourceCountIndex(visible, seen),
    };
  }

  function endRenderPass() {
    renderPass = null;
  }

  function seenForRender() {
    return renderPass && renderPass.seen ? renderPass.seen : loadSeen();
  }

  function renderAfterFooterTabChange() {
    beginRenderPass();
    try {
      footerRowsRenderKey = '';
      renderFooter();
      paintFooterTabButtons(document.getElementById('priorityFooterTabs'));
    } finally {
      endRenderPass();
    }
  }

  function renderFooter() {
    var host = document.getElementById('priorityRows');
    if (!host) return;
    var seen = seenForRender();
    var visible = visibleItems();
    var countIndex = renderPass && renderPass.countIndex ? renderPass.countIndex : null;
    var tabSources = footerTabSources();
    var catalog = feedRegistry.length ? feedRegistry : state.sources;
    var rows = footerRows(
      tabSources,
      visible,
      seen,
      displayConfigured(),
      localPriorityAlwaysOn(),
      countIndex,
      currentRange(),
      new Date(),
      catalog
    );
    var key = currentRange() + '|' + rows.map(function (row) {
      return [row.id, row.name, row.messages, row.newCards, row.unconfigured ? 1 : 0].join('\t');
    }).join('\n');
    if (key === footerRowsRenderKey && host.childElementCount === rows.length) {
      var errOnly = document.getElementById('priorityFooterError');
      if (errOnly) {
        if (state.lastError) {
          errOnly.hidden = false;
          errOnly.textContent = '连接中转失败，正在重试（可切换更大时间范围，连接成功前可能为空）';
        } else {
          errOnly.hidden = true;
          errOnly.textContent = '';
        }
      }
      writeDebugState();
      return;
    }
    footerRowsRenderKey = key;
    host.textContent = '';
    rows.forEach(function (row) {
      var el = document.createElement('div');
      el.className = 'priority-row' + (row.unconfigured ? ' is-unconfigured' : '');
      el.setAttribute('data-source', row.id);
      el.title = '双击查看完整列表';

      var name = document.createElement('span');
      name.className = 'priority-name priority-source-name';
      name.setAttribute('aria-readonly', 'true');
      name.textContent = row.name;
      if (row.unconfigured) {
        var tag = document.createElement('small');
        tag.textContent = '未配置';
        name.appendChild(tag);
      }

      var messages = document.createElement('span');
      messages.className = 'priority-stat';
      messages.title = '消息数';
      var messageLabel = document.createElement('b');
      messageLabel.textContent = '消息';
      messages.appendChild(messageLabel);
      messages.appendChild(document.createTextNode(String(row.messages)));

      var fresh = document.createElement('span');
      fresh.className = 'priority-stat priority-new' + (row.newCards > 0 ? ' is-hot' : '');
      fresh.title = '新交易卡片数';
      var freshLabel = document.createElement('b');
      freshLabel.textContent = '新卡';
      fresh.appendChild(freshLabel);
      fresh.appendChild(document.createTextNode(String(row.newCards)));

      el.appendChild(name);
      el.appendChild(messages);
      el.appendChild(fresh);
      host.appendChild(el);
    });
    footer.title = state.lastError
      ? '优先队列暂时不可用，正在重试。双击仍可查看已收到的列表。'
      : '双击查看完整列表';
    var errEl = document.getElementById('priorityFooterError');
    if (errEl) {
      if (state.lastError) {
        errEl.hidden = false;
        errEl.textContent = '连接中转失败，正在重试（可切换更大时间范围，连接成功前可能为空）';
      } else {
        errEl.hidden = true;
        errEl.textContent = '';
      }
    }
    writeDebugState();
  }

  var listMergeById = Object.create(null);
  var listItemById = Object.create(null);

  function itemsForList() {
    var packed = displayFeedItems(visibleItems(), listSource || null);
    listMergeById = packed.mergeById;
    listItemById = packed.itemById || Object.create(null);
    return packed.items;
  }

  function renderList() {
    var list = document.getElementById('priorityPanelList');
    var title = document.getElementById('priorityPanelTitle');
    if (title) {
      var titleIsSource = panelMode === 'list' && !!listSource;
      title.classList.toggle('priority-source-name', titleIsSource);
      if (panelMode === 'settings') title.textContent = '优先队列设置';
      else if (!listSource) title.textContent = '全部来源';
      else title.textContent = sourceDisplayLabel(listSource);
    }
    if (!list) return;
    list.hidden = panelMode !== 'list';
    if (panelMode !== 'list') return;
    if (list && !list.hidden) listScrollPreserve = list.scrollTop || 0;
    list.textContent = '';
    var items = itemsForList();
    var copyFeedItems = Object.keys(listItemById).map(function (id) { return listItemById[id]; });
    var copyPosStateByItemId = computeCopyTradingPositionStateByItemId(copyFeedItems);
    var legDepthByItemId = computeCopyTradingLegDepthByItemId(copyFeedItems);
    if (!items.length) {
      var empty = document.createElement('p');
      empty.className = 'priority-empty';
      var ranged = currentRange() !== 'all';
      var hadOlder = ranged && state.items.some(function (item) {
        return item && (!listSource || itemBelongsToFeedSource(item, listSource));
      });
      if (hadOlder) {
        var rangeLbl = rangeOptionLabel(currentRange());
        var widerCount = 0;
        if (listSource && prioritySourceTab(listSource) === 'telegram' && currentRange() !== 'week' && currentRange() !== '30d' && currentRange() !== 'all') {
          widerCount = countDisplayFeedItemsForSource(state.items, listSource, 'week', new Date());
        }
        if (widerCount > 0) {
          empty.textContent = '当前「' + rangeLbl + '」下无可展示卡片，近一周内有 ' + widerCount + ' 条，请点「近一周」';
        } else {
          empty.textContent = '该时段暂无消息（当前：' + rangeLbl + '）';
        }
      } else if (listSource === OI_REPORT_SOURCE_ID) {
        empty.textContent = state.oiConfigured ? '暂无 BTC/ETH 5m 放量影线' : '未连接到本机 /oi（127.0.0.1:8765）';
      } else if (isExtendedAutoscriptFeedSourceId(listSource)) {
        empty.textContent = state.autoscriptConfigured
          ? '暂无记录'
          : '未连接到 auto-script 实时源（本机 127.0.0.1:3852 或 ' + AUTOSCRIPT_FEED_FRP_FALLBACK + '；可在连接设置填写 Mac FRP 地址）';
      } else {
        empty.textContent = displayConfigured()
          ? '暂无消息'
          : '填写本机密钥后即可拉取消息。未保存地址时使用 https://op.g.ezcoin.ink。';
      }
      list.appendChild(empty);
      return;
    }
    var restoreScroll = listScrollPreserve;
    var foldKey = listSource || '*';
    var folded = foldList(items, LIST_FOLD_LIMIT, !!listExpanded[foldKey]);
    folded.items.forEach(function (item) {
      var view = describeItem(item, itemListSourceLabel(item));
      var article = document.createElement('article');
      article.className = 'priority-item' + (highlighted[item.id] ? ' is-new' : '');

      var meta = document.createElement('div');
      meta.className = 'priority-item-meta';
      var time = document.createElement('time');
      time.textContent = formatTime(view.time);
      time.dateTime = view.time || '';
      meta.appendChild(time);
      var src = document.createElement('span');
      src.className = 'priority-source-name';
      src.setAttribute('aria-readonly', 'true');
      src.textContent = view.sourceName || item.source || '';
      meta.appendChild(src);
      if (view.feedOrigin) {
        var feedOrigin = document.createElement('span');
        feedOrigin.className = 'priority-feed-origin';
        feedOrigin.textContent = view.feedOrigin;
        meta.appendChild(feedOrigin);
      }
      if (view.channel && normChanLabel(view.channel) !== normChanLabel(view.sourceName)) {
        var feedChannel = document.createElement('span');
        feedChannel.className = 'priority-feed-channel';
        feedChannel.textContent = view.channel;
        meta.appendChild(feedChannel);
      }
      if (view.via) {
        var via = document.createElement('span');
        via.textContent = view.via;
        meta.appendChild(via);
      }
      if (highlighted[item.id]) {
        var badge = document.createElement('span');
        badge.className = 'priority-badge';
        badge.textContent = '新';
        meta.appendChild(badge);
      }
      var copyMerge = listMergeById[item.id];
      if (copyMerge && copyMerge.extraLegs > 0) {
        var addon = document.createElement('span');
        addon.className = 'priority-copy-addon';
        addon.title = '短时加仓 ' + copyMerge.extraLegs + ' 笔';
        addon.textContent = formatCopyTradingAddOnMarker(copyMerge);
        meta.appendChild(addon);
      }
      if (isCopyTradingQueueItem(item)) {
        var legN = copyTradingLegDepthForDisplayItem(item, legDepthByItemId, listMergeById, listItemById);
        var multLabel = formatCopyOpenMultipleLabel(view.openNotionalMultiple, legN, view.isClose);
        if (multLabel) {
          var openMultiple = document.createElement('span');
          openMultiple.className = 'priority-copy-multiple';
          openMultiple.title = view.isClose
            ? '本笔平仓后剩余累进倍数（腿数）' + (legN != null ? '：' + legN : '')
            : '当前累进倍数（腿数）' + (legN != null ? '：' + legN : '');
          openMultiple.textContent = multLabel;
          meta.appendChild(openMultiple);
        }
      } else if (view.openNotionalMultiple) {
        var openMultipleLegacy = document.createElement('span');
        openMultipleLegacy.className = 'priority-copy-multiple';
        openMultipleLegacy.textContent = view.openNotionalMultiple;
        meta.appendChild(openMultipleLegacy);
      }
      article.appendChild(meta);

      if (isCdpRunSummary(item)) {
        var cdpSignal = enrichCdpSignalFields(item, state.items);
        var cdpMain = document.createElement('div');
        cdpMain.className = 'priority-item-main priority-item-cdp-card';
        var cdpHead = document.createElement('b');
        cdpHead.textContent = formatCdpRunMainLine(cdpSignal);
        cdpMain.appendChild(cdpHead);
        var missHint = cdpSignalMissingHint(cdpSignal);
        if (missHint) {
          var cdpMiss = document.createElement('span');
          cdpMiss.className = 'priority-cdp-miss';
          cdpMiss.textContent = missHint;
          cdpMain.appendChild(cdpMiss);
        }
        article.appendChild(cdpMain);
        var cdpSummary = buildCdpPlatformSummary(item, state.items);
        if (cdpSummary) {
          var cdpText = document.createElement('p');
          cdpText.className = 'priority-item-text priority-item-cdp-summary';
          cdpText.textContent = cdpSummary;
          if (item.id) cdpText.setAttribute('data-fold-id', item.id);
          article.appendChild(cdpText);
        }
      } else if (
        view.symbol || view.direction || view.yieldValue
        || (metaOf(item).via === 'copy_trading' && view.isClose)
      ) {
        var main = document.createElement('div');
        main.className = 'priority-item-main';
        var copyCloseMetrics = null;
        if (metaOf(item).via === 'copy_trading' && view.isClose) {
          var closeTag = document.createElement('span');
          closeTag.className = 'priority-copy-close-tag';
          var copyClosePos = copyTradingPositionStateForDisplayItem(item, copyPosStateByItemId, listMergeById, listItemById);
          copyCloseMetrics = resolveCopyCloseDisplayMetrics(item, copyClosePos);
          if (metaOf(item).event === 'copy_settled') closeTag.textContent = '结算';
          else if (copyCloseMetrics.closeKind === 'full') closeTag.textContent = '全部平仓';
          else if (copyCloseMetrics.closeKind === 'partial') closeTag.textContent = '部分平仓';
          else closeTag.textContent = '平仓';
          main.appendChild(closeTag);
        }
        if (view.symbol) {
          var sym = document.createElement('b');
          sym.textContent = view.symbol;
          main.appendChild(sym);
        }
        if (view.direction) {
          var dir = document.createElement('span');
          dir.textContent = view.direction;
          main.appendChild(dir);
        }
        if (metaOf(item).via === 'copy_trading' && view.isClose) {
          if (!copyCloseMetrics) {
            copyCloseMetrics = resolveCopyCloseDisplayMetrics(
              item,
              copyTradingPositionStateForDisplayItem(item, copyPosStateByItemId, listMergeById, listItemById),
            );
          }
          if (copyCloseMetrics.avgEntryPx != null || copyCloseMetrics.exitPx != null) {
            var legLine = document.createElement('span');
            legLine.className = 'priority-copy-legline';
            var legParts = [];
            if (copyCloseMetrics.avgEntryPx != null) {
              legParts.push('入场 ' + formatCopyTradePrice(copyCloseMetrics.avgEntryPx));
            }
            if (copyCloseMetrics.exitPx != null) {
              legParts.push('出场 ' + formatCopyTradePrice(copyCloseMetrics.exitPx));
            }
            legLine.textContent = legParts.join(' · ');
            main.appendChild(legLine);
          }
          if (copyCloseMetrics.pnlPct != null) {
            var yldCopy = document.createElement('span');
            yldCopy.className = 'priority-copy-pnl';
            yldCopy.textContent = '盈亏 ' + formatCopyPnlPctDisplay(copyCloseMetrics.pnlPct);
            main.appendChild(yldCopy);
          }
        } else if (view.yieldValue) {
          var yld = document.createElement('span');
          yld.textContent = '收益 ' + view.yieldValue;
          main.appendChild(yld);
        }
        article.appendChild(main);
      }
      if (view.interval || view.volumeSurge || view.pattern) {
        var spec = document.createElement('div');
        spec.className = 'priority-item-main priority-item-oi';
        if (view.interval) {
          var tf = document.createElement('span');
          tf.textContent = '周期 ' + view.interval;
          spec.appendChild(tf);
        }
        if (view.volumeSurge) {
          var vol = document.createElement('span');
          vol.textContent = '放量 ' + view.volumeSurge;
          spec.appendChild(vol);
        }
        if (view.pattern) {
          var pat = document.createElement('span');
          pat.textContent = '形态 ' + view.pattern;
          spec.appendChild(pat);
        }
        article.appendChild(spec);
      }
      var copyTradePos = isCopyTradingQueueItem(item)
        ? copyTradingPositionStateForDisplayItem(item, copyPosStateByItemId, listMergeById, listItemById)
        : null;
      var copyTradeClose = metaOf(item).via === 'copy_trading' && view.isClose;
      var copyCloseTradeMetrics = copyTradeClose
        ? resolveCopyCloseDisplayMetrics(item, copyTradePos)
        : null;
      var showTradeRow = !isCdpRunSummary(item) && !copyTradeClose && (
        view.status || view.exchange || view.platform || view.reason || view.entry || view.cardId
        || (copyTradePos && copyTradePos.legCount > 1 && copyTradePos.avgEntryPx != null)
      );
      if (showTradeRow) {
        var trade = document.createElement('div');
        trade.className = 'priority-item-main priority-item-trade';
        if (view.exchange) {
          var ex = document.createElement('span');
          ex.textContent = view.exchange;
          trade.appendChild(ex);
        }
        if (view.platform) {
          var plat = document.createElement('span');
          plat.textContent = view.platform;
          trade.appendChild(plat);
        }
        if (view.status) {
          var st = document.createElement('span');
          st.className = 'priority-status is-' + String(view.status).toLowerCase();
          st.textContent = view.status === 'waiting' ? '待触发区间市价'
            : view.status === 'ok' || view.status === 'filled' ? '成功'
            : view.status === 'failed' || view.status === 'fail' ? '失败'
            : view.status;
          trade.appendChild(st);
        }
        if (copyTradeClose && copyCloseTradeMetrics) {
          if (copyCloseTradeMetrics.avgEntryPx != null) {
            var avgEn = document.createElement('span');
            avgEn.textContent = '均价 ' + formatCopyTradePrice(copyCloseTradeMetrics.avgEntryPx);
            trade.appendChild(avgEn);
          }
          if (copyCloseTradeMetrics.exitPx != null) {
            var exitEn = document.createElement('span');
            exitEn.textContent = '出场 ' + formatCopyTradePrice(copyCloseTradeMetrics.exitPx);
            trade.appendChild(exitEn);
          }
          if (copyCloseTradeMetrics.pnlPct != null) {
            var pnlEn = document.createElement('span');
            pnlEn.className = 'priority-copy-pnl';
            pnlEn.textContent = '盈亏 ' + formatCopyPnlPctDisplay(copyCloseTradeMetrics.pnlPct);
            trade.appendChild(pnlEn);
          }
        } else if (!copyTradeClose && copyTradePos && copyTradePos.legCount > 1 && copyTradePos.avgEntryPx != null) {
          var avgOpen = document.createElement('span');
          avgOpen.textContent = '均价 ' + formatCopyTradePrice(copyTradePos.avgEntryPx);
          trade.appendChild(avgOpen);
        } else if (view.entry) {
          var en = document.createElement('span');
          en.textContent = '入场 ' + view.entry;
          trade.appendChild(en);
        }
        var copyRef = formatCopyContentRefForDisplay(view.cardId);
        if (copyRef && !copyTradeClose) {
          var cid = document.createElement('span');
          cid.className = 'priority-copy-ref';
          cid.title = view.cardId ? String(view.cardId) : '';
          cid.textContent = copyRef;
          trade.appendChild(cid);
        } else if (view.cardId && !copyTradeClose) {
          var cidPlain = document.createElement('span');
          cidPlain.textContent = '#' + view.cardId;
          trade.appendChild(cidPlain);
        }
        if (view.reason) {
          var rs = document.createElement('span');
          rs.className = 'priority-reason';
          rs.textContent = view.reason;
          trade.appendChild(rs);
        }
        article.appendChild(trade);
      }
      if (!isCdpRunSummary(item) && view.text) {
        var text = document.createElement('p');
        text.className = 'priority-item-text';
        text.textContent = view.text;
        if (item.id) text.setAttribute('data-fold-id', item.id);
        article.appendChild(text);
      }
      list.appendChild(article);
    });
    if (folded.hidden > 0 || !!listExpanded[foldKey]) {
      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'priority-fold-btn';
      more.textContent = listExpanded[foldKey]
        ? '收起'
        : ('展开其余 ' + folded.hidden + ' 条');
      more.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        listExpanded[foldKey] = !listExpanded[foldKey];
        renderList();
      });
      more.addEventListener('dblclick', function (event) {
        event.preventDefault();
        event.stopPropagation();
      });
      list.appendChild(more);
    }
    prepareTextFolds(list);
    if (restoreScroll > 0 && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () {
        if (list) list.scrollTop = restoreScroll;
      });
    }
  }

  function prepareTextFolds(list) {
    if (!list || typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(function () {
      var nodes = list.querySelectorAll('.priority-item-text[data-fold-id]');
      for (var i = 0; i < nodes.length; i++) {
        wireTextFold(nodes[i]);
      }
    });
  }

  function wireTextFold(textEl) {
    if (!textEl || textEl.getAttribute('data-fold-ready') === '1') return;
    var id = textEl.getAttribute('data-fold-id');
    if (!id) return;
    var expanded = !!textExpanded[id];
    textEl.classList.toggle('is-folded', !expanded);
    var overflows;
    if (expanded) {
      textEl.classList.add('is-folded');
      overflows = textEl.scrollHeight > textEl.clientHeight + 1;
      textEl.classList.remove('is-folded');
    } else {
      overflows = textEl.scrollHeight > textEl.clientHeight + 1;
      if (!overflows) textEl.classList.remove('is-folded');
    }
    if (!overflows) return;
    textEl.setAttribute('data-fold-ready', '1');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'priority-more';
    btn.textContent = expanded ? '收起' : '展开';
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      textExpanded[id] = !textExpanded[id];
      renderList();
    });
    btn.addEventListener('dblclick', function (event) {
      event.preventDefault();
      event.stopPropagation();
    });
    if (textEl.parentNode) textEl.parentNode.insertBefore(btn, textEl.nextSibling);
  }

  function applyFooterTabButtonState(btn, opt, current, tabFresh) {
    btn.className = current === opt.id ? 'is-on' : '';
    btn.setAttribute('aria-selected', current === opt.id ? 'true' : 'false');
    var badge = btn.querySelector('.priority-tab-badge');
    if (tabFresh > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'priority-tab-badge';
        btn.appendChild(badge);
      }
      badge.textContent = String(tabFresh > 99 ? '99+' : tabFresh);
      badge.title = '未读新卡 ' + tabFresh;
    } else if (badge) badge.remove();
  }

  function paintFooterTabButtons(host) {
    if (!host) return;
    var current = currentFooterTab();
    var unseen = renderPass && renderPass.tabUnseen
      ? renderPass.tabUnseen
      : footerTabUnseenCounts(visibleItems(), seenForRender());
    if (host.childElementCount === PRIORITY_FOOTER_TABS.length) {
      var incrementalOk = true;
      PRIORITY_FOOTER_TABS.forEach(function (opt, index) {
        var btn = host.children[index];
        if (!btn || btn.getAttribute('data-footer-tab') !== opt.id) {
          incrementalOk = false;
          return;
        }
        applyFooterTabButtonState(btn, opt, current, unseen[opt.id] || 0);
      });
      if (incrementalOk) return;
    }
    host.textContent = '';
    PRIORITY_FOOTER_TABS.forEach(function (opt) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-footer-tab', opt.id);
      btn.appendChild(document.createTextNode(opt.name));
      applyFooterTabButtonState(btn, opt, current, unseen[opt.id] || 0);
      btn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        writeFooterTabKey(opt.id);
        if (panelMode) render();
        else renderAfterFooterTabChange();
      });
      btn.addEventListener('dblclick', function (event) {
        event.preventDefault();
        event.stopPropagation();
      });
      host.appendChild(btn);
    });
  }

  function paintRangeButtons(host) {
    if (!host) return;
    var current = currentRange();
    if (host.childElementCount === ITEM_RANGE_OPTIONS.length) {
      var incrementalOk = true;
      ITEM_RANGE_OPTIONS.forEach(function (opt, index) {
        var btn = host.children[index];
        if (!btn || btn.getAttribute('data-range') !== opt.id) {
          incrementalOk = false;
          return;
        }
        btn.className = current === opt.id ? 'is-on' : '';
        btn.setAttribute('aria-pressed', current === opt.id ? 'true' : 'false');
      });
      if (incrementalOk) return;
    }
    host.textContent = '';
    ITEM_RANGE_OPTIONS.forEach(function (opt) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-range', opt.id);
      btn.className = current === opt.id ? 'is-on' : '';
      btn.setAttribute('aria-pressed', current === opt.id ? 'true' : 'false');
      btn.textContent = opt.name;
      btn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (currentRange() === opt.id) return;
        writeRangeKey(opt.id);
        if (panelMode) render();
        else renderAfterRangeChange();
        syncAutoscriptFeedForRangeChange();
      });
      btn.addEventListener('dblclick', function (event) {
        event.preventDefault();
        event.stopPropagation();
      });
      host.appendChild(btn);
    });
  }

  function renderAfterRangeChange() {
    beginRenderPass();
    try {
      renderFooter();
      paintRangeButtons(document.getElementById('priorityFooterRange'));
      updatePriorityFilterHint();
    } finally {
      endRenderPass();
    }
  }

  function updatePriorityFilterHint() {
    var hint = document.getElementById('priorityFilterHint');
    if (!hint) return;
    var latestHint = formatLatestCardHint(latestSignalCard(state.items || []));
    if (latestHint) {
      hint.hidden = false;
      hint.textContent = latestHint;
      hint.title = latestHint;
      hint.classList.add('is-latest');
      return;
    }
    hint.classList.remove('is-latest');
    hint.removeAttribute('title');
    var total = (state.items || []).length;
    var visible = visibleItems().length;
    var hiddenCount = total - visible;
    if (currentRange() !== 'all' && hiddenCount > 0 && visible === 0) {
      hint.hidden = false;
      hint.textContent = '该时段暂无消息（当前：' + rangeOptionLabel(currentRange()) + '），已隐藏 ' + hiddenCount + ' 条，可切换范围';
    } else if (currentRange() !== 'all' && hiddenCount > 0) {
      hint.hidden = false;
      hint.textContent = '已按「' + rangeOptionLabel(currentRange()) + '」筛选，另有 ' + hiddenCount + ' 条更早记录';
    } else {
      hint.hidden = true;
      hint.textContent = '';
    }
  }

  function renderRangeBars() {
    var tabBar = document.getElementById('priorityFooterTabs');
    var footerBar = document.getElementById('priorityFooterRange');
    var listBar = document.getElementById('priorityRangeBar');
    var hint = document.getElementById('priorityFilterHint');
    if (tabBar) tabBar.hidden = false;
    if (footerBar) footerBar.hidden = false;
    if (listBar) listBar.hidden = panelMode !== 'list';
    paintFooterTabButtons(tabBar);
    paintRangeButtons(footerBar);
    paintRangeButtons(listBar);
    paintRangeButtons(document.getElementById('prioritySettingsRange'));
    updatePriorityFilterHint();
  }

  function renderSourceField() {
    var el = document.getElementById('prioritySourceNames');
    if (!el) return;
    el.value = sourceLabelText(state.sources);
    el.disabled = true;
    el.readOnly = true;
    el.tabIndex = -1;
    el.setAttribute('aria-readonly', 'true');
  }

  var liveRenderLastFlush = 0;
  var liveRenderTimer = null;
  var liveRenderPending = false;

  function cancelCoalescedRender() {
    if (liveRenderTimer) {
      clearTimeout(liveRenderTimer);
      liveRenderTimer = null;
    }
    liveRenderPending = false;
  }

  function scheduleCoalescedRender() {
    liveRenderPending = true;
    var plan = planPriorityLiveRender({
      now: Date.now(),
      lastFlushAt: liveRenderLastFlush,
      timerActive: !!liveRenderTimer,
      intervalMs: PRIORITY_LIVE_RENDER_COALESCE_MS
    });
    if (plan.action === 'wait') return;
    if (plan.action === 'flush') {
      if (liveRenderTimer) {
        clearTimeout(liveRenderTimer);
        liveRenderTimer = null;
      }
      liveRenderLastFlush = Date.now();
      liveRenderPending = false;
      render();
      return;
    }
    liveRenderTimer = setTimeout(function () {
      liveRenderTimer = null;
      if (!liveRenderPending) return;
      liveRenderLastFlush = Date.now();
      liveRenderPending = false;
      render();
    }, plan.delayMs || PRIORITY_LIVE_RENDER_COALESCE_MS);
  }

  function render() {
    cancelCoalescedRender();
    liveRenderLastFlush = Date.now();
    beginRenderPass();
    try {
      renderFooter();
      renderSourceField();
      renderRangeBars();
      if (panelMode) renderList();
    } finally {
      endRenderPass();
    }
  }

  function requestLayout(mode) {
    var tauri = window.__TAURI__;
    if (!tauri || !tauri.core || !tauri.core.invoke) return;
    tauri.core.invoke('set_price_bubble_layout', { mode: mode }).catch(function () {});
  }

  function fillSettingsForm() {
    var cfg = readConfig();
    var baseInput = document.getElementById('priorityBaseUrl');
    var autoscriptInput = document.getElementById('priorityAutoscriptFeedBase');
    var secretInput = document.getElementById('prioritySecret');
    var notifyInput = document.getElementById('priorityNotify');
    var baseStored = memory ? memory.baseUrl : readStoredBase();
    var autoscriptStored = autoscriptFeedBaseFromMemory();
    if (baseInput && document.activeElement !== baseInput) baseInput.value = displayBaseUrl(baseStored);
    if (autoscriptInput && document.activeElement !== autoscriptInput) {
      autoscriptInput.value = autoscriptStored || AUTOSCRIPT_FEED_FRP_FALLBACK;
    }
    if (secretInput && document.activeElement !== secretInput) secretInput.value = cfg.secret;
    if (notifyInput && document.activeElement !== notifyInput) notifyInput.checked = notificationsEnabled();
    renderSourceField();
  }

  function showPanel() {
    var panel = document.getElementById('priorityPanel');
    if (!panel) return;
    panel.hidden = false;
    document.body.classList.add('priority-expanded');
    var details = document.getElementById('prioritySettingsDetails');
    if (details) details.open = panelMode === 'settings';
    fillSettingsForm();
    render();
  }

  function closePanel() {
    panelMode = null;
    listSource = null;
    highlighted = Object.create(null);
    var panel = document.getElementById('priorityPanel');
    if (panel) panel.hidden = true;
    document.body.classList.remove('priority-expanded');
    requestLayout('compact');
    renderFooter();
  }

  function markTradeCardsSeen(sourceId) {
    var seenMap = loadSeen();
    var grouped = Object.create(null);
    state.items.forEach(function (item) {
      if (sourceId && !itemBelongsToFeedSource(item, sourceId)) return;
      if (!isTradeCard(item) || !item.id) return;
      var set = seenSet(seenMap, item.source);
      if (!set[item.id]) highlighted[item.id] = true;
      if (!grouped[item.source]) grouped[item.source] = [];
      grouped[item.source].push(item.id);
    });
    Object.keys(grouped).forEach(function (sid) {
      seenMap = markSeen(seenMap, sid, grouped[sid]);
    });
    saveSeen(seenMap);
  }

  function openList(sourceId) {
    panelMode = 'list';
    listSource = sourceId || null;
    highlighted = Object.create(null);
    markTradeCardsSeen(listSource);
    showPanel();
    requestLayout('list');
  }

  function openSettings() {
    panelMode = 'settings';
    listSource = null;
    showPanel();
    requestLayout('settings');
  }

  function stopSocket() {
    var ws = socket;
    socket = null;
    if (!ws) return;
    try { ws.close(); } catch (e) {}
  }

  function interpretHttp(status, bodyText) {
    var body = {};
    if (bodyText) {
      try {
        body = JSON.parse(bodyText);
      } catch (e) {
        throw new Error('priority HTTP ' + status);
      }
    }
    if (status === 422) {
      var code = body && body.error ? String(body.error) : 'invalid';
      throw new Error('priority 422 ' + code);
    }
    if (status < 200 || status >= 300) throw new Error('priority HTTP ' + status);
    return body;
  }

  function browserFetch(url, secret) {
    var opts = {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + secret,
        'X-Relay-Secret': secret,
        Accept: 'application/json'
      },
      cache: 'no-store',
      credentials: 'omit'
    };
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      opts.signal = AbortSignal.timeout(12000);
    }
    return fetch(url, opts).then(function (res) {
      return res.text().then(function (text) {
        return interpretHttp(res.status, text);
      });
    });
  }

  // Packaged bubble pages are cross-origin to the relay, and msg-relay does not
  // send CORS headers. The shell performs the same GET so the secret header works.
  function fetchJson(url, secret) {
    var tauri = window.__TAURI__;
    if (tauri && tauri.core && tauri.core.invoke) {
      return tauri.core.invoke('priority_http_get', { url: url, secret: secret }).then(function (res) {
        return interpretHttp(res && res.status, (res && res.body) || '');
      });
    }
    return browserFetch(url, secret);
  }

  function showSystemNotice(note) {
    if (!note || !note.title) return;
    var payload = { title: note.title, body: note.body || '' };
    // Ask on first use, then show through the shell. The shell command asks again
    // if permission is still missing. Only the title and body are sent.
    requestNotificationPermission().then(function () {
      var pending = tauriInvoke('show_price_alert', payload);
      if (pending && pending.catch) pending.catch(function () {});
    }, function () {
      var pending = tauriInvoke('show_price_alert', payload);
      if (pending && pending.catch) pending.catch(function () {});
    });
  }

  function publishNotices(origin, items, knownIds) {
    var notes = noticesForPriorityItems(origin, items, {
      notify: notificationsEnabled(),
      knownIds: knownIds || {},
      seenFor: function (item) {
        return seenSet(loadSeen(), item && item.source);
      },
      sourceNameFor: function (item) {
        return sourceName(item && item.source);
      }
    });
    notes = consolidatePriorityNotices(notes, { lastBySource: lastNotifyAtBySource });
    notes.forEach(showSystemNotice);
  }

  function rememberFrame(frame, token) {
    if (token !== session || !frame) return;
    if (syncing) {
      wsBuffer = ingestPriorityFrame(wsBuffer, frame);
      return;
    }
    var known = itemIdSet(state.items);
    var arrived = ingestPriorityFrame([], frame);
    state.items = ingestPriorityFrame(state.items, frame);
    if (frame.source) ensureSource(frame.source);
    publishNotices('live', arrived, known);
    if (panelMode === 'list' && (!listSource || itemBelongsToFeedSource(frame, listSource)) && isTradeCard(frame) && frame.id) {
      if (!isCdpFeedFragment(frame)) {
        if (!seenSet(loadSeen(), frame.source)[frame.id]) highlighted[frame.id] = true;
        saveSeen(markSeen(loadSeen(), frame.source, [frame.id]));
      }
    }
    scheduleCoalescedRender();
  }

  function syncOnce(token) {
    var cfg = readConfig();
    if (!cfg.base || !cfg.secret) return Promise.reject(new Error('priority unconfigured'));
    syncing = true;
    wsBuffer = [];
    var nextSources = null;
    var nextItems = state.items.slice();
    return fetchJson(sourcesUrl(cfg.base), cfg.secret).then(function (body) {
      if (token !== session) return;
      var sources = parseSources(body);
      nextSources = sources.length ? sources : DEFAULT_SOURCES.slice();
      return Promise.all(nextSources.map(function (source) {
        return fetchJson(queueUrl(cfg.base, source.id, queueLimitForRange(currentRange())), cfg.secret).then(function (payload) {
          if (token !== session) return;
          var items = parseQueueItems(payload).filter(function (item) {
            return item.source === source.id;
          });
          nextItems = replaceSourceItems(nextItems, source.id, items);
        });
      }));
    }).then(function () {
      if (token !== session || !nextSources) return;
      var previousIds = itemIdSet(state.items);
      var snapshotItems = nextItems.slice();
      var buffered = wsBuffer.slice();
      if (buffered.length) nextItems = mergeItems(nextItems, buffered);
      wsBuffer = [];
      syncing = false;
      state.lastError = '';
      backoff = 1000;
      var knownSources = Object.create(null);
      nextSources.forEach(function (source) { knownSources[source.id] = true; });
      knownSources[OI_REPORT_SOURCE_ID] = true;
      Object.keys(localPriorityAlwaysOn()).forEach(function (id) { knownSources[id] = true; });
      state.sources = arrangePrioritySources(nextSources);
      var localNow = state.items.filter(function (item) {
        return item && isLocalPrioritySourceId(item.source);
      });
      nextItems = mergeRelayQueueWithLocalItems(nextItems, localNow, !!state.autoscriptConfigured);
      state.items = nextItems.filter(function (item) {
        return itemSurvivesRelayKnownSources(item, knownSources);
      });
      var snapshotIds = itemIdSet(snapshotItems);
      // HTTP history is not a live arrival.
      publishNotices('snapshot', snapshotItems, previousIds);
      publishNotices('live', buffered.filter(function (item) {
        return item && item.id && !snapshotIds[item.id];
      }), previousIds);
      render();
    }, function (err) {
      if (token !== session) return;
      syncing = false;
      if (wsBuffer.length) {
        var previousIds = itemIdSet(state.items);
        var buffered = wsBuffer.slice();
        state.items = mergeItems(state.items, buffered);
        wsBuffer = [];
        buffered.forEach(function (item) {
          if (item && item.source) ensureSource(item.source);
        });
        publishNotices('live', buffered, previousIds);
        render();
      }
      throw err;
    });
  }

  function openSocket(token) {
    return new Promise(function (resolve, reject) {
      var cfg = readConfig();
      var url = toWebSocketUrl(cfg.base, cfg.secret);
      if (!url) {
        reject(new Error('priority ws skipped'));
        return;
      }
      var ws;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        reject(e);
        return;
      }
      socket = ws;
      var opened = false;
      ws.onopen = function () { opened = true; };
      ws.onmessage = function (ev) {
        if (token !== session) return;
        var data;
        try { data = JSON.parse(ev.data); } catch (e) { return; }
        if (!data || data.type !== 'priority_card') return;
        rememberFrame(data, token);
      };
      ws.onerror = function () {};
      ws.onclose = function () {
        if (socket === ws) socket = null;
        if (token !== session) {
          resolve();
          return;
        }
        if (!opened) reject(new Error('priority ws closed'));
        else resolve();
      };
    });
  }

  function scheduleRetry(token) {
    if (token !== session) return;
    var wait = backoff;
    backoff = Math.min(backoff * 2, 60000);
    retryTimer = setTimeout(function () { loop(token); }, wait);
  }

  function loop(token) {
    if (token !== session) return;
    syncOnce(token).then(function () {
      if (token !== session) return;
      return openSocket(token);
    }).then(function () {
      if (token !== session) return;
      scheduleRetry(token);
    }, function (err) {
      if (token !== session) return;
      state.lastError = err && err.message ? err.message : 'priority error';
      quietLog(err);
      renderFooter();
      scheduleRetry(token);
    });
  }

  var oiTimer = null;
  var oiReady = false;

  // Packaged bubble pages cannot fetch 127.0.0.1:/oi (no CORS on JSON APIs).
  // The shell GET is limited to local :8765 /api/report-queue.
  function fetchOiReportQueue(url) {
    var tauri = window.__TAURI__;
    if (tauri && tauri.core && tauri.core.invoke) {
      return tauri.core.invoke('oi_report_queue_get', { url: url }).then(function (res) {
        var status = res && res.status;
        if (!status || status < 200 || status >= 300) {
          throw new Error('oi report-queue HTTP ' + (status || 0));
        }
        try {
          return JSON.parse((res && res.body) || '{}');
        } catch (e) {
          throw new Error('oi report-queue invalid json');
        }
      });
    }
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('oi report-queue fetch unavailable'));
    }
    return fetch(url, { headers: { Accept: 'application/json' } }).then(function (res) {
      if (!res.ok) throw new Error('oi report-queue HTTP ' + res.status);
      return res.json();
    });
  }

  function oiBaseCandidates() {
    var list = [];
    if (selectedOiBase) list.push(selectedOiBase);
    OI_WEB_BASE_CANDIDATES.forEach(function (base) {
      if (list.indexOf(base) === -1) list.push(base);
    });
    return list;
  }

  function syncOiReports() {
    var bases = oiBaseCandidates();
    function tryAt(i) {
      if (i >= bases.length) {
        selectedOiBase = '';
        state.oiConfigured = false;
        state.sources = arrangePrioritySources(state.sources);
        render();
        return Promise.resolve();
      }
      var url = oiReportQueueUrl(bases[i]);
      if (!url) return tryAt(i + 1);
      return fetchOiReportQueue(url).then(function (body) {
        selectedOiBase = bases[i];
        return body;
      }, function () {
        if (selectedOiBase === bases[i]) selectedOiBase = '';
        return tryAt(i + 1);
      });
    }
    return tryAt(0).then(function (body) {
      if (!body) return;
      var items = parseOiReportQueue(body);
      var previous = itemIdSet(state.items.filter(function (item) {
        return item && item.source === OI_REPORT_SOURCE_ID;
      }));
      state.oiConfigured = true;
      state.sources = arrangePrioritySources(state.sources);
      state.items = replaceSourceItems(state.items, OI_REPORT_SOURCE_ID, items);
      if (oiReady) {
        publishNotices('live', items.filter(function (item) {
          return item && item.id && !previous[item.id];
        }), previous);
      } else {
        publishNotices('snapshot', items, previous);
        oiReady = true;
      }
      render();
    }).catch(function (err) {
      state.oiConfigured = false;
      quietLog(err);
      state.sources = arrangePrioritySources(state.sources);
      render();
    });
  }

  function startOiPoll() {
    if (oiTimer) clearInterval(oiTimer);
    syncOiReports();
    oiTimer = setInterval(syncOiReports, OI_REPORT_POLL_MS);
  }

  var feedTimer = null;
  var feedSocket = null;
  var feedSession = 0;
  var selectedAutoscriptBase = '';
  var selectedOiBase = '';
  var feedReady = false;
  var lastNotifyAtBySource = Object.create(null);

  function fetchAutoscriptFeed(url, secret) {
    var tauri = window.__TAURI__;
    if (tauri && tauri.core && tauri.core.invoke) {
      return tauri.core.invoke('autoscript_live_feed_get', { url: url, secret: secret || '' }).then(function (res) {
        var status = res && res.status;
        if (!status || status < 200 || status >= 300) {
          throw new Error('autoscript feed HTTP ' + (status || 0));
        }
        try {
          return JSON.parse((res && res.body) || '{}');
        } catch (e) {
          throw new Error('autoscript feed invalid json');
        }
      }).catch(function (err) {
        if (typeof fetch !== 'function') throw err;
        var headers = { Accept: 'application/json' };
        if (secret) {
          headers.Authorization = 'Bearer ' + secret;
          headers['X-Relay-Secret'] = secret;
        }
        return fetch(url, { headers: headers, cache: 'no-store', credentials: 'omit' }).then(function (res) {
          if (!res.ok) throw new Error('autoscript feed HTTP ' + res.status);
          return res.json();
        });
      });
    }
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('autoscript feed fetch unavailable'));
    }
    var headers = { Accept: 'application/json' };
    if (secret) {
      headers.Authorization = 'Bearer ' + secret;
      headers['X-Relay-Secret'] = secret;
    }
    return fetch(url, { headers: headers, cache: 'no-store', credentials: 'omit' }).then(function (res) {
      if (!res.ok) throw new Error('autoscript feed HTTP ' + res.status);
      return res.json();
    });
  }

  function applyAutoscriptItems(nextItems, origin, mergeOptions) {
    var previous = itemIdSet(state.items.filter(function (item) {
      return item && isExtendedAutoscriptFeedSourceId(item.source);
    }));
    var incoming = nextItems || [];
    var opts = mergeOptions || {};
    var partial = !!(opts.replaceSourceIds && opts.replaceSourceIds.length);
    var hadExtended = state.items.some(function (item) {
      return item && isExtendedAutoscriptFeedSourceId(item.source);
    });
    if (!incoming.length && !opts.confirmedEmpty && !partial && hadExtended) {
      render();
      return false;
    }
    var merged = mergeAutoscriptFeedSnapshot(state.items, incoming, opts);
    incoming.forEach(function (item) {
      if (item && item.source) ensureSource(item.source, item);
    });
    if (opts.confirmedEmpty || incoming.length || partial) {
      state.autoscriptConfigured = true;
    }
    state.sources = arrangePrioritySources(state.sources);
    state.items = merged;
    var arrived = incoming.filter(function (item) { return item && item.id && !previous[item.id]; });
    if (feedReady) publishNotices(origin || 'live', arrived, previous);
    else {
      publishNotices('snapshot', incoming, previous);
      feedReady = true;
    }
    render();
    return true;
  }

  function autoscriptBaseCandidates() {
    var list = buildAutoscriptFeedBaseCandidates(autoscriptFeedBaseFromMemory());
    if (selectedAutoscriptBase && list.indexOf(selectedAutoscriptBase) === -1) {
      list.unshift(selectedAutoscriptBase);
    }
    return list;
  }

  function pullAutoscriptFeed(base, secret) {
    var sourcesUrl = autoscriptFeedSourcesUrl(base);
    if (!sourcesUrl) return Promise.reject(new Error('autoscript feed url empty'));
    return fetchAutoscriptFeed(sourcesUrl, secret).then(function (body) {
      var listed = parseSources(body);
      if (!listed.length) {
        listed = AUTOSCRIPT_FEED_SOURCES.concat(KOLVIP_AUTOTRADE_SOURCES).concat(KOLVIP_STRATEGY_SOURCES);
      }
      var catalog = mergeFeedCatalogSources(listed);
      feedRegistry = catalog;
      catalog.forEach(function (source) {
        if (!source || !source.id) return;
        var name = source.name || source.id;
        var found = false;
        for (var si = 0; si < state.sources.length; si++) {
          if (state.sources[si].id === source.id) {
            found = true;
            state.sources[si] = mergeCatalogSourceFields(state.sources[si], source);
            if (name && state.sources[si].name !== name) state.sources[si].name = name;
            break;
          }
        }
        if (!found) state.sources = state.sources.concat([mergeCatalogSourceFields(null, source)]);
      });
      var pullLimit = queueLimitForRange(currentRange());
      function noteApplied(applied, allGroupsOk) {
        if (!applied) return;
        if (!allGroupsOk) {
          // 部分来源失败：被替换的来源可能只剩较小 limit 的记录，不能再假定覆盖更大范围
          if (pullLimit < autoscriptLoadedLimit) autoscriptLoadedLimit = pullLimit;
          return;
        }
        // 轮询按「当前范围」的 limit 拉取并替换各来源，切回小范围后旧记录会被丢掉，
        // 所以记录的是最近一次完整快照的 limit，而不是历史最大值。
        autoscriptLoadedLimit = pullLimit;
      }
      return Promise.all(catalog.map(function (source) {
        return fetchAutoscriptFeed(autoscriptFeedQueueUrl(base, source.id, pullLimit), secret).then(function (payload) {
          return {
            sourceId: source.id,
            ok: true,
            items: parseQueueItems(payload).filter(function (item) {
              return itemBelongsToFeedSource(item, source.id);
            })
          };
        }, function () {
          return { sourceId: source.id, ok: false, items: [] };
        });
      })).then(function (groups) {
        var next = [];
        groups.forEach(function (g) {
          if (!g || !g.ok) return;
          next = next.concat(g.items || []);
        });
        var allGroupsOk = groups.length > 0 && groups.every(function (g) { return g && g.ok; });
        if (allGroupsOk) {
          // 实测 bulk（不带 source）返回的条目与逐来源结果完全相同（bulk 独有 0 条）。
          // bulk 有 3–9MB，桌面端 Tauri 代理对 >1MB 的响应直接报错后再用 fetch 重下一次，
          // 所以逐来源都成功时不再请求 bulk；有来源失败时仍用 bulk 兜底补齐。
          selectedAutoscriptBase = base;
          noteApplied(applyAutoscriptItems(
            next,
            'snapshot',
            buildAutoscriptFeedPollMergeOptions(groups, next, catalog.length)
          ), true);
          return;
        }
        return fetchAutoscriptFeed(autoscriptFeedQueueUrl(base, '', pullLimit), secret).then(function (payload) {
          var bulk = parseQueueItems(payload).filter(function (item) {
            return item && isExtendedAutoscriptFeedSourceId(item.source);
          });
          next = mergeItems(next, bulk);
          selectedAutoscriptBase = base;
          noteApplied(applyAutoscriptItems(
            next,
            'snapshot',
            buildAutoscriptFeedPollMergeOptions(groups, next, catalog.length)
          ), false);
        }, function () {
          selectedAutoscriptBase = base;
          if (!next.length) {
            render();
            return;
          }
          noteApplied(applyAutoscriptItems(
            next,
            'snapshot',
            buildAutoscriptFeedPollMergeOptions(groups, next, catalog.length)
          ), false);
        });
      });
    });
  }

  /** 最近一次完整（所有来源都成功）应用的 auto-script 快照所用的每来源 limit */
  var autoscriptLoadedLimit = 0;
  var autoscriptSyncInFlight = null;

  function runAutoscriptFeedSync() {
    var cfg = readConfig();
    var secret = cfg && cfg.secret ? cfg.secret : '';
    var bases = autoscriptBaseCandidates();
    function tryAt(i) {
      if (i >= bases.length) {
        selectedAutoscriptBase = '';
        state.autoscriptConfigured = false;
        state.sources = arrangePrioritySources(state.sources);
        render();
        return Promise.resolve();
      }
      return pullAutoscriptFeed(bases[i], secret).catch(function (err) {
        quietLog(err);
        if (selectedAutoscriptBase === bases[i]) selectedAutoscriptBase = '';
        return tryAt(i + 1);
      });
    }
    return tryAt(0);
  }

  /** 同一时间只跑一轮同步；进行中再触发时只记一次，结束后补跑，避免多轮叠加卡住页面 */
  function syncAutoscriptFeed() {
    if (autoscriptSyncInFlight) {
      autoscriptSyncInFlight.rerun = true;
      return autoscriptSyncInFlight.promise;
    }
    var slot = { rerun: false, promise: null };
    autoscriptSyncInFlight = slot;
    slot.promise = runAutoscriptFeedSync().catch(function (err) {
      quietLog(err);
    }).then(function () {
      if (autoscriptSyncInFlight === slot) autoscriptSyncInFlight = null;
      if (slot.rerun) return syncAutoscriptFeed();
    });
    return slot.promise;
  }

  /** 范围切换：已加载的数据覆盖新范围所需的 limit 时只做本地筛选，不再整轮重新拉取 */
  function syncAutoscriptFeedForRangeChange() {
    if (autoscriptLoadedLimit >= queueLimitForRange(currentRange())) return Promise.resolve();
    return syncAutoscriptFeed();
  }

  function stopAutoscriptSocket() {
    var ws = feedSocket;
    feedSocket = null;
    if (!ws) return;
    try { ws.close(); } catch (e) {}
  }

  function openAutoscriptSocket(token) {
    var cfg = readConfig();
    var url = autoscriptFeedWebSocketUrl(selectedAutoscriptBase || DEFAULT_AUTOSCRIPT_FEED_BASE_URL, cfg && cfg.secret ? cfg.secret : '');
    if (!url || typeof WebSocket === 'undefined') return;
    var ws;
    try { ws = new WebSocket(url); } catch (e) { return; }
    feedSocket = ws;
    ws.onmessage = function (ev) {
      if (token !== feedSession) return;
      var data;
      try { data = JSON.parse(ev.data); } catch (e) { return; }
      if (!data || data.type !== 'priority_card') return;
      if (!isExtendedAutoscriptFeedSourceId(data.source)) return;
      var known = itemIdSet(state.items);
      var arrived = ingestPriorityFrame([], data);
      state.items = ingestPriorityFrame(state.items, data);
      if (data.source) ensureSource(data.source);
      state.autoscriptConfigured = true;
      publishNotices('live', arrived, known);
      scheduleCoalescedRender();
    };
    ws.onclose = function () {
      if (feedSocket === ws) feedSocket = null;
      if (token !== feedSession) return;
      setTimeout(function () {
        if (token !== feedSession) return;
        if (!selectedAutoscriptBase && !autoscriptFeedBaseFromMemory()) return;
        openAutoscriptSocket(token);
      }, AUTOSCRIPT_FEED_WS_RECONNECT_MS);
    };
  }

  function startAutoscriptFeed() {
    feedSession += 1;
    var token = feedSession;
    stopAutoscriptSocket();
    if (feedTimer) clearInterval(feedTimer);
    syncAutoscriptFeed().then(function () {
      if (token !== feedSession) return;
      openAutoscriptSocket(token);
    });
    feedTimer = setInterval(function () {
      syncAutoscriptFeed();
    }, AUTOSCRIPT_FEED_POLL_MS);
  }

  function restart() {
    session += 1;
    var token = session;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    stopSocket();
    syncing = false;
    wsBuffer = [];
    backoff = 1000;
    state.holdSnapshot = false;
    var cfg = readConfig();
    state.networkConfigured = !!cfg.connect;
    state.lastError = '';
    state.sources = arrangePrioritySources(state.networkConfigured ? state.sources : DEFAULT_SOURCES);
    if (!state.networkConfigured) {
      state.items = state.items.filter(function (item) {
        return item && isLocalPrioritySourceId(item.source);
      });
      render();
      return;
    }
    loop(token);
  }

  function applySnapshot(snap) {
    state.holdSnapshot = true;
    state.lastError = '';
    var sources = parseSources({ sources: snap && snap.sources });
    var snapItems = parseQueueItems({ items: snap && snap.items });
    var localKeep = state.items.filter(function (item) { return item && isLocalPrioritySourceId(item.source); });
    state.sources = arrangePrioritySources(sources.length ? sources : DEFAULT_SOURCES);
    state.items = mergeItems(localKeep, snapItems.filter(function (item) {
      return item && !isLocalPrioritySourceId(item.source);
    }));
    render();
  }

  function onSave(event) {
    event.preventDefault();
    var baseInput = document.getElementById('priorityBaseUrl');
    var autoscriptInput = document.getElementById('priorityAutoscriptFeedBase');
    var secretInput = document.getElementById('prioritySecret');
    var hint = document.getElementById('prioritySettingsHint');
    var baseRaw = baseInput ? baseInput.value.trim() : '';
    var autoscriptRaw = autoscriptInput ? autoscriptInput.value.trim() : '';
    var autoscriptBase = autoscriptRaw ? normalizeBaseUrl(autoscriptRaw) : '';
    if (autoscriptRaw && !autoscriptBase) {
      if (hint) {
        hint.classList.add('is-error');
        hint.textContent = 'auto-script 地址需为 http(s) 根地址';
      }
      return;
    }
    var secret = secretInput ? secretInput.value.trim() : '';
    if (hint) hint.classList.remove('is-error');
    if (baseRaw && !normalizeBaseUrl(baseRaw)) {
      if (hint) {
        hint.classList.add('is-error');
        hint.textContent = '请填写 http(s) 地址';
      }
      return;
    }
    var notifyInput = document.getElementById('priorityNotify');
    var notify = notifyInput ? !!notifyInput.checked : notificationsEnabled();
    function afterPersist(ok) {
      if (hint) {
        if (!ok) hint.textContent = '钥匙串暂不可用，已写入本机缓存';
        else if (!secret) hint.textContent = keepCustom ? '已保留地址并清除密钥' : '已清除本机密钥';
        else hint.textContent = '已保存，正在连接';
      }
      restart();
    }
    if (!secret) {
      var keepCustom = baseRaw && normalizeBaseUrl(baseRaw) !== DEFAULT_BASE_URL;
      var clearedBase = keepCustom ? normalizeBaseUrl(baseRaw) : '';
      if (baseInput) baseInput.value = keepCustom ? clearedBase : DEFAULT_BASE_URL;
      persistBundle({
        baseUrl: clearedBase,
        secret: '',
        autoscriptFeedBaseUrl: autoscriptBase,
        notify: notify,
        storePresent: !!(memory && memory.storePresent)
      }).then(function () {
        afterPersist(true);
      }, function () {
        afterPersist(false);
      });
      return;
    }
    var base = baseRaw ? normalizeBaseUrl(baseRaw) : DEFAULT_BASE_URL;
    if (baseInput) baseInput.value = base;
    persistBundle({
      baseUrl: base,
      secret: secret,
      autoscriptFeedBaseUrl: autoscriptBase,
      notify: notify,
      storePresent: !!(memory && memory.storePresent)
    }).then(function () {
      afterPersist(true);
    }, function () {
      afterPersist(false);
    });
  }

  function closest(node, selector) {
    if (!node || !node.closest) return null;
    return node.closest(selector);
  }

  api.applySnapshot = applySnapshot;
  api.openList = openList;
  api.closePanel = closePanel;
  api.footerModel = function () {
    return footerRows(state.sources, visibleItems(), loadSeen(), displayConfigured(), localPriorityAlwaysOn());
  };

  var gear = document.getElementById('prioritySettingsBtn');
  if (gear) {
    gear.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      openSettings();
    });
    gear.addEventListener('dblclick', function (event) {
      event.preventDefault();
      event.stopPropagation();
    });
  }
  footer.addEventListener('dblclick', function (event) {
    if (closest(event.target, '#prioritySettingsBtn')) return;
    var row = closest(event.target, '[data-source]');
    var sourceId = row ? row.getAttribute('data-source') : '';
    if (!sourceId && state.sources.length === 1) sourceId = state.sources[0].id;
    openList(sourceId || null);
  });
  var closeBtn = document.getElementById('priorityPanelClose');
  if (closeBtn) closeBtn.addEventListener('click', function (event) {
    event.preventDefault();
    event.stopPropagation();
    closePanel();
  });
  var form = document.getElementById('prioritySettingsForm');
  if (form) form.addEventListener('submit', onSave);
  var notifyBox = document.getElementById('priorityNotify');
  if (notifyBox) {
    notifyBox.addEventListener('change', function () {
      if (!memory) {
        notifyBox.checked = notificationsEnabled();
        return;
      }
      var nextNotify = {
        baseUrl: memory.baseUrl || '',
        secret: memory.secret || '',
        autoscriptFeedBaseUrl: memory.autoscriptFeedBaseUrl || '',
        notify: !!notifyBox.checked,
        storePresent: !!memory.storePresent
      };
      // An empty keychain must stay empty so a secret saved on the other origin can still migrate.
      if (!nextNotify.storePresent && !nextNotify.secret && !nextNotify.baseUrl) {
        memory = nextNotify;
        writeLocalCache(memory);
        return;
      }
      persistBundle(nextNotify).catch(function () {});
    });
  }
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && panelMode) closePanel();
  });
  window.addEventListener('storage', function (event) {
    if (!event.key) return;
    if (
      event.key === STORAGE_KEYS.baseUrl
      || event.key === STORAGE_KEYS.secret
      || event.key === STORAGE_KEYS.autoscriptFeedBase
      || event.key === STORAGE_KEYS.notify
    ) {
      hydrateConfig();
      if (event.key === STORAGE_KEYS.autoscriptFeedBase) startAutoscriptFeed();
    } else if (event.key === STORAGE_KEYS.seen || event.key === STORAGE_KEYS.range) render();
  });

  render();
  hydrateConfig();
  startOiPoll();
  startAutoscriptFeed();
}
// Auto-boot disabled in auto-script Telegram Mini App (see telegram-priority-miniapp/).
