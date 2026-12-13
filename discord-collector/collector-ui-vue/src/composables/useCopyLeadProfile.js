import { ref } from "vue";
import { fetchCopyLeadProfile } from "../lib/copyLeadProfileApi.js";

/** @type {Map<string, Promise<Record<string, unknown>|null>>} */
const inflight = new Map();

/**
 * @param {string} name
 * @param {string} range
 */
function cacheKey(name, range) {
  return `${range}::${name}`;
}

/**
 * @param {string} name
 * @param {'7'|'30'|'all'} range
 */
export function useCopyLeadProfile(name, range) {
  const profile = ref(/** @type {Record<string, unknown>|null} */ (null));
  const loading = ref(false);
  const error = ref("");

  function current(v) {
    return typeof v === "function" ? v() : v;
  }

  async function load(force = false) {
    const n = String(current(name) ?? "").trim();
    const r = current(range);
    if (!n) {
      profile.value = null;
      return;
    }
    const key = cacheKey(n, r);
    loading.value = true;
    error.value = "";
    try {
      if (!force && inflight.has(key)) {
        profile.value = await inflight.get(key);
        return;
      }
      const p = fetchCopyLeadProfile(n, r)
        .then((j) => {
          if (!j?.ok) throw new Error(j?.error || "加载失败");
          return j.profile || null;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, p);
      profile.value = await p;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      profile.value = null;
    } finally {
      loading.value = false;
    }
  }

  function clear() {
    profile.value = null;
    error.value = "";
    loading.value = false;
  }

  return { profile, loading, error, load, clear };
}