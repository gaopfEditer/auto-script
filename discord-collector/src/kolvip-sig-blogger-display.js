/**
 * 博主明细展示层：合并同币 1h 加仓、补齐盈亏/快照、KPI 派生（只读，不写库）。
 */
export {
  MERGE_OPEN_WINDOW_MS,
  MERGE_TAG_ADD,
  MERGE_TAG_MIXED,
  alignPnlSnapshotLatestToOpenRows,
  applySnapshotPnlToOpenRows,
  bloggerCumulativeReturnPct,
  computeCumulativeReturnPct,
  computeLocalPayoffRatio,
  enrichBloggerDetailForDisplay,
  formatBloggerYieldPct,
  mergeBloggerRowsBySymbolOpenWindow,
  reconcileBloggerRowYield,
  rowDisplayYieldPct,
  sanitizeHistoryRowCloseFields,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
export {
  buildOpenNotionalMeta,
  computeDefaultOpenNotionalMean,
  computeWindowOpenNotionalTotalU,
  formatOpenNotionalDisplay,
  formatOpenNotionalMultiple,
  openNotionalUsdtFromCard,
  rowOpenNotionalU,
} from "./binance-copy-open-notional.js";