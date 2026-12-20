<script setup>
import { provide } from "vue";
import { useKolvipSigMarketingFrozen } from "../composables/useKolvipSigMarketingFrozen.js";

defineOptions({ name: "KolvipSigMarketingSigProvider" });

const sig = useKolvipSigMarketingFrozen();
provide("kolvipSig", sig);
</script>

<template>
  <slot />
</template>