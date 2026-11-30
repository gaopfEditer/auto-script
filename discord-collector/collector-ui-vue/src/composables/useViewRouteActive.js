import { onActivated, onDeactivated, onMounted, ref } from "vue";

/**
 * 路由视图是否在用户当前可见（含 KeepAlive 下的 activated 状态）。
 * 用于暂停后台 tab 的 WS 批处理、轮询与 DOM 刷新，减轻长时间挂机后切 tab 卡顿。
 */
export function useViewRouteActive() {
  const active = ref(true);
  onMounted(() => {
    active.value = true;
  });
  onActivated(() => {
    active.value = true;
  });
  onDeactivated(() => {
    active.value = false;
  });
  return active;
}