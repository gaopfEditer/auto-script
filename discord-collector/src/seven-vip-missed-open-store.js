import fs from "node:fs";
import path from "node:path";
import { sevenVipCycleSymbolKey } from "./seven-vip-cycle-store.js";

/** @typedef {import("./seven-vip-missed-open.js").SevenVipMissedOpen} SevenVipMissedOpen */

export function createSevenVipMissedOpenStore(initial = /** @type {SevenVipMissedOpen[]} */ ([])) {
  /** @type {SevenVipMissedOpen[]} */
  let list = [...initial];

  return {
    list() {
      return [...list];
    },
    /** @param {SevenVipMissedOpen} row */
    upsert(row) {
      const sym = sevenVipCycleSymbolKey(row.symbol);
      list = list.filter(
        (x) => !(x.channelId === row.channelId && sevenVipCycleSymbolKey(x.symbol) === sym)
      );
      list.push({ ...row, symbol: sym });
    },
    /** @param {string} channelId @param {string} symbol */
    get(channelId, symbol) {
      const sym = sevenVipCycleSymbolKey(symbol);
      return (
        list.find(
          (x) => x.channelId === channelId && sevenVipCycleSymbolKey(x.symbol) === sym
        ) ?? null
      );
    },
    /** @param {string} channelId @param {string} symbol */
    remove(channelId, symbol) {
      const sym = sevenVipCycleSymbolKey(symbol);
      list = list.filter((x) => !(x.channelId === channelId && sevenVipCycleSymbolKey(x.symbol) === sym));
    },
    _raw: () => list,
  };
}

/** @param {string} filePath */
export function createPersistedSevenVipMissedOpenStore(filePath) {
  const dir = path.dirname(filePath);
  /** @type {SevenVipMissedOpen[]} */
  let list = [];
  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(raw)) list = raw;
    } catch {
      list = [];
    }
  }
  const base = createSevenVipMissedOpenStore(list);
  function flush() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(base._raw(), null, 0), "utf8");
    } catch {
      /* ignore */
    }
  }
  return {
    list: base.list.bind(base),
    upsert(row) {
      base.upsert(row);
      flush();
    },
    get: base.get.bind(base),
    remove(channelId, symbol) {
      base.remove(channelId, symbol);
      flush();
    },
  };
}