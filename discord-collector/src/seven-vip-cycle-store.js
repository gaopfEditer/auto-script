/**
 * 内存周期表：按 channel+symbol 跟踪 Seven VIP 开仓周期（单测可注入 Map）。
 */

/** @typedef {import("./seven-vip-engine.js").SevenVipCycle} SevenVipCycle */

export function createSevenVipCycleStore(initial = /** @type {Map<string, SevenVipCycle>} */ (new Map())) {
  /** @type {Map<string, SevenVipCycle>} */
  const byKey = initial;

  /** @param {string} channelId @param {string} symbol */
  function key(channelId, symbol) {
    return `${String(channelId).trim()}|${String(symbol).trim().toUpperCase()}`;
  }

  return {
    /** @param {SevenVipCycle} cycle @param {string} channelId */
    put(cycle, channelId) {
      byKey.set(key(channelId, cycle.symbol), cycle);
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