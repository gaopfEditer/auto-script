/**
 * Seven VIP 专用 WEEX 账户（WEEX_SEVEN_*），与默认 WEEX 凭证隔离。
 * WEEX_SEVEN_ENABLED=1 且凭证齐全 → 实盘；缺失或为 0 → 仅 dry-run。
 */
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const _envPath = path.join(_dir, "..", ".env");

export function refreshWeexSevenEnv() {
  dotenv.config({ path: _envPath, override: true });
}

/** @returns {boolean} */
export function readWeexSevenEnabledFromEnv() {
  refreshWeexSevenEnv();
  return !["0", "false", "no", "off"].includes(String(process.env.WEEX_SEVEN_ENABLED ?? "0").toLowerCase());
}

/** @returns {boolean} 与 ENABLED 同义（保留兼容旧变量名） */
export function readWeexSevenLiveSubmitFromEnv() {
  return readWeexSevenEnabledFromEnv();
}

/** @returns {boolean} true = 不下实盘（ENABLED=0 或 WEEX_SEVEN_DRY_RUN=1） */
export function readWeexSevenDryRunFromEnv() {
  refreshWeexSevenEnv();
  if (!readWeexSevenEnabledFromEnv()) return true;
  const dry = String(process.env.WEEX_SEVEN_DRY_RUN ?? "0").toLowerCase();
  return ["1", "true", "yes", "on"].includes(dry);
}

/** @returns {boolean} 实盘提交：ENABLED=1、凭证齐全、且未强制 DRY_RUN */
export function readWeexSevenLiveFromEnv() {
  return readWeexSevenEnabledFromEnv() && Boolean(weexSevenCredentials()) && !readWeexSevenDryRunFromEnv();
}

/**
 * @returns {{ apiKey: string; apiSecret: string; passphrase: string; baseUrl: string; timeoutMs: number } | null}
 */
export function weexSevenCredentials() {
  refreshWeexSevenEnv();
  const apiKey = String(process.env.WEEX_SEVEN_API_KEY ?? "").trim();
  const apiSecret = String(process.env.WEEX_SEVEN_API_SECRET ?? "").trim();
  const passphrase = String(process.env.WEEX_SEVEN_PASSPHRASE ?? "").trim();
  if (!apiKey || !apiSecret || !passphrase) return null;
  return {
    apiKey,
    apiSecret,
    passphrase,
    baseUrl: String(process.env.WEEX_SEVEN_BASE_URL ?? process.env.WEEX_BASE_URL ?? "https://api-contract.weex.com").trim(),
    timeoutMs: Number(process.env.WEEX_SEVEN_REQUEST_TIMEOUT_MS ?? process.env.WEEX_REQUEST_TIMEOUT_MS ?? 15_000),
  };
}

/** @returns {{ enabled: boolean; configured: boolean; dryRun: boolean; liveSubmit: boolean }} */
export function getWeexSevenStatus() {
  const configured = Boolean(weexSevenCredentials());
  const enabled = readWeexSevenEnabledFromEnv();
  return {
    enabled,
    configured,
    dryRun: !configured || readWeexSevenDryRunFromEnv(),
    liveSubmit: readWeexSevenLiveFromEnv(),
  };
}