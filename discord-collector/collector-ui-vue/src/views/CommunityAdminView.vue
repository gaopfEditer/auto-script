<script setup>
import { computed, onMounted, ref } from "vue";
import MembershipAuthPanel from "../components/MembershipAuthPanel.vue";
import {
  ensureCommunityAdminUid,
  resetCommunityAdminPassword,
  fetchCommunityAdminAudit,
  fetchCommunityAdminMe,
  fetchCommunityAdminMembers,
  grantCommunityAdminMembership,
  setCommunityAdminRole,
} from "../lib/communityApi.js";
import { useCommunitySession } from "../composables/useCommunitySession.js";

defineOptions({ name: "CommunityAdminView" });

const { refreshMe } = useCommunitySession();

const loading = ref(true);
const forbidden = ref(false);
const error = ref("");
const query = ref("");
const members = ref([]);
const audit = ref([]);
const adminMe = ref(null);
const grantDays = ref(30);
const grantPlan = ref("vip");

const actionLabels = {
  grant_membership: "赠送会员",
  set_role: "设置角色",
  assign_uid: "分配 UID",
  reset_password: "重置密码",
};

const resetPwdResult = ref("");

async function loadAdminMe() {
  try {
    const data = await fetchCommunityAdminMe();
    adminMe.value = data.me ?? null;
    forbidden.value = false;
    return true;
  } catch (e) {
    /** @type {any} */ (e);
    if (/** @type {any} */ (e).status === 403) forbidden.value = true;
    else if (/** @type {any} */ (e).status === 401) forbidden.value = false;
    else error.value = e instanceof Error ? e.message : String(e);
    adminMe.value = null;
    return false;
  }
}

async function searchMembers() {
  error.value = "";
  try {
    const data = await fetchCommunityAdminMembers(query.value.trim(), 40);
    members.value = data.members ?? [];
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    members.value = [];
  }
}

async function loadAudit() {
  try {
    const data = await fetchCommunityAdminAudit(80, 0);
    audit.value = data.items ?? [];
  } catch {
    audit.value = [];
  }
}

async function bootstrap() {
  loading.value = true;
  error.value = "";
  const ok = await loadAdminMe();
  if (ok) {
    await Promise.all([searchMembers(), loadAudit()]);
  }
  loading.value = false;
}

async function onGrant(member) {
  error.value = "";
  try {
    await grantCommunityAdminMembership(member.id, {
      plan: grantPlan.value,
      days: Number(grantDays.value) || 30,
    });
    await Promise.all([searchMembers(), loadAudit()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/**
 * @param {Record<string, unknown>} member
 * @param {"user" | "admin"} role
 */
async function onSetRole(member, role) {
  error.value = "";
  try {
    await setCommunityAdminRole(member.id, role);
    await Promise.all([searchMembers(), loadAudit(), loadAdminMe(), refreshMe()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** @param {Record<string, unknown>} member */
/** @param {Record<string, unknown>} member */
async function onResetPassword(member) {
  if (!member.email) {
    error.value = "该用户无邮箱，不能设密码登录";
    return;
  }
  const custom = window.prompt(
    `为 @${member.handle} 设置新密码（8–128 位；留空则自动生成临时密码）`,
    "",
  );
  if (custom === null) return;
  error.value = "";
  resetPwdResult.value = "";
  try {
    const data = await resetCommunityAdminPassword(member.id, {
      password: String(custom).trim() || undefined,
    });
    resetPwdResult.value = `已重置 @${member.handle} 密码：${data.temporaryPassword}（今日剩余 ${data.resetsRemainingToday} 次额度；请告知用户后勿泄露）`;
    await loadAudit();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

/** @param {Record<string, unknown>} member */
async function onEnsureUid(member) {
  error.value = "";
  try {
    await ensureCommunityAdminUid(member.id);
    await Promise.all([searchMembers(), loadAudit()]);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

async function onLoggedIn() {
  await refreshMe();
  await bootstrap();
}

const showTable = computed(() => !loading.value && !forbidden.value && adminMe.value);

onMounted(() => {
  void bootstrap();
});
</script>

<template>
  <div class="ca-page">
    <div class="ca-wrap">
      <header class="ca-head">
        <h1>用户管理</h1>
        <p class="ca-sub">搜索 UID / 用户名 / 邮箱，赠送会员、设置管理员；操作写入审计日志。</p>
      </header>

      <MembershipAuthPanel @logged-in="onLoggedIn" @logged-out="onLoggedIn" />

      <p v-if="loading" class="ca-muted">加载中…</p>
      <p v-else-if="forbidden" class="ca-warn">需要管理员权限。请用管理员账号登录，或在 `.env` 配置 `COMMUNITY_ADMIN_EMAILS` 后重启 collect:ui。</p>
      <p v-else-if="!adminMe" class="ca-muted">请先登录社区账号。</p>

      <template v-if="showTable">
        <section class="ca-toolbar">
          <input
            v-model="query"
            type="search"
            class="ca-input"
            placeholder="UID、数字 ID、@handle、昵称或邮箱"
            @keydown.enter="searchMembers"
          />
          <button type="button" class="ca-btn" @click="searchMembers">搜索</button>
          <label class="ca-inline">
            方案
            <input v-model="grantPlan" class="ca-input sm" />
          </label>
          <label class="ca-inline">
            天数
            <input v-model.number="grantDays" type="number" min="1" max="3650" class="ca-input sm" />
          </label>
        </section>

        <p v-if="error" class="ca-err">{{ error }}</p>
        <p v-if="resetPwdResult" class="ca-warn">{{ resetPwdResult }}</p>

        <div class="ca-table-wrap">
          <table class="ca-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>UID</th>
                <th>用户</th>
                <th>邮箱</th>
                <th>角色</th>
                <th>会员</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in members" :key="m.id">
                <td>{{ m.id }}</td>
                <td>
                  <code v-if="m.memberUid">{{ m.memberUid }}</code>
                  <button v-else type="button" class="ca-link" @click="onEnsureUid(m)">生成</button>
                </td>
                <td>
                  <div>{{ m.displayName }}</div>
                  <div class="ca-muted">@{{ m.handle }}</div>
                </td>
                <td class="ca-muted">{{ m.email || "—" }}</td>
                <td>{{ m.role || "user" }}</td>
                <td>
                  <span v-if="m.membershipActive" class="ca-ok">有效</span>
                  <span v-else class="ca-muted">未开通</span>
                  <div v-if="m.membershipExpiresAt" class="ca-muted tiny">{{ m.membershipExpiresAt }}</div>
                </td>
                <td class="ca-acts">
                  <button
                    v-if="m.email"
                    type="button"
                    class="ca-btn sm ghost"
                    title="全站每日最多 5 次，写入审计"
                    @click="onResetPassword(m)"
                  >
                    重置密码
                  </button>
                  <button type="button" class="ca-btn sm" @click="onGrant(m)">赠送</button>
                  <button
                    v-if="(m.role || 'user') !== 'admin'"
                    type="button"
                    class="ca-btn sm ghost"
                    @click="onSetRole(m, 'admin')"
                  >
                    设为管理员
                  </button>
                  <button
                    v-else-if="m.id !== adminMe?.id"
                    type="button"
                    class="ca-btn sm ghost"
                    @click="onSetRole(m, 'user')"
                  >
                    取消管理员
                  </button>
                </td>
              </tr>
              <tr v-if="!members.length">
                <td colspan="7" class="ca-muted">无结果，试试留空搜索查看最近用户。</td>
              </tr>
            </tbody>
          </table>
        </div>

        <section class="ca-audit">
          <h2>操作日志</h2>
          <ul v-if="audit.length" class="ca-audit-list">
            <li v-for="row in audit" :key="row.id">
              <span class="ca-muted">{{ row.createdAt }}</span>
              <strong>{{ actionLabels[row.action] || row.action }}</strong>
              · {{ row.adminDisplayName || row.adminHandle || row.adminMemberId }}
              → {{ row.targetDisplayName || row.targetHandle || row.targetMemberId || "—" }}
              <span v-if="row.clientIp" class="ca-muted">({{ row.clientIp }})</span>
            </li>
          </ul>
          <p v-else class="ca-muted">暂无审计记录。</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ca-page {
  padding: 1.25rem 1rem 3rem;
  color: var(--text, #e8e6e3);
}
.ca-wrap {
  max-width: 1100px;
  margin: 0 auto;
}
.ca-head h1 {
  font-size: 1.35rem;
  margin: 0 0 0.35rem;
}
.ca-sub {
  margin: 0 0 1rem;
  color: var(--muted, #9a958c);
  font-size: 0.92rem;
}
.ca-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  margin: 1rem 0;
}
.ca-input {
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(0, 0, 0, 0.25);
  color: inherit;
  padding: 0.45rem 0.65rem;
  border-radius: 8px;
  min-width: 220px;
}
.ca-input.sm {
  min-width: 4.5rem;
  width: 5rem;
}
.ca-inline {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.85rem;
  color: var(--muted, #9a958c);
}
.ca-btn {
  border: none;
  background: #c9a227;
  color: #1a1508;
  font-weight: 600;
  padding: 0.45rem 0.85rem;
  border-radius: 8px;
  cursor: pointer;
}
.ca-btn.sm {
  font-size: 0.8rem;
  padding: 0.3rem 0.55rem;
}
.ca-btn.ghost {
  background: transparent;
  border: 1px solid rgba(255, 255, 255, 0.2);
  color: inherit;
}
.ca-link {
  background: none;
  border: none;
  color: #e8c547;
  cursor: pointer;
  text-decoration: underline;
  font-size: inherit;
}
.ca-table-wrap {
  overflow-x: auto;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
}
.ca-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88rem;
}
.ca-table th,
.ca-table td {
  padding: 0.55rem 0.65rem;
  text-align: left;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.ca-table th {
  font-size: 0.78rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted, #9a958c);
}
.ca-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.ca-muted {
  color: var(--muted, #9a958c);
}
.ca-muted.tiny {
  font-size: 0.75rem;
}
.ca-ok {
  color: #6fcf97;
}
.ca-warn {
  color: #f2c94c;
  margin: 1rem 0;
}
.ca-err {
  color: #ff8a8a;
  margin: 0.5rem 0;
}
.ca-audit {
  margin-top: 2rem;
}
.ca-audit h2 {
  font-size: 1rem;
  margin-bottom: 0.75rem;
}
.ca-audit-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  font-size: 0.86rem;
}
</style>