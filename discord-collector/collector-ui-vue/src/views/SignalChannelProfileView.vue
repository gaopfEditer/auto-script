<script setup>
import { onMounted } from "vue";
import { useRouter } from "vue-router";

defineOptions({ name: "SignalChannelProfileView" });

const router = useRouter();

onMounted(() => {
  void router.replace({ name: "show-rank" });
});
</script>

<template>
  <p class="scp-redirect">正在打开 Show 博主胜率…</p>
</template>

<style scoped>
.scp-redirect {
  padding: 2rem 1.5rem;
  color: #949ba4;
}
</style>