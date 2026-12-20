/**
 * 跟单 / Telegram 信号频道画像 HTTP（与 show/rank 榜单筛选一致）。
 */
import fs from "node:fs/promises";
import path from "node:path";

import {
  clampSigSourcesForAccess,
  resolveContentAccess,
} from "./community-content-access.js";
import { buildSigRankChannelProfilesReport } from "./kolvip-sig-api.js";
import { parseSigSourceFlags } from "./kolvip-sig-sources.js";
import { requireLocalRequest } from "./local-request.js";
import {
  SIGNAL_CHANNEL_REVIEWS_DIR,
  runSignalChannelMonthlyReview,
} from "./signal-channel-monthly-review.js";

const RANGE_OK = new Set(["7", "30", "180", "all"]);

/**
 * @param {import("express").Application} app
 * @param {ReturnType<typeof import("./store.js").openStore>} [cardStore]
 */
export function registerSignalChannelProfileRoutes(app, cardStore) {
  app.get("/api/signal-channel-profiles/live", async (req, res) => {
    try {
      const range = String(req.query.range ?? "30").trim();
      if (!RANGE_OK.has(range)) {
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | 180 | all" });
        return;
      }
      const access = await resolveContentAccess(req, cardStore);
      const sourcesRaw = req.query?.sources;
      const sources = clampSigSourcesForAccess(
        sourcesRaw != null && String(sourcesRaw).trim() !== ""
          ? parseSigSourceFlags(sourcesRaw)
          : { kolvip: true, copy: true, telegram: true },
        access,
      );
      const report = await buildSigRankChannelProfilesReport({ range, sources, access });
      res.json({ ok: true, report, rankAligned: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/signal-channel-profiles/review/latest", async (_req, res) => {
    try {
      const file = path.join(SIGNAL_CHANNEL_REVIEWS_DIR, "latest.json");
      const raw = await fs.readFile(file, "utf8");
      const report = JSON.parse(raw);
      res.json({ ok: true, report, path: file });
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") {
        res.status(404).json({
          ok: false,
          error: "尚无月度快照，请先运行 signal-channel:monthly-review 或点「生成月度快照」",
        });
        return;
      }
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.post(
    "/api/signal-channel-profiles/review/run",
    requireLocalRequest,
    async (req, res) => {
      try {
        const period = String(req.body?.period ?? req.query?.period ?? "").trim() || undefined;
        const { report, paths } = await runSignalChannelMonthlyReview({ period });
        res.json({ ok: true, report, paths });
      } catch (e) {
        res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
      }
    },
  );
}