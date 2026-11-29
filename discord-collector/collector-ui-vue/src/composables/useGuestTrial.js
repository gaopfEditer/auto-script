import { computed, onMounted, ref } from "vue";
import { ensureGuestTrialStartMs, GUEST_TRIAL_LS_KEY } from "../lib/httpAccessHeaders.js";

const trialMinutes = ref(30);
const tier = ref("limited");
const trialEndsAt = ref(/** @type {number | null} */ (null));

async function refreshContentAccess() {
  try {
    const start = ensureGuestTrialStartMs();
    const headers = { Accept: "application/json" };
    if (start) headers["X-Guest-Trial-Start"] = String(start);
    const res = await fetch("/api/community/content-access", { headers, cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (data.ok !== false) {
      tier.value = String(data.tier || "limited");
      trialMinutes.value = Number(data.trialMinutes) || 0;
      trialEndsAt.value = data.trialEndsAt != null ? Number(data.trialEndsAt) : null;
    }
  } catch {
    /* ignore */
  }
}

/** @param {number} [now] */
export function clientTrialActive(now = Date.now()) {
  if (tier.value === "vip" || tier.value === "trial") return true;
  const start = ensureGuestTrialStartMs();
  const mins = trialMinutes.value;
  if (!start || !mins) return false;
  return now - start <= mins * 60 * 1000;
}

export function useGuestTrial() {
  onMounted(() => {
    ensureGuestTrialStartMs();
    void refreshContentAccess();
  });

  const trialActive = computed(() => tier.value === "trial" || clientTrialActive());
  const accessTier = computed(() => tier.value);
  const limitedMode = computed(() => !trialActive.value && tier.value === "limited");

  return {
    trialActive,
    accessTier,
    limitedMode,
    trialEndsAt,
    trialMinutes,
    refreshContentAccess,
    resetTrialForDev() {
      try {
        localStorage.removeItem(GUEST_TRIAL_LS_KEY);
      } catch {
        /* ignore */
      }
      ensureGuestTrialStartMs();
      void refreshContentAccess();
    },
  };
}