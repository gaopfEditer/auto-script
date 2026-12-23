"""从群消息文本中规则提取交易信号（币种 / 多空 / 入场 / 止盈止损）。

繁简归一：先把整段文本繁→简（T2S），再走统一正则。繁简关键字同时存在
（"入場/进場/進場/进场" → 一处"进场"），靠 T2S 收敛，避免双写。
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field, replace

# —— 繁→简字符表（按需小集合；覆盖常见交易关键字与方向/币名） ——
_T2S = str.maketrans({
    "場": "场", "進": "进", "佈": "布", "價": "价", "幣": "币", "點": "点", "屬": "属",
    "獲": "获",
    "倉": "仓", "槓": "杠", "桿": "杆", "損": "损", "盈": "盈",
    "數": "数", "據": "据", "訊": "讯", "單": "单", "車": "车",
    "發": "发", "車": "车", "頭": "头", "倉": "仓", "頂": "顶",
    "底": "底", "長": "长", "空": "空", "多": "多", "買": "买",
    "賣": "卖", "漲": "涨", "跌": "跌", "補": "补", "齊": "齐",
    "齊": "齐", "備": "备", "註": "注", "類": "类", "線": "线",
    "對": "对", "話": "话", "說": "说", "頁": "页", "標": "标",
    "籤": "签", "記": "记", "檔": "档", "權": "权", "區": "区",
    "塊": "块", "幣": "币", "匯": "汇", "總": "总", "開": "开",
    "關": "关", "時": "时", "間": "间", "週": "周", "報": "报",
    "見": "见", "覽": "览", "響": "响", "應": "应", "當": "当",
    "樣": "样", "檢": "检", "測": "测", "設": "设", "計": "计", "輕": "轻",
    "畫": "画", "畫": "画", "視": "视", "頻": "频", "變": "变",
    "顏": "颜", "色": "色", "邊": "边", "邊": "边", "畫": "画",
})


def _t2s(text: str) -> str:
    """繁→简归一（小集合字符表，未命中保持不变）。"""
    if not text:
        return text
    return text.translate(_T2S)

# 常见中文币名 → 展示符号（同步繁简）
_CN_COIN: dict[str, str] = {
    "比特币": "BTC",
    "大饼": "BTC",
    "以太": "ETH",
    "以太坊": "ETH",
    "狗狗": "DOGE",
    "狗狗币": "DOGE",
    "索拉纳": "SOL",
    "瑞波": "XRP",
}

_DIR_LONG = re.compile(
    r"(?:做多|开多|多单|看多|逢低多|做多单|埋伏单方向多|埋伏单\s*方向\s*多|\blong\b|↗|🔼|📈|🟢|⬆|看涨|上行|涨)",
    re.I,
)
_DIR_SHORT = re.compile(
    r"(?:做空|开空|空单|看空|逢高空|做空单|埋伏单方向空|埋伏单\s*方向\s*空|\bshort\b|↘|🔽|📉|🔴|⬇|看跌|下行|跌)",
    re.I,
)
# 「#SYMBOL 后紧接单个 空/多」(允许中间夹 emoji/换行/空格)，用于识别 #IOST\n📉空 这种格式
_DIR_SHORT_LOOSE = re.compile(
    r"#[A-Za-z0-9\u4e00-\u9fff]{1,12}\s*(?:📉|🔽|↘|⬇)?\s*空",
)
_DIR_LONG_LOOSE = re.compile(
    r"#[A-Za-z0-9\u4e00-\u9fff]{1,12}\s*(?:📈|🔼|↗|⬆)?\s*多",
)
_MARKET_DIR_LONG = re.compile(r"市[价價]\s*多|市[价價]多", re.I)
_MARKET_DIR_SHORT = re.compile(r"市[价價]\s*空|市[价價]空", re.I)
_SYM_HASH = re.compile(r"#([A-Za-z0-9\u4e00-\u9fff]{1,12})(?![A-Za-z0-9\u4e00-\u9fff])")
# 买了点 movr / 买了点MOVR
_SYM_AFTER_BUY = re.compile(
    r"(?:买了点?|买点|入(?:了)?点|补(?:了)?点|加(?:了)?点)\s*([A-Za-z]{2,12})(?![A-Za-z0-9])",
    re.I,
)
_BUY_LONG_HINT = re.compile(
    r"买了点?|买点|入(?:了)?点|补(?:了)?点|加(?:了)?点|抄底|上车",
    re.I,
)
_TG_FORWARD_PREFIX = re.compile(
    r"^\[\d{4}/\d{1,2}/\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\]\s*[^:]+:\s*",
    re.M,
)
_MARKET_PRICE = re.compile(
    r"市[价價]\s*[多空]\s+([0-9]+(?:\.[0-9]+)?)",
    re.I,
)
_ENTRY_EN = re.compile(
    r"\bENTRY\b\s*[:：]?\s*(市[价價]|现价|[0-9]+(?:\.[0-9]+)?)",
    re.I,
)

_SYM_TICKER = re.compile(
    r"(?<![A-Za-z0-9])\$?([A-Za-z]{2,12})(?:/USDT|/USD|USDT|USD)?(?![A-Za-z0-9])",
)
_SYM_CN = re.compile("|".join(sorted(map(re.escape, _CN_COIN.keys()), key=len, reverse=True)))
_SYM_LABEL = re.compile(
    r"币[种種]\s*[:：]\s*\$?([A-Za-z]{2,12})(?:/USDT|/USD|USDT|USD)?",
    re.I,
)
_DIR_LINE = re.compile(r"方向\s*[:：]\s*([^\n]{1,40})", re.I)

_ENTRY = re.compile(
    r"(?:入场价格|入场点|进场点|入场|建仓|开仓|挂单|上车|进场)(?!点)\s*[:：]?\s*"
    r"([^\n，,；;]*?(?=\s*(?:ENTRY|EXIT|TP|SL|止盈|止损|止損|\n|$)|$))",
    re.I,
)
_ENTRY_POINT = re.compile(
    r"(?:📌\s*)?(?:进[场場][点點]|入[场場][点點])\s*[:：]?\s*([^\n]{1,40})",
    re.I,
)
# 「进场」 ENTRY / 📍 进场 ENTRY（括号可选；T2S 后统一为简体「进场」）
_ENTRY_WITH_LABEL = re.compile(
    r"(?:📍\s*)?(?:「[^」]*进[场場][^」]*」\s*)?"
    r"(?:进[场場]|入[场場])?\s*"
    r"ENTRY\s*[:：]?\s*(市[价價]|现价|[0-9]+(?:\.[0-9]+)?)",
    re.I,
)
_STRATEGY_ATTR = re.compile(
    r"策略属性\s*[:：]\s*(市[价價]|限[价價]|现价)",
    re.I,
)
_TP = re.compile(
    r"(?:止盈|目标)\s*[:：]\s*([^\n止損损]{1,40})"
    r"|(?:TP|take\s*profit)\s*[:：]?\s*([^\n止損损]{1,40})",
    re.I,
)
# 整行删除：会员引流、活动入口、#xxx會員專屬策略 等（保留同条消息里的真实信号行）
_PROMO_LINE = re.compile(
    r"(?:"
    r"会员|會員|"
    r"专属策略|專屬策略|"
    r"活动入口|活動入口|"
    r"翻[仓倉][^\n]{0,16}(?:活动|活動)|"
    r"联系助理|聯繫助理|"
    r"限时活动|限時活動|"
    r"详情看置顶|詳情看置頂|"
    r"公开频道|公開頻道|"
    r"跟单完全不收费|跟單完全不收費|"
    r"欢迎来内部|歡迎來內部|"
    r"免费体验|免費體驗|"
    r"稳定输出|穩定輸出|"
    r"累计发布|累計發佈|"
    r"均止盈|连胜|連勝|"
    r"私信|入群|开户|带单|開戶|帶单|帶單"
    r")",
    re.I,
)
_RECAP_PROMO = re.compile(
    r"均止盈|连胜|連勝|累计发布|累計發佈|"
    r"联系助理|聯繫助理|限时活动|限時活動|详情看置顶|詳情看置頂|"
    r"跟单完全不收费|跟單完全不收費|欢迎来内部|歡迎來內部|"
    r"稳定输出|穩定輸出|免费体验|免費體驗",
    re.I,
)
_RECAP_TP_HIT = re.compile(r"TP\s*\d?\s*[+＋]\s*\d", re.I)
# 只有方向的一行，如「📈多」「📉 空」「多」
_DIR_ONLY_LINE = re.compile(
    r"^[\s\W_]*(?:📈|📉|🔼|🔽|⬆|⬇|🔺|🔻)?\s*[多空]\s*[!！。]*$",
)

# 结构化信号行（币种/方向/进场/止盈止损/#prom 等）
_STRUCTURE_LINE = re.compile(
    r"(?:"
    r"币[种種]\s*[:：]|"
    r"方向\s*[:：]|"
    r"策略[属屬]性|"
    r"进[场場][点點]|入[场場][点點]|"
    r"入[场場]价[格格]?|"
    r"获利目标|獲利目标|獲利目標|"
    r"止盈|止損|止损|"
    r"止损位置|止損位置|"
    r"#prom\b|"
    r"#[A-Za-z0-9\u4e00-\u9fff]{1,12}|"
    r"市[价價]\s*[多空]|"
    r"\bENTRY\b|\bTP\s*\d|\bSL\b|"
    r"轻[仓倉](?:入)?[多空]|重[仓倉](?:入)?[多空]|"
    r"做多|做空|开多|开空|多单|空单|"
    r"买了点?|买点|窄止损|宽止损"
    r")",
    re.I,
)
# 纯闲聊/复盘叙述（无完整策略模板时不推送）
_CASUAL_CHAT = re.compile(
    r"我(?:一般|自己|昨天|觉得|發現|发现)|"
    r"没喊|沒喊|"
    r"规律|規律|冷却|冷卻|游[戏戲]技能|"
    r"兄弟做[单單]|"
    r"赔了|賠了|盈利\s*\d+\s*%|平了\s*\d+\s*%|"
    r"掛[单單].*入[场場]|挂单.*入场|"
    r"[这這]块我(?:没|沒有)固定|[这這]塊我(?:没|沒有)固定|"
    r"稍[后後]发出|稍後發出|"
    r"没固定|沒固定",
    re.I,
)
_TP_PROFIT = re.compile(
    r"(?:✔\s*)?(?:获利目标|获利目標|獲利目标|獲利目標)\s*[:：]?\s*([^\n止損止损]{1,60})",
    re.I,
)
_SL = re.compile(
    r"(?:止损|止損|SL|stop\s*loss)\s*[:：]?\s*([^\n]{1,40})",
    re.I,
)
_SL_POS = re.compile(
    r"(?:❌\s*)?(?:止损位置|止損位置|止损点|止損點)\s*[:：]?\s*([^\n]{1,40})",
    re.I,
)
_POS = re.compile(
    r"(?:仓位|倉位|倍数)\s*[:：]?\s*([^\n，,；;止盈止损]{1,40})"
    r"|(?:建议|建議)?(?:杠杆|槓桿)[^\n，,；;止盈止损]{0,16}?(?:不超过|不超過)?\s*(\d+\s*[xX])",
    re.I,
)
_NOTE = re.compile(
    r"(?:备注|備註|注意|提示)\s*[:：]?\s*([^\n]{1,80})",
)
_FARE = re.compile(r"(?:发车|發車|上车信号|开单)", re.I)
# 单独一行的 ticker（Ashley：MOVE + 下一行「做多上車」）
_TICKER_ONLY_LINE = re.compile(
    r"^\s*\$?([A-Za-z]{2,12})(?:/(?:USDT|USD))?\s*$",
    re.I,
)


def _ticker_only_symbol(line: str) -> str:
    m = _TICKER_ONLY_LINE.match((line or "").strip())
    if not m:
        return ""
    cand = _norm_sym(m.group(1))
    if cand and cand not in _SYM_BLOCK and len(cand) >= 2:
        return cand
    return ""


# 排除误伤的常见英文词
_SYM_BLOCK = frozenset(
    {
        "USDT",
        "USD",
        "LONG",
        "SHORT",
        "TP",
        "SL",
        "OK",
        "VIP",
        "CEO",
        "AI",
        "API",
        "HTTP",
        "HTTPS",
        "THE",
        "AND",
        "FOR",
        "YOU",
        "ALL",
        "NEW",
        "NOW",
        "BUY",
        "SELL",
        "OPEN",
        "CLOSE",
        "HIGH",
        "LOW",
        "ENTRY",
        "EXIT",
        "FROM",
        "THIS",
        "THAT",
        "WITH",
        "HAVE",
        "WILL",
        "JUST",
        "ONLY",
        "ALSO",
        "INTO",
        "OVER",
        "NEAR",
        "AREA",
        "ZONE",
        "SPOT",
        "SWAP",
        "PERP",
        # 交易所名，不是币种
        "WEEX",
        "BITGET",
        "BINANCE",
        "OKX",
        "BYBIT",
        # 约定标签，不是币种
        "PROM",
    }
)

_PROM_TAG = re.compile(r"(?<![A-Za-z0-9])#prom(?![A-Za-z0-9])", re.I)
_TP_LEVELS = re.compile(
    r"(?:tp\s*([123])|止盈\s*([123])|目标\s*([123]))\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?)",
    re.I,
)


@dataclass
class TradeSignal:
    symbol: str = ""
    direction: str = ""  # 多 | 空
    entry: str = ""
    take_profit: str = ""
    stop_loss: str = ""
    position: str = ""
    note: str = ""
    sender: str = ""
    is_departure: bool = False  # 发车/先信号
    is_prom: bool = False  # #prom 约定开仓标签
    source_text: str = ""
    msg_ids: list[int] = field(default_factory=list)

    @property
    def has_core(self) -> bool:
        return bool(self.symbol and self.direction)

    @property
    def has_prom_open(self) -> bool:
        """#prom + 方向即可视为开仓意图（币种可稍后补）。"""
        return bool(self.is_prom and self.direction)

    @property
    def has_tpsl(self) -> bool:
        return bool(self.take_profit or self.stop_loss)

    @property
    def has_numeric_tpsl(self) -> bool:
        return _has_numeric_price(self.take_profit) or _has_numeric_price(self.stop_loss)

    def merge_from(self, other: "TradeSignal") -> "TradeSignal":
        """用 other 补全空字段（保留已有）。"""
        if (
            self.symbol
            and other.symbol
            and _norm_sym(self.symbol) != _norm_sym(other.symbol)
        ):
            return self
        return replace(
            self,
            symbol=self.symbol or other.symbol,
            direction=self.direction or other.direction,
            entry=self.entry or other.entry,
            take_profit=self.take_profit or other.take_profit,
            stop_loss=self.stop_loss or other.stop_loss,
            position=self.position or other.position,
            note=self.note or other.note,
            sender=self.sender or other.sender,
            is_departure=self.is_departure or other.is_departure,
            is_prom=self.is_prom or other.is_prom,
            source_text=self.source_text or other.source_text,
            msg_ids=list(dict.fromkeys([*self.msg_ids, *other.msg_ids])),
        )


def symbols_mentioned_in_text(text: str) -> set[str]:
    """正文里出现的 #币种（不含屏蔽词）。"""
    out: set[str] = set()
    for m in _SYM_HASH.finditer(text or ""):
        cand = _norm_sym(m.group(1))
        if cand and cand not in _SYM_BLOCK and len(cand) >= 2:
            out.add(cand)
    return out


def clip_trade_text_to_symbol(text: str, symbol: str) -> str:
    """
    同一气泡/引用里可能夹多条 #币种，只保留目标币种段落（引用消息勿串台）。
    """
    sym = _norm_sym(symbol)
    raw = dedupe_trade_text_lines((text or "").strip())
    if not sym or not raw:
        return raw
    if re.search(r"\n-{3,}\n", raw):
        sections = re.split(r"\n-{3,}\n", raw)
        picked: list[str] = []
        for sec in sections:
            sec = sec.strip()
            if not sec:
                continue
            tags = {_norm_sym(m.group(1)) for m in _SYM_HASH.finditer(sec)}
            if sym in tags or (not tags and picked == []):
                picked.append(sec)
        if picked:
            raw = "\n\n".join(picked).strip()
    hits = list(_SYM_HASH.finditer(raw))
    if not hits:
        return raw
    hash_tags = {_norm_sym(m.group(1)) for m in hits}
    if hash_tags == {sym}:
        if len(hits) > 1:
            raw = raw[hits[0].start() : hits[1].start()].strip()
        return prune_mismatched_tpsl_lines(raw, "")
    blocks: list[str] = []
    for i, m in enumerate(hits):
        tag = _norm_sym(m.group(1))
        if tag != sym:
            continue
        start = m.start()
        end = hits[i + 1].start() if i + 1 < len(hits) else len(raw)
        chunk = raw[start:end].strip()
        if chunk:
            blocks.append(chunk)
    if blocks:
        combined = "\n\n".join(blocks).strip()
        return prune_mismatched_tpsl_lines(combined, "")
    return prune_mismatched_tpsl_lines(raw, "")


_LINE_FLOAT = re.compile(r"(?<!\d)(\d+(?:\.\d+)?)(?!\d)")


def _infer_entry_price(text: str, fallback: str = "") -> float | None:
    fb = (fallback or "").strip()
    digits = re.sub(r"[^\d.]", "", fb)
    if digits and digits not in (".",):
        try:
            v = float(digits)
            if v > 0:
                return v
        except ValueError:
            pass
    t = _t2s(text or "")
    for line in t.splitlines():
        if not (
            re.search(r"轻[仓倉]|市[价價]|进[场場]|入[场場]", line)
            or _SYM_HASH.search(line)
        ):
            continue
        for m in _LINE_FLOAT.finditer(line):
            try:
                v = float(m.group(1))
            except ValueError:
                continue
            if 1e-6 < v < 1e9:
                return v
    for pat in (_ENTRY_POINT, _ENTRY, _ENTRY_EN):
        m = pat.search(t)
        if m:
            try:
                v = float(re.sub(r"[^\d.]", "", m.group(1)))
                if v > 0:
                    return v
            except (ValueError, IndexError):
                continue
    return None


def prune_mismatched_tpsl_lines(text: str, entry: str = "") -> str:
    """丢弃与入场数量级明显不符的止盈/止损行（窗口串台、同帖多币拼盘）。"""
    entry_v = _infer_entry_price(text, entry)
    out: list[str] = []
    saw_tp = saw_sl = False
    for line in (text or "").splitlines():
        chk = _t2s(line)
        is_tpsl = bool(re.search(r"止盈|止损|止損", chk))
        is_core = bool(
            re.search(r"轻[仓倉]|市[价價]|进[场場]|入[场場]|補[仓倉]|补[仓倉]", chk)
            or _SYM_HASH.search(line)
        )
        if is_tpsl and not is_core:
            nums: list[float] = []
            for m in _LINE_FLOAT.finditer(line):
                try:
                    n = float(m.group(1))
                except ValueError:
                    continue
                if n > 0:
                    nums.append(n)

            def _far(n: float) -> bool:
                if not entry_v:
                    return False
                r = n / entry_v
                return r < 0.35 or r > 2.8

            if entry_v and nums and all(_far(n) for n in nums):
                continue
            if "补" in chk or "補" in chk:
                saw_tp = saw_sl = False
            elif saw_tp and saw_sl and nums:
                continue
            if "止盈" in chk:
                saw_tp = True
            if "止损" in chk or "止損" in chk:
                saw_sl = True
        elif is_core and is_tpsl:
            if "止盈" in chk:
                saw_tp = True
            if "止损" in chk or "止損" in chk:
                saw_sl = True
        out.append(line.rstrip())
    return dedupe_trade_text_lines("\n".join(out).strip())


def _norm_sym(raw: str) -> str:
    s = (raw or "").strip().upper()
    if s.endswith("USDT"):
        s = s[:-4]
    if s.endswith("USD") and len(s) > 3:
        s = s[:-3]
    return s


def _pick_symbol(text: str) -> str:
    bm = _SYM_AFTER_BUY.search(text)
    if bm:
        cand = _norm_sym(bm.group(1))
        if cand and cand not in _SYM_BLOCK and len(cand) >= 2:
            return cand
    lm = _SYM_LABEL.search(text)
    if lm:
        cand = _norm_sym(lm.group(1))
        if cand and cand not in _SYM_BLOCK and len(cand) >= 2:
            return cand
    hm = _SYM_HASH.search(text)
    if hm:
        raw_tag = (hm.group(1) or "").strip()
        cand = _norm_sym(raw_tag) if re.match(r"^[A-Za-z0-9]+$", raw_tag) else raw_tag
        if cand and cand not in _SYM_BLOCK and cand.upper() != "PROM" and len(cand) >= 1:
            return cand
    cn = _SYM_CN.search(text)
    if cn:
        return _CN_COIN[cn.group(0)]
    best = ""
    for m in _SYM_TICKER.finditer(text):
        cand = _norm_sym(m.group(1))
        if not cand or cand in _SYM_BLOCK or len(cand) < 2:
            continue
        start, end = m.span(1)
        window = text[max(0, start - 8) : min(len(text), end + 12)]
        if _DIR_LONG.search(window) or _DIR_SHORT.search(window):
            return cand
        if not best:
            best = cand
    return best


def _pick_direction(text: str) -> str:
    # 「买了点fight…暴跌的话也没办法」：买入动作表示做多；「跌/暴跌」只是行情描述，不算做空方向。
    # 只有明确的做空/空单字样才不按买入判多。
    if _BUY_LONG_HINT.search(text) and not re.search(
        r"做空|开空|開空|空单|空單|市[价價]\s*空|轻仓空|輕倉空|入空|卖(?:了|出)|賣(?:了|出)|减仓空|減倉空", text
    ):
        if _SL.search(text) or _SL_POS.search(text) or _pick_symbol(text):
            return "多"
    if re.search(r"轻[仓倉](?:入)?多|重[仓倉](?:入)?多|入多(?![A-Za-z0-9])", text):
        return "多"
    if re.search(r"轻[仓倉](?:入)?空|重[仓倉](?:入)?空|入空(?![A-Za-z0-9])", text):
        return "空"
    hm = re.search(r"#[A-Za-z0-9\u4e00-\u9fff]{1,12}.{0,24}?多(?![A-Za-z0-9\u4e00-\u9fff])", text)
    if hm and not re.search(r"空", hm.group(0)):
        return "多"
    hm = re.search(r"#[A-Za-z0-9\u4e00-\u9fff]{1,12}.{0,24}?空(?![A-Za-z0-9\u4e00-\u9fff])", text)
    if hm:
        return "空"
    dl = _DIR_LINE.search(text)
    if dl:
        chunk = dl.group(1) or ""
        if _DIR_SHORT.search(chunk) or "👇" in chunk:
            return "空"
        if _DIR_LONG.search(chunk) or "👆" in chunk:
            return "多"
    longs = list(_DIR_LONG.finditer(text))
    shorts = list(_DIR_SHORT.finditer(text))
    # loose 模式：#SYMBOL 后紧接 📉空/📈多 这类
    ml_loose = _DIR_LONG_LOOSE.search(text)
    if ml_loose:
        longs.append(ml_loose)
    ms_loose = _DIR_SHORT_LOOSE.search(text)
    if ms_loose:
        shorts.append(ms_loose)
    ml = _MARKET_DIR_LONG.search(text)
    if ml:
        longs.append(ml)
    ms = _MARKET_DIR_SHORT.search(text)
    if ms:
        shorts.append(ms)
    if not longs and not shorts:
        return ""
    last_long = longs[-1].start() if longs else -1
    last_short = shorts[-1].start() if shorts else -1
    if last_short > last_long:
        return "空"
    if last_long >= 0:
        return "多"
    return ""


def _has_numeric_price(s: str) -> bool:
    return bool(re.search(r"\d", s or ""))


def _normalize_sender_name(sender: str) -> str:
    s = (sender or "").strip()
    if not s or s.lower() in ("none", "null", "unknown", "nan"):
        return ""
    return s


def resolve_sender_name(*candidates: str) -> str:
    """按顺序取第一个有效发言人（过滤 None/null 等占位）。"""
    for raw in candidates:
        name = _normalize_sender_name(raw)
        if name:
            return name
    return ""


def strip_promotional_lines(text: str) -> str:
    """删除含会员引流/活动入口等字样的整行，保留同条消息中的交易信号。"""
    raw = text or ""
    if not raw.strip():
        return ""
    kept: list[str] = []
    for line in raw.splitlines():
        chunk = line.strip()
        if not chunk:
            continue
        if _PROMO_LINE.search(_t2s(chunk)):
            continue
        kept.append(line.rstrip())
    return "\n".join(kept).strip()


def _normalize_dedupe_line(line: str) -> str:
    s = _t2s((line or "").strip())
    s = re.sub(r"\s+", " ", s)
    s = s.replace("止損", "止损").replace("止盈", "止盈")
    return s.lower()


def dedupe_trade_text_lines(text: str) -> str:
    """去掉重复行（引用回复常把上一条正文再贴一遍）。"""
    raw = (text or "").strip()
    if not raw:
        return ""
    kept: list[str] = []
    seen: set[str] = set()
    for line in raw.splitlines():
        chunk = line.rstrip()
        if not chunk.strip():
            continue
        key = _normalize_dedupe_line(chunk)
        if not key or key in seen:
            continue
        seen.add(key)
        kept.append(chunk)
    return "\n".join(kept).strip()


def strip_embedded_quote(text: str, quoted: str) -> str:
    """
    从正文里去掉被引用/回复的上一条消息内容（Telegram 回复常整段复制）。
    保留本条新增的行。
    """
    body = (text or "").strip()
    quote = (quoted or "").strip()
    if not body or not quote:
        return body
    if body == quote:
        return ""
    if body.startswith(quote):
        rest = body[len(quote) :].lstrip("\n").strip()
        return dedupe_trade_text_lines(rest)

    quote_lines = [ln.strip() for ln in quote.splitlines() if ln.strip()]
    if not quote_lines:
        return dedupe_trade_text_lines(body)

    body_lines = body.splitlines()
    if len(body_lines) >= len(quote_lines):
        head = [ln.strip() for ln in body_lines[: len(quote_lines)] if ln.strip()]
        if len(head) == len(quote_lines) and all(
            _normalize_dedupe_line(a) == _normalize_dedupe_line(b)
            for a, b in zip(head, quote_lines)
        ):
            rest = "\n".join(body_lines[len(quote_lines) :]).strip()
            return dedupe_trade_text_lines(rest)

    q_norm = _normalize_dedupe_line(quote)
    if q_norm and q_norm in _normalize_dedupe_line(body):
        pattern = re.escape(quote)
        stripped = re.sub(pattern, "", body, count=1).strip()
        return dedupe_trade_text_lines(stripped)

    q_keys = {_normalize_dedupe_line(ln) for ln in quote_lines if ln.strip()}
    kept: list[str] = []
    for ln in body_lines:
        chunk = ln.rstrip()
        if not chunk.strip():
            continue
        if _normalize_dedupe_line(chunk) in q_keys:
            continue
        kept.append(chunk)
    return dedupe_trade_text_lines("\n".join(kept))


def refine_trade_text(text: str) -> str:
    """
    从混合闲聊的长消息里抽出结构化策略行。
    若整段已是紧凑信号则原样返回。
    """
    raw = strip_promotional_lines(text or "")
    raw = _TG_FORWARD_PREFIX.sub("", raw).strip()
    if not raw.strip():
        return ""
    lines = raw.splitlines()
    t_all = _t2s(raw)
    has_dir_hint = bool(_pick_direction(t_all))
    picked: list[str] = []
    for ln in lines:
        chunk = ln.strip()
        if not chunk:
            continue
        if _STRUCTURE_LINE.search(_t2s(chunk)):
            picked.append(ln.rstrip())
        elif has_dir_hint and _ticker_only_symbol(chunk):
            picked.append(ln.rstrip())
        elif _DIR_ONLY_LINE.match(_t2s(chunk)):
            # 「📈多」「📉空」单独一行的方向行（熊貓說交易 ENTRY 格式），不要在抽行时丢掉
            picked.append(ln.rstrip())
    if picked:
        return dedupe_trade_text_lines("\n".join(picked).strip())
    return dedupe_trade_text_lines(raw.strip())


def is_structured_trade_message(text: str) -> bool:
    """是否像完整/可执行的交易策略（非随口提到的 TP/止损）。"""
    t = _t2s(strip_promotional_lines(text or "")).strip()
    if not t:
        return False
    if _PROM_TAG.search(t) and _pick_direction(t):
        return True
    has_symbol = bool(_SYM_LABEL.search(t) or _SYM_HASH.search(t) or _pick_symbol(t))
    has_dir = bool(_DIR_LINE.search(t) or _pick_direction(t))
    has_entry = bool(
        _ENTRY_POINT.search(t)
        or _ENTRY.search(t)
        or _ENTRY_EN.search(t)
        or _STRATEGY_ATTR.search(t)
        or _MARKET_PRICE.search(t)
    )
    has_tp = bool(_TP_PROFIT.search(t) or _TP.search(t) or _pick_tp_levels(t))
    has_sl = bool(_SL_POS.search(t) or _SL.search(t))
    actionable = sum([has_entry, has_tp, has_sl])
    if has_symbol and has_dir and actionable >= 2:
        return True
    if has_symbol and has_dir and actionable >= 1 and _has_numeric_price(t):
        return True
    if has_symbol and has_dir and (has_entry or has_tp or has_sl) and len(t) <= 280:
        return True
    # twitter先行等紧凑信号：#SYMBOL + 方向（无进场/TP/SL，后续默认规则或市价补全）
    if has_symbol and has_dir and len(t) <= 80:
        return True
    # 口语开仓：买了点 movr + 止损
    sym_casual = bool(_SYM_AFTER_BUY.search(t) or (_pick_symbol(t) and _BUY_LONG_HINT.search(t)))
    if sym_casual and has_dir and (has_sl or has_tp):
        return True
    if sym_casual and _pick_direction(t) == "多" and has_sl:
        return True
    # 同发言人后续只补止盈止损（窗口合并）
    if (has_tp or has_sl) and _has_numeric_price(t) and len(t) <= 160:
        if not _CASUAL_CHAT.search(t):
            return True
    return False


def is_casual_chat_only(text: str) -> bool:
    """闲聊/复盘/答疑：即便提到 TP、止损也不推送。"""
    raw = strip_promotional_lines(text or "")
    if not raw.strip():
        return True
    refined = refine_trade_text(raw)
    if is_structured_trade_message(refined):
        return False
    if is_structured_trade_message(raw):
        return False
    if _CASUAL_CHAT.search(_t2s(raw)):
        return True
    t = _t2s(raw)
    if re.search(r"TP\s*1|止盈|止损|止損", t, re.I) and not is_structured_trade_message(t):
        if len(t) > 36 or not _SYM_LABEL.search(t):
            return True
    return False



_QUESTION_OPEN = re.compile(
    r"有[没沒]有想法|想法做[多空]|有[没沒]有[兴興]趣|[要能可]不[要能可].{0,8}做[多空]",
    re.I,
)
_RESULT_UPDATE = re.compile(
    r"TP\s*\d*\s*(?:[觸触]發|精準觸發|精准触发)|"
    r"(?:[觸触]發).{0,8}(?:止盈|止损|止損)|"
    r"止盈\s*平[仓倉]|"
    r"平[仓倉]|"
    r"千趴拿下|"
    r"收益[率率]?\s*[:：]?\s*[+＋]|"
    r"(?:做|手动|手動止?)\s*TP\s*\d|"
    r"接近止盈|"
    r"止盈已[觸触]發|"
    r"没[到到]止[损損]|沒到止[损損]|"
    r"已[经經]\s*\d+\s*倍|"
    r"第[一二三四五六七八九十\d两兩]+\s*止盈拿下|"
    r"止盈拿下",
    re.I,
)
_FRESH_OPEN = re.compile(
    r"轻[仓倉]|輕倉|"
    r"市[价價]\s*[多空]|市[价價][多空]|"
    r"进[场場]|入[场場]|开[仓倉]|開倉|"
    r"开[多空]|開[多空]|"
    r"方向\s*[:：]|币[种種]\s*[:：]|"
    r"附近开[多空]|附近開[多空]",
    re.I,
)


# 止盈/盈利回报、出局、复盘、广告、尚未执行的计划：即使同一条里带「进场/方向」字样，也不是新开仓。
_RESULT_RECAP_STRONG = re.compile(
    r"已完成\s*TP|"
    r"TP\s*\d*\s*(?:已)?(?:全部)?完成|"
    r"完成\s*TP|"
    r"(?:把)?补仓出掉|出掉补仓|"
    r"跌幅\D{0,3}\d|自行了结|思路验证|"
    r"加入跟单|开仓同步|"
    r"[鱼魚][头頭]|"
    r"[减減]仓位抵达|[减減]仓位置抵达|持[续續]盈利中|"
    r"[体體][验驗][单單]\s*(?:十|[0-9]+)\s*倍|"
    r"涨幅\s*\d+(?:\.\d+)?\s*%\s*[,，]?\s*TP|"
    r"止损出局|"
    r"[利][润潤]翻倍|翻倍盈利|"
    r"捡钱|撒花|"
    r"含金量[还還]在[继繼][续續]|"
    r"止盈展示|已止盈\s*\S{0,4}\s*单|止盈总数|"
    r"\d+\s*倍\s*捡钱|"
    r"[体體][验驗][单單]\s*TP\s*\d|"
    r"今日止盈|昨天止盈|昨日止盈|"
    r"止盈展示|硬单大肉|大肉[准準]备|"
    # 「#IOTX 短多收資費…空單佈局」：盈利回顾 + 引流，不是新开仓
    r"收[资資][费費]|"
    r"#頻道高倍盈利|#频道高倍盈利|#频道[四五]倍盈利|"
    r"倍收益|漲幅\d+|涨幅\d+",
    re.I,
)
# 计划/分析/观望：说的是「考虑」「不宜」「不适合」，不是已经开仓
_PLAN_OR_ANALYSIS = re.compile(
    r"考[虑慮]入手|考[虑慮](?:右侧|做|入|开)|"
    r"不[适適]合[^。\n]{0,6}做[多空]|"
    r"不宜追[多空]|"
    r"思路分享|今日分析|"
    # 已开仓后的补仓/止损补充：「市價0.1333附近補一筆，回成本出補倉 / 止損帶在0.1247」，本身没有新的开仓方向
    r"(?:(?:补|補)一[笔筆]|一[笔筆](?:补|補)[仓倉])[\s\S]{0,40}止[损損][带帶]|止[损損][带帶][\s\S]{0,40}(?:(?:(?:补|補)一[笔筆]|一[笔筆](?:补|補)[仓倉])|(?:补|補)[仓倉])|"
    # 观察/计划口吻，尚未买入：「会找个机会买点彩票」「at钓鱼中」「待定是否后续会操盘」
    r"[会會]找个机会|[会會]找個機會|找个机会看看|找個機會看看|钓鱼中|釣魚中|待定是否",
    re.I,
)
_KEYCAP_DIGIT = re.compile("[0-9]\uFE0F?\u20E3")


_FOLLOW_UP_TPSL_NOTE = re.compile(
    r"防止插[针針]|止[损損][移移至至]|挂[个個]补[仓倉]|掛[个個]補[倉]|移至[：:]",
    re.I,
)


def is_follow_up_tpsl_note(text: str) -> bool:
    """引用/跟进式止盈止损说明（无新开仓币种），不应单独建卡。"""
    t = _t2s(strip_promotional_lines(text or "")).strip()
    if not t or not _FOLLOW_UP_TPSL_NOTE.search(t):
        return False
    peek = parse_trade_text(text)
    if peek and peek.has_core and (peek.symbol or "").strip():
        sym = (peek.symbol or "").upper()
        if sym and sym not in _SYM_BLOCK and sym != "待补充":
            return False
    return True


def is_question_or_result_update(text: str) -> bool:
    """提问、止盈触发、平仓或盈利回顾：不是新的开仓信号。"""
    # 先看原文：「#KAI的會員群 昨日止盈展示」这类行会被 strip_promotional_lines 当推广行删掉
    raw_norm = _KEYCAP_DIGIT.sub(lambda m: m.group(0)[0], _t2s(text or ""))
    if _RESULT_RECAP_STRONG.search(raw_norm) or _PLAN_OR_ANALYSIS.search(raw_norm):
        return True
    t = _t2s(strip_promotional_lines(text or "")).strip()
    if not t:
        return False
    t_norm = _KEYCAP_DIGIT.sub(lambda m: m.group(0)[0], t)
    if _RESULT_RECAP_STRONG.search(t_norm) or _PLAN_OR_ANALYSIS.search(t_norm):
        return True
    if _QUESTION_OPEN.search(t) and not _FRESH_OPEN.search(t):
        return True
    if _RESULT_UPDATE.search(t) and not _FRESH_OPEN.search(t):
        return True
    return False


def is_spam_or_recap_message(text: str) -> bool:
    """营销话术、历史战绩回顾等非开仓消息。"""
    t = _t2s(strip_promotional_lines(text))
    if not t.strip():
        return True
    if is_question_or_result_update(text):
        return True
    if _RECAP_PROMO.search(t) and not _looks_like_trade_message_inner(t):
        return True
    tp_hits = len(_RECAP_TP_HIT.findall(t))
    has_entry = bool(_ENTRY_POINT.search(t) or _ENTRY.search(t) or _ENTRY_EN.search(t))
    if tp_hits >= 2 and not has_entry:
        return True
    if tp_hits >= 1 and re.search(r"[+＋]\s*\d+(?:\.\d+)?\s*%", t) and not has_entry:
        return True
    return False


def signal_skip_reason(
    sig: TradeSignal | None,
    text: str = "",
    *,
    sender: str = "",
) -> str | None:
    """不应推送时返回原因；可推送返回 None。无止盈止损的开仓信号仍可通过。"""
    src = text or (sig.source_text if sig is not None else "") or ""
    if is_follow_up_tpsl_note(src):
        return "引用/跟进止盈止损说明"
    if is_question_or_result_update(src):
        return "提问/止盈平仓/盈利回顾"
    if sig is None:
        return "无法解析为交易信号"
    if is_casual_chat_only(src):
        return "闲聊/非策略消息"
    if is_spam_or_recap_message(src):
        return "营销/战绩回顾"
    refined = refine_trade_text(src) or src
    if not is_structured_trade_message(refined):
        return "非结构化交易信号"
    who = resolve_sender_name(sender, sig.sender)
    if not who:
        return f"发送者无效({(sender or sig.sender)!r})"
    if sig.is_prom and sig.direction:
        return None
    if sig.has_core:
        return None
    # 仅止盈止损的补充消息：允许无币种，由 pending / 窗口合并
    if sig.has_tpsl and not sig.symbol:
        return None
    sym = (sig.symbol or "").upper()
    if not sym or sym in _SYM_BLOCK or len(sym) < 2 or len(sym) > 12:
        return f"币种无效({sig.symbol!r})"
    if (sig.entry or "").strip() or sig.has_tpsl:
        return None
    return "缺少币种/方向"


def is_actionable_trade_signal(sig: TradeSignal | None, text: str = "", *, sender: str = "") -> bool:
    return signal_skip_reason(sig, text, sender=sender) is None


def log_signal_skip(
    reason: str,
    *,
    chat_id: int,
    title: str = "",
    profile_name: str = "",
    sender: str = "",
    msg_id: int | None = None,
    body: str = "",
    preview: int = 160,
) -> None:
    """记录被跳过的消息来源，便于手动加 main 过滤或调整监听群。"""
    from signal_pipeline_log import log_pipeline

    ch = (profile_name or title or str(chat_id)).strip()
    prev = (body or "").replace("\n", " ").strip()
    if len(prev) > preview:
        prev = prev[:preview] + "…"
    log_pipeline(
        "skip",
        chat_id=chat_id,
        msg_id=msg_id,
        sender=sender or ch,
        reason=reason,
        body=prev,
    )


def _clean_field(v: str) -> str:
    s = (v or "").strip()
    s = s.replace("—", "-").replace("–", "-").replace("−", "-")
    s = re.sub(r"\s+", " ", s)
    s = re.split(r"[|｜]{2,}|\s{2,}", s)[0].strip()
    # 截断误吞的止损等后续字段
    s = re.split(r"(?:止损|止損|SL\b)", s, maxsplit=1, flags=re.I)[0].strip()
    # 截断 ENTRY/exit/entry 等英文后续标记（针对「📍 「進場」 ENTRY: 市價」这种）
    s = re.split(r"(?:\bENTRY\b|\bEXIT\b|\bTP\b|\bSL\b)", s, maxsplit=1, flags=re.I)[0].strip()
    return s[:80]


def _parse_float_price(raw: str) -> float | None:
    s = (raw or "").strip().replace(",", "")
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)", s)
    if not m:
        return None
    try:
        v = float(m.group(1))
    except ValueError:
        return None
    return v if v > 0 else None


def _is_short_direction(direction: str | None) -> bool | None:
    d = (direction or "").strip()
    if d in ("空", "short", "Short"):
        return True
    if d in ("多", "long", "Long"):
        return False
    return None


def _tp_level_valid(entry: float, tp: float, is_short: bool | None) -> bool:
    if entry <= 0 or tp <= 0 or is_short is None:
        return True
    return (tp < entry) if is_short else (tp > entry)


def _sl_level_valid(entry: float, sl: float, is_short: bool | None) -> bool:
    if entry <= 0 or sl <= 0 or is_short is None:
        return True
    return (sl > entry) if is_short else (sl < entry)


def _split_tp_tokens(raw: str) -> list[str]:
    s = _clean_field(raw or "")
    if not s:
        return []
    parts = re.split(r"[-–—,，、/\s]+", s.replace("—", "-").replace("–", "-"))
    out: list[str] = []
    for p in parts:
        p = p.strip()
        if not p or not re.search(r"[0-9]", p):
            continue
        if re.fullmatch(r"tp\s*[123]", p, re.I):
            continue
        out.append(p)
    return out


def _symbol_scoped_text(body: str, symbol: str | None) -> str:
    """取 #SYMBOL 所在段，避免误吸其它币种的止盈止损。"""
    if not symbol or not body:
        return body
    sym = symbol.upper()
    m = re.search(rf"#\s*{re.escape(sym)}\b", body, re.I)
    if not m:
        return body
    start = m.start()
    rest = body[m.end() :]
    nxt = re.search(r"#[A-Za-z]{2,12}\b", rest)
    end = m.end() + nxt.start() if nxt else len(body)
    line_start = body.rfind("\n", 0, start)
    line_start = 0 if line_start < 0 else line_start + 1
    return body[line_start:end].strip() or body


def _tpsl_from_chunk(chunk: str) -> tuple[str, str]:
    """从一段文本提取最匹配的止盈/止损（优先显式 TP1/2/3）。"""
    chunk = chunk or ""
    tm_profit = _TP_PROFIT.search(chunk)
    tm_colon = re.search(
        r"(?:止盈|目标)\s*[:：]\s*([^\n止损止損]{1,60})",
        chunk,
        re.I,
    )
    levels = _pick_tp_levels(chunk)
    tp_raw = ""
    if tm_colon:
        tp_raw = _clean_field(tm_colon.group(1))
    elif tm_profit:
        tp_raw = _clean_field(tm_profit.group(1))
    elif levels:
        tp_raw = levels
    sm_pos = _SL_POS.search(chunk)
    sm = _SL.search(chunk)
    sl_raw = ""
    if sm_pos:
        sl_raw = _clean_field(sm_pos.group(1))
    elif sm:
        sl_raw = _clean_field(sm.group(1))
    if sl_raw:
        sl_raw = re.split(r"(?:止盈|目标|TP\s*[123])\b", sl_raw, maxsplit=1, flags=re.I)[0].strip()
    return tp_raw, sl_raw


def _pick_tpsl_for_signal(
    body: str,
    *,
    symbol: str | None,
    direction: str | None,
    entry: str | None,
) -> tuple[str, str]:
    """按币种片段 + 入场价方向，选择几何上合理的止盈止损。"""
    scoped = _symbol_scoped_text(body, symbol)
    chunks = [scoped]
    if scoped != body:
        chunks.append(body)
    entry_px = None
    if entry and entry not in ("市价", "现价", "限价", "市场"):
        entry_px = _parse_float_price(entry)
    is_short = _is_short_direction(direction)

    best_tp, best_sl = "", ""
    best_score = -10_000
    for chunk in chunks:
        tp_raw, sl_raw = _tpsl_from_chunk(chunk)
        if not tp_raw and not sl_raw:
            continue
        score = 0
        if symbol and symbol.upper() in chunk.upper():
            score += 4
        if chunk is scoped:
            score += 3
        if entry_px:
            tps = [_parse_float_price(x) for x in _split_tp_tokens(tp_raw)]
            tps = [x for x in tps if x is not None]
            sl_px = _parse_float_price(sl_raw) if sl_raw else None
            valid_tp = sum(
                1 for x in tps if _tp_level_valid(entry_px, x, is_short)
            )
            score += valid_tp * 2
            if sl_px is not None and _sl_level_valid(entry_px, sl_px, is_short):
                score += 3
            elif sl_raw and sl_px is not None:
                score -= 2
        if tp_raw:
            score += 1
        if score > best_score:
            best_score = score
            best_tp, best_sl = tp_raw, sl_raw
    if best_tp or best_sl:
        return best_tp, best_sl
    return _tpsl_from_chunk(body)


def _order_tp_raw(tp_raw: str, direction: str | None, entry: str | None) -> str:
    """多：止盈价从近到远；空：从远到近。"""
    tokens = _split_tp_tokens(tp_raw)
    if len(tokens) < 2:
        return tp_raw
    prices: list[tuple[float, str]] = []
    for t in tokens:
        px = _parse_float_price(t)
        if px is not None:
            prices.append((px, t))
    if len(prices) < 2:
        return tp_raw
    prices.sort(key=lambda x: x[0])
    is_short = _is_short_direction(direction)
    if is_short is True:
        prices.reverse()
    return "-".join(t for _, t in prices)


def _pick_tp_levels(text: str) -> str:
    """收集 tp1/tp2/tp3 或 止盈1/2/3，按档位排序后逗号拼接。"""
    found: dict[int, str] = {}
    for m in _TP_LEVELS.finditer(text or ""):
        level = m.group(1) or m.group(2) or m.group(3)
        price = (m.group(4) or "").strip()
        if not level or not price:
            continue
        found[int(level)] = price
    if not found:
        return ""
    return ",".join(found[k] for k in sorted(found.keys()))


def _looks_like_trade_message_inner(t: str) -> bool:
    if _PROM_TAG.search(t):
        return True
    if _SYM_HASH.search(t):
        return True
    if _MARKET_DIR_LONG.search(t) or _MARKET_DIR_SHORT.search(t):
        return True
    if _DIR_LONG.search(t) or _DIR_SHORT.search(t):
        return True
    if _DIR_LONG_LOOSE.search(t) or _DIR_SHORT_LOOSE.search(t):
        return True
    if _TP.search(t) or _TP_PROFIT.search(t) or _SL.search(t) or _SL_POS.search(t):
        return True
    if _ENTRY.search(t) or _ENTRY_POINT.search(t) or _FARE.search(t):
        return True
    if _SYM_LABEL.search(t) or _DIR_LINE.search(t):
        return True
    if _STRATEGY_ATTR.search(t) or _ENTRY_WITH_LABEL.search(t) or _ENTRY_EN.search(t):
        return True
    if _TP_LEVELS.search(t):
        return True
    if _BUY_LONG_HINT.search(t) and (_SYM_AFTER_BUY.search(t) or _SL.search(t) or _SL_POS.search(t)):
        return True
    return False


def parse_trade_text(text: str, *, sender: str = "", msg_id: int | None = None) -> TradeSignal | None:
    """单条消息解析；无有效交易字段则返回 None。"""
    if is_question_or_result_update(text):
        return None
    body = _t2s(refine_trade_text(text))
    if not body:
        return None

    is_prom = bool(_PROM_TAG.search(body))
    sig = TradeSignal(
        symbol=_pick_symbol(body),
        direction=_pick_direction(body),
        sender=resolve_sender_name(sender),
        is_departure=bool(
            _FARE.search(body)
            or _MARKET_DIR_LONG.search(body)
            or _MARKET_DIR_SHORT.search(body)
            or is_prom
        ),
        is_prom=is_prom,
        source_text=body[:500],
        msg_ids=[int(msg_id)] if msg_id is not None else [],
    )
    # 优先级：进场点/📌 > 带标签 ENTRY > _ENTRY_EN > _MARKET_PRICE > 中文 _ENTRY
    em_point = _ENTRY_POINT.search(body)
    em_label = _ENTRY_WITH_LABEL.search(body)
    em_en = _ENTRY_EN.search(body)
    em = _ENTRY.search(body)
    if em_point:
        sig.entry = _clean_field(em_point.group(1))
    elif em_label:
        sig.entry = _clean_field(em_label.group(1))
    elif em_en and (not em or em_en.start() <= em.start()):
        sig.entry = _clean_field(em_en.group(1))
    elif em:
        sig.entry = _clean_field(em.group(1))
    else:
        mp = _MARKET_PRICE.search(body)
        if mp:
            sig.entry = _clean_field(mp.group(1))
        elif re.search(r"市[价價]\s*[多空]|市[价價][多空]", body):
            sig.entry = "市价"
        elif (sa := _STRATEGY_ATTR.search(body)):
            sig.entry = _clean_field(sa.group(1))
        elif re.search(r"入场\s*[:：]?\s*现价|现价\s*入场|市价\s*开", body):
            sig.entry = "现价"

    tp_raw, sl_raw = _pick_tpsl_for_signal(
        body,
        symbol=sig.symbol,
        direction=sig.direction,
        entry=sig.entry,
    )
    if tp_raw:
        sig.take_profit = _order_tp_raw(tp_raw, sig.direction, sig.entry)
    if sl_raw:
        sl_px = _parse_float_price(sl_raw)
        entry_px = (
            _parse_float_price(sig.entry)
            if sig.entry and sig.entry not in ("市价", "现价", "限价", "市场")
            else None
        )
        is_short = _is_short_direction(sig.direction)
        if entry_px and sl_px is not None and not _sl_level_valid(entry_px, sl_px, is_short):
            sig.stop_loss = ""
        else:
            sig.stop_loss = sl_raw
    pm = _POS.search(body)
    if pm:
        sig.position = _clean_field(pm.group(1) or pm.group(2) or "")
    nm = _NOTE.search(body)
    if nm:
        sig.note = _clean_field(nm.group(1))

    if sig.has_core:
        if not sig.entry:
            sig.entry = "市价"
        return sig
    if sig.has_prom_open:
        return sig
    if sig.take_profit or sig.stop_loss or sig.entry:
        return sig
    if is_prom:
        return sig
    return None


def looks_like_trade_message(text: str) -> bool:
    """粗筛：是否 worth 进窗口分析（须为结构化策略，排除闲聊）。"""
    if is_spam_or_recap_message(text):
        return False
    if is_question_or_result_update(text):
        return False
    refined = refine_trade_text(text)
    target = refined or _t2s(strip_promotional_lines(text))
    if not target.strip():
        return False
    # 止盈/止损补发：勿被 is_casual 误杀（与 pending 开仓卡合并）
    peek = parse_trade_text(text)
    if peek and peek.has_tpsl and not peek.has_core:
        if is_structured_trade_message(target):
            return True
    if is_casual_chat_only(text):
        return False
    if not is_structured_trade_message(target):
        return False
    if _looks_like_trade_message_inner(target):
        return True
    peek2 = parse_trade_text(text)
    return bool(peek2 and peek2.has_core)


def has_prom_tag(text: str) -> bool:
    return bool(_PROM_TAG.search(_t2s(text or "")))


_USERNAME_IN_PARENS = re.compile(
    r"\s*[\(（]@?[A-Za-z][A-Za-z0-9_]{4,31}[\)）]"
)


def strip_username_in_parens(text: str) -> str:
    """去掉名称后的 (@username) / (username) 括号标记。"""
    if not text:
        return ""
    t = _USERNAME_IN_PARENS.sub("", text)
    t = re.sub(r"【([^】]*?)】", lambda m: f"【{m.group(1).strip()}】", t)
    t = re.sub(r"[ \t]{2,}", " ", t)
    t = re.sub(r"[ \t]+\n", "\n", t)
    return t.strip()


def format_signal_push(sig: TradeSignal, *, phase: str = "full") -> str:
    """
    phase:
      - initial: 先发信号（可无止盈止损）
      - update: 补发止盈止损
      - full: 一次发全
    格式示例：
      【币圈所长】
      ETH 做空
      入场：2505-2515
      止盈：2495, 2485, 2470, 2455
      止损：2525
      备注：15m 突破站稳
    """
    who = strip_username_in_parens(_normalize_sender_name(sig.sender) or "未知")
    if who.startswith("【") and who.endswith("】"):
        header = who
    else:
        header = f"【{who}】"

    arrow = "📈" if sig.direction == "多" else "📉" if sig.direction == "空" else ""
    dir_cn = sig.direction if sig.direction in ("多", "空") else ""
    sym_dir = f"{sig.symbol or '?'} {dir_cn}".strip()
    if arrow and sym_dir:
        sym_dir = f"{arrow} {sym_dir}"

    lines = [header]
    if sym_dir:
        lines.append(sym_dir)

    if sig.is_prom:
        lines.append("#prom")

    if sig.entry:
        lines.append(f"入场：{sig.entry}")
    elif phase == "initial" and not sig.has_tpsl:
        lines.append("入场：现价")

    if phase in ("full", "update") or sig.has_tpsl:
        if sig.take_profit:
            lines.append(f"止盈：{sig.take_profit}")
        if sig.stop_loss:
            lines.append(f"止损：{sig.stop_loss}")

    if sig.position:
        lines.append(f"仓位：{sig.position}")
    if sig.note and phase != "update":
        lines.append(f"备注：{sig.note}")

    if phase == "update":
        lines.append("（补充止盈/止损）")

    return "\n".join(lines)


def push_bypass_markers() -> list[str]:
    """正文含这些标记时跳过去重（测试），默认【周一今日测试】。"""
    raw = os.environ.get("TELEGRAM_PUSH_BYPASS_MARKERS", "【周一今日测试】")
    return [m.strip() for m in raw.replace("|", ",").split(",") if m.strip()]


def is_push_bypass_message(text: str) -> bool:
    hay = text or ""
    return any(m in hay for m in push_bypass_markers())
