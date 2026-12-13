/**
 * Seven VIP 专用 WEEX 账户（WEEX_SEVEN_*），与默认 WEEX 凭证隔离。
 * 实盘提交默认关闭：须 WEEX_SEVEN_LIVE_SUBMIT=1 且 dryRun=false 才会真下单。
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

/**
 * 显式 opt-in；默认关。WEEX_SEVEN_ENABLED=1  alone 不会触发实盘。
 * @returns {boolean}
 */
export function readWeexSevenLiveSubmitFromEnv() {
  refreshWeexSevenEnv();
  return ["1", "true", "yes", "on"].includes(
    String(process.env.WEEX_SEVEN_LIVE_SUBMIT ?? "0").toLowerCase()
  );
}

/** @returns {boolean} */
export function readWeexSevenDryRunFromEnv() {
  if (readWeexSevenLiveSubmitFromEnv()) return false;
  const raw = process.env.WEEX_SEVEN_DRY_RUN ?? process.env.WEEX_DRY_RUN ?? "1";
  return !["0", "false", "no", "off"].includes(String(raw).toLowerCase());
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
  const liveSubmit = readWeexSevenLiveSubmitFromEnv();
  return {
    enabled,
    configured,
    dryRun: readWeexSevenDryRunFromEnv(),
    liveSubmit,
  };
}