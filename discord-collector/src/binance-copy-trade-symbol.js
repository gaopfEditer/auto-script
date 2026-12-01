/**
 * 币安带单卡片 → 交易对 / 币种（与 taskos mapOperateCopyTradeCard 字段顺序一致）。
 */

/**
 * @param {unknown} v
 */
function firstSymbolish(v) {
  if (v == null) return "";
  const s = String(v).trim();
  return s && s !== "–" && s !== "—" ? s : "";
}

/** @param {...unknown} candidates */
function pickFirstSymbol(...candidates) {
  for (const v of candidates) {
    const s = firstSymbolish(v);
    if (s) return s;
  }
  return "";
}

/**
 * 从卡片正文提取【开仓】ETH / 【平仓】HYPE 等 headline 币种（不臆造）。
 * @param {Record<string, unknown>} card
 * @param {Record<string, unknown>} sig
 */
function symbolFromCopyCardText(card, sig) {
  const parts = [
    sig.summary,
    card.text,
    card.display_blurb,
    card.raw_text,
  ]
    .map((x) => String(x ?? "").trim())
    .filter(Boolean);
  const text = parts.join("\n");
  if (!text) return "";

  const headline = text.match(/【[^】]{0,24}】\s*([A-Z][A-Z0-9]{1,15})(?=[\s·\d]|$)/);
  if (headline) return headline[1];

  const pair = text.match(/\b([A-Z][A-Z0-9]{1,15})\s*\/\s*USDT\b/);
  if (pair) return pair[1];

  const usdt = text.match(/\b([A-Z][A-Z0-9]{1,15})USDT\b/);
  if (usdt) return usdt[1];

  return "";
}

/**
 * @param {unknown} card operate / 本地 signal_cards 行
 * @returns {{ symbol: string, coin: string }}
 */
export function resolveCopyTradeSymbol(card) {
  if (!card || typeof card !== "object") return { symbol: "", coin: "" };
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const path =
    sig.copy_path && typeof sig.copy_path === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_path)
      : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};
  const rt =
    sig.round_trip && typeof sig.round_trip === "object"
      ? /** @type {Record<string, unknown>} */ (sig.round_trip)
      : {};
  const coins = Array.isArray(sig.coins)
    ? sig.coins.map((x) => String(x).trim()).filter(Boolean)
    : [];

  let sym = pickFirstSymbol(
    st.symbol,
    legs.symbol,
    rt.symbol,
    path.symbol,
    sig.symbol_pair,
    sig.symbol,
    sig.pair,
    coins[0],
    c.symbol,
    c.coin,
  );
  if (!sym) sym = symbolFromCopyCardText(c, sig);

  sym = sym.trim();
  const coin =
    sym.replace(/USDT.*$/i, "").replace(/USD$/i, "").replace(/永续.*$/u, "").trim() || sym;
  return { symbol: sym, coin };
}

/**
 * @param {unknown} row history / open 行
 */
export function shortCoinLabel(row) {
  const raw = String(
    row && typeof row === "object"
      ? /** @type {Record<string, unknown>} */ (row).coin ??
          /** @type {Record<string, unknown>} */ (row).symbol ??
          ""
      : "",
  ).trim();
  if (!raw) return "–";
  const short = raw.replace(/USDT.*$/i, "").replace(/USD$/i, "").replace(/永续.*$/u, "").trim();
  return short || raw;
}

/**
 * 行上仅有 symbol 时补 coin（不覆盖已有 coin）。
 * @param {unknown} row
 */
export function ensureRowCoinFields(row) {
  if (!row || typeof row !== "object") return row;
  const r = /** @type {Record<string, unknown>} */ (row);
  const coin = shortCoinLabel(r);
  if (coin === "–") return r;
  const sym = String(r.symbol ?? "").trim() || coin;
  if (String(r.coin ?? "").trim()) return r;
  return { ...r, coin, symbol: sym };
}

/**
 * @param {unknown[]} list
 */
function ensureListCoinFields(list) {
  if (!Array.isArray(list)) return list;
  return list.map((row) => ensureRowCoinFields(row));
}

/**
 * 为 blogger 明细 JSON 补 coin/symbol 字段（同步后读盘兜底）。
 * @param {Record<string, unknown>} detail
 */
export function hydrateCopyBloggerTradeCoins(detail) {
  if (!detail || typeof detail !== "object") return detail;
  /** @type {Record<string, unknown>} */
  const out = { ...detail };
  out.open = ensureListCoinFields(/** @type {unknown[]} */ (out.open));
  out.history = ensureListCoinFields(/** @type {unknown[]} */ (out.history));
  if (out.stat && typeof out.stat === "object") {
    /* stat 无逐笔 */
  }
  const snaps = out.pnl_snapshots;
  if (snaps && typeof snaps === "object") {
    const s = /** @type {Record<string, unknown>} */ ({ .../** @type {Record<string, unknown>} */ (snaps) });
    if (s.latest && typeof s.latest === "object") {
      const latest = /** @type {Record<string, unknown>} */ ({ ...s.latest });
      latest.rows = ensureListCoinFields(/** @type {unknown[]} */ (latest.rows));
      s.latest = latest;
    }
    if (Array.isArray(s.history)) {
      s.history = s.history.map((ent) => {
        if (!ent || typeof ent !== "object") return ent;
        const e = /** @type {Record<string, unknown>} */ ({ ...ent });
        e.rows = ensureListCoinFields(/** @type {unknown[]} */ (e.rows));
        return e;
      });
    }
    out.pnl_snapshots = s;
  }
  return out;
}