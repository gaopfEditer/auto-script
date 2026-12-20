/**
 * WEEX 合约域名常被本地 DNS 污染；经 DoH 解析到 CloudFront 再直连（TLS SNI 仍为原主机名）。
 */
import dns from "node:dns";

/** @type {Map<string, { ips: string[]; expiresAt: number }>} */
const cache = new Map();

const DEFAULT_WEEX_API_HOST = "api-contract.weex.com";
const DOH_URL = (process.env.WEEX_DOH_URL ?? "https://dns.google/resolve").trim();

function envTruthy(v, defaultVal) {
  if (v == null || v === "") return defaultVal;
  const s = String(v).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(s)) return false;
  return true;
}

/** @returns {boolean} */
export function weexDohEnabled() {
  return envTruthy(process.env.WEEX_DOH, true);
}

/** @param {string} name */
function isWeexApiHost(name) {
  const h = name.toLowerCase();
  if (h === DEFAULT_WEEX_API_HOST) return true;
  try {
    const base = new URL(process.env.WEEX_BASE_URL ?? `https://${DEFAULT_WEEX_API_HOST}`);
    return h === base.hostname.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * @param {string} qname
 * @param {number} type A=1, CNAME=5
 * @returns {Promise<string[]>}
 */
async function dohQuery(qname, type) {
  const url = `${DOH_URL}?name=${encodeURIComponent(qname)}&type=${type}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) throw new Error(`DoH HTTP ${res.status}`);
  const json = await res.json();
  const answers = Array.isArray(json?.Answer) ? json.Answer : [];
  return answers.map((a) => String(a.data ?? "").replace(/\.$/, "")).filter(Boolean);
}

/**
 * @param {string} [hostname]
 * @returns {Promise<string[]>}
 */
export async function resolveWeexApiIpv4(hostname = DEFAULT_WEEX_API_HOST) {
  const host = hostname.trim().toLowerCase();
  const hit = cache.get(host);
  if (hit && Date.now() < hit.expiresAt && hit.ips.length) return hit.ips;

  let names = [host];
  const cnames = await dohQuery(host, 5);
  const cf = cnames.find((n) => n.includes("cloudfront.net"));
  if (cf) names = [cf];

  const ips = [];
  for (const name of names) {
    const a = await dohQuery(name, 1);
    for (const ip of a) {
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ips.includes(ip)) ips.push(ip);
    }
  }
  if (!ips.length) throw new Error(`WEEX DoH: no A record for ${host}`);

  cache.set(host, { ips, expiresAt: Date.now() + 55_000 });
  return ips;
}

let prefetchChain = Promise.resolve();

/** @param {string} [hostname] */
export function prefetchWeexDns(hostname) {
  if (!weexDohEnabled()) return prefetchChain;
  prefetchChain = prefetchChain
    .then(() => resolveWeexApiIpv4(hostname))
    .catch(() => {});
  return prefetchChain;
}

/** @param {string} hostname */
function pickCachedIp(hostname) {
  const hit = cache.get(hostname.trim().toLowerCase());
  return hit?.ips?.[0] ?? null;
}

/**
 * undici `connect.lookup`：对 WEEX API 主机返回 DoH 缓存 IP。
 * @param {string} hostname
 */
export function createWeexConnectLookup(hostname = DEFAULT_WEEX_API_HOST) {
  const hostKey = hostname.trim().toLowerCase();
  if (weexDohEnabled()) prefetchWeexDns(hostKey);

  return (/** @type {string} */ hn, /** @type {dns.LookupOneOptions | dns.LookupAllOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void)} */ options, /** @type {((err: NodeJS.ErrnoException | null, address: string, family: number) => void) | undefined} */ callback) => {
    let cb = callback;
    let opts = options;
    if (typeof opts === "function") {
      cb = opts;
      opts = {};
    }
    if (!cb) return;

    if (isWeexApiHost(hn)) {
      const ip = pickCachedIp(hostKey) ?? pickCachedIp(hn);
      if (ip) {
        if (opts && typeof opts === "object" && "all" in opts && opts.all) {
          cb(null, [{ address: ip, family: 4 }]);
          return;
        }
        cb(null, ip, 4);
        return;
      }
      void resolveWeexApiIpv4(hn)
        .then((ips) => {
          const addr = ips[0];
          if (opts && typeof opts === "object" && "all" in opts && opts.all) cb(null, [{ address: addr, family: 4 }]);
          else cb(null, addr, 4);
        })
        .catch((err) => cb(/** @type {NodeJS.ErrnoException} */ (err)));
      return;
    }

    dns.lookup(hn, /** @type {dns.LookupOneOptions} */ (opts), cb);
  };
}