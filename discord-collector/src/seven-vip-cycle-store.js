/**
 * Seven VIP 周期表：内存 + 可选 JSON 持久化；symbol 键统一为 *USDT。
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeHumanSymbol } from "./card-fields.js";

/** @typedef {import("./seven-vip-engine.js").SevenVipCycle} SevenVipCycle */

/** @param {unknown} symbol */
export function sevenVipCycleSymbolKey(symbol) {
  return normalizeHumanSymbol(symbol).toUpperCase();
}

/** @param {Map<string, SevenVipCycle>} initial */
export function createSevenVipCycleStore(initial = /** @type {Map<string, SevenVipCycle>} */ (new Map())) {
  /** @type {Map<string, SevenVipCycle>} */
  const byKey = initial;

  /** @param {string} channelId @param {string} symbol */
  function key(channelId, symbol) {
    return `${String(channelId).trim()}|${sevenVipCycleSymbolKey(symbol)}`;
  }

  /** @param {SevenVipCycle} cycle */
  function normalizeCycle(cycle) {
    return { ...cycle, symbol: sevenVipCycleSymbolKey(cycle.symbol) };
  }

  return {
    /** @param {SevenVipCycle} cycle @param {string} channelId */
    put(cycle, channelId) {
      const next = normalizeCycle(cycle);
      byKey.set(key(channelId, next.symbol), next);
    },
    /** @param {string} channelId @param {string} symbol */
    get(channelId, symbol) {
      return byKey.get(key(channelId, symbol)) ?? null;
    },
    /** @param {string} channelId */
    listOpen(channelId) {
      const out = [];
      const prefix = `${String(channelId).trim()}|`;
      for (const [k, v] of byKey) {
        if (k.startsWith(prefix) && v.leg !== "closed") out.push(v);
      }
      return out;
    },
    /** @param {string} channelId @param {string} symbol */
    clear(channelId, symbol) {
      byKey.delete(key(channelId, symbol));
    },
    _map: byKey,
  };
}

/**
 * @param {string} filePath
 * @param {Map<string, SevenVipCycle>} [seed]
 */
export function createPersistedSevenVipCycleStore(filePath, seed = new Map()) {
  const dir = path.dirname(filePath);
  /** @type {Map<string, SevenVipCycle>} */
  let map = new Map(seed);
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(raw)) {
        map = new Map();
        for (const row of raw) {
          if (Array.isArray(row) && row.length === 2) map.set(String(row[0]), row[1]);
        }
      }
    } catch {
      /* 损坏则空表 */
    }
  }

  const base = createSevenVipCycleStore(map);

  function flush() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const payload = JSON.stringify([...base._map.entries()], null, 0);
      fs.writeFileSync(filePath, payload, "utf8");
    } catch {
      /* 持久化失败不阻塞交易意图 */
    }
  }

  return {
    put(cycle, channelId) {
      base.put(cycle, channelId);
      flush();
    },
    get: base.get.bind(base),
    listOpen: base.listOpen.bind(base),
    clear(channelId, symbol) {
      base.clear(channelId, symbol);
      flush();
    },
    _map: base._map,
  };
}