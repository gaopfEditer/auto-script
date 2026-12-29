/**
 * Local：整点背离信号看板 API（读写 ~/.grokbot/hourly-divergence/signals.json）。
 */
import { requireLocalRequest } from "./local-request.js";
import {
  listSignalRecords,
  readSignalsFile,
  writeSignalsFile,
} from "./hourly-divergence-signals-store.js";

/**
 * @param {import("express").Express} app
 * @param {{ signalsPath: string }} deps
 */
export function registerHourlyDivergenceSignalsRoutes(app, { signalsPath }) {
  const path = String(signalsPath || "").trim();

  app.get("/api/local/hourly-divergence-signals", requireLocalRequest, async (req, res) => {
    try {
      const file = await readSignalsFile(path);
      const rows = listSignalRecords(file.records ?? {}, {
        limit: req.query.limit,
        symbol: req.query.symbol,
        interval: req.query.interval,
        pushed: req.query.pushed,
        lifecycle: req.query.lifecycle,
      });
      res.json({
        ok: true,
        path,
        count: rows.length,
        signals: rows,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err?.message ?? err) });
    }
  });

  app.patch("/api/local/hourly-divergence-signals/:key", requireLocalRequest, async (req, res) => {
    try {
      const key = decodeURIComponent(String(req.params.key ?? "").trim());
      if (!key) {
        res.status(400).json({ ok: false, error: "缺少 key" });
        return;
      }
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const file = await readSignalsFile(path);
      const records = file.records ?? {};
      const prev = records[key];
      if (!prev || typeof prev !== "object") {
        res.status(404).json({ ok: false, error: "信号不存在" });
        return;
      }
      const next = { ...prev };
      if ("note" in body) {
        const n = body.note == null ? "" : String(body.note);
        next.note = n.trim() ? n.trim() : null;
      }
      if ("screenshot_path" in body) {
        const s = body.screenshot_path == null ? "" : String(body.screenshot_path);
        next.screenshot_path = s.trim() ? s.trim() : null;
      }
      if ("pushed" in body) {
        next.pushed = Boolean(body.pushed);
        if (next.pushed && body.pushed_at_bj) {
          next.pushed_at_bj = String(body.pushed_at_bj);
        } else if (!next.pushed) {
          next.pushed_at_bj = null;
        }
      }
      next.updated_at_ms = Date.now();
      records[key] = next;
      await writeSignalsFile(path, { ...file, records });
      res.json({ ok: true, signal: next });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err?.message ?? err) });
    }
  });

  app.delete("/api/local/hourly-divergence-signals/:key", requireLocalRequest, async (req, res) => {
    try {
      const key = decodeURIComponent(String(req.params.key ?? "").trim());
      const file = await readSignalsFile(path);
      const records = { ...(file.records ?? {}) };
      if (!records[key]) {
        res.status(404).json({ ok: false, error: "信号不存在" });
        return;
      }
      delete records[key];
      await writeSignalsFile(path, { ...file, records });
      res.json({ ok: true, deleted: key });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err?.message ?? err) });
    }
  });
}