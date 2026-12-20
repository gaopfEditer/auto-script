/** 气泡/队列去重用：简体化常见繁体字，避免同信号两条。 */
const TC_TO_SC = {
  輕: "轻",
  倉: "仓",
  巿: "市",
  價: "价",
  損: "损",
  幣: "币",
  氣: "气",
  號: "号",
  單: "单",
  們: "们",
  為: "为",
  與: "与",
  時: "时",
  間: "间",
  這: "这",
  個: "个",
  來: "来",
  說: "说",
  會: "会",
  還: "还",
  對: "对",
  開: "开",
  關: "关",
  現: "现",
  無: "无",
  體: "体",
  區: "区",
  東: "东",
  國: "国",
  臺: "台",
  灣: "湾",
};

/** @param {unknown} text */
export function looseTraditionalToSimplified(text) {
  return String(text ?? "").replace(/./gu, (ch) => TC_TO_SC[/** @type {keyof typeof TC_TO_SC} */ (ch)] ?? ch);
}

/** @param {unknown} text */
export function normalizeSignalBodyForDedupe(text) {
  return looseTraditionalToSimplified(text)
    .replace(/卡片\s*#\s*\d+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}