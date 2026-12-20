<script setup>
import { useDeployLoginGate } from "../composables/useDeployLoginGate.js";
import KolvipSigBloggerDetailPanel from "./KolvipSigBloggerDetailPanel.vue";
import KolvipSigMarketingSigProvider from "./KolvipSigMarketingSigProvider.vue";

defineOptions({ name: "KolvipSigBloggerDetailPane" });

const { channelLabel } = defineProps({
  channelLabel: { type: String, default: "" },
});

const { detailLocked: deployDetailLocked } = useDeployLoginGate();
</script>

<template>
  <aside v-if="deployDetailLocked" class="deploy-detail-marketing-wrap">
    <KolvipSigMarketingSigProvider>
      <KolvipSigBloggerDetailPanel preview-mode channel-label="实时带单" />
    </KolvipSigMarketingSigProvider>
  </aside>
  <KolvipSigBloggerDetailPanel v-else :channel-label="channelLabel" />
</template>

<style scoped>
.deploy-detail-marketing-wrap {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: #1e1f22;
  border-left: 1px solid #111214;
}
.deploy-detail-marketing-wrap :deep(.kolvip-sig-detail-panel) {
  flex: 1;
  min-height: 0;
  height: 100%;
}
</style>