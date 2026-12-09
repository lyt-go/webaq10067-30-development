<template>
  <section class="review-panel" data-testid="review-panel" :data-context="moduleKey">
    <header class="rp-head">
      <div>
        <h3>独立发布依赖检索与发布依赖复查</h3>
        <p class="rp-sub">
          不再用捆包表名称模糊匹配入口：按实际发布资源读取本次引用入口的真实模块图，区分首开共用与点击后剖面请求；
          定位结果自动同步到「拆包分片 · 待复查清单」。
        </p>
      </div>
    </header>

    <div v-if="banner" class="rp-banner" :class="banner.kind" data-testid="review-banner">{{ banner.text }}</div>

    <!-- 独立发布依赖检索 -->
    <div class="rp-card" data-testid="retrieve-form">
      <div class="rp-form-grid">
        <label class="rp-field rp-grow">
          <span>本次引用入口（摇树入口模块 / 发布路径 / URL）</span>
          <input
            v-model="entryInput"
            class="rp-input"
            data-testid="retrieve-entry"
            placeholder="如 src/pages/Product.ts、desk.js、/pub/v1/atlas.js"
            @keyup.enter="runRetrieval"
          />
        </label>
        <label class="rp-field">
          <span>发布来源</span>
          <select v-model="sourceMode" class="rp-input" data-testid="retrieve-source">
            <option value="registry">内置两版发布登记（1.2.1 / 1.3.0）</option>
            <option value="live">实时 HTTP 发布地址（no-store 实际抓取）</option>
          </select>
        </label>
        <label v-if="sourceMode === 'live'" class="rp-field">
          <span>发布根地址（留空=当前站点）</span>
          <input v-model="baseUrl" class="rp-input" data-testid="retrieve-base" placeholder="/pub/v2 或 http://127.0.0.1:5173" />
        </label>
        <label class="rp-check">
          <input type="checkbox" v-model="captureContent" data-testid="retrieve-capture" />
          <span>抓取并留存内容，作为旧依赖的可核对来源</span>
        </label>
        <label v-if="sourceMode === 'registry'" class="rp-check">
          <input type="checkbox" v-model="attachPages" data-testid="retrieve-pages" />
          <span>附带禁用缓存打开两页的请求观测</span>
        </label>
        <button class="btn primary rp-run" type="button" data-testid="retrieve-run" :disabled="busy === 'retrieve'" @click="runRetrieval">
          {{ busy === 'retrieve' ? '检索中…' : '执行独立发布依赖检索' }}
        </button>
      </div>
      <div v-if="moduleKey === 'tree'" class="rp-quick">
        <span class="rp-muted">摇树记录快捷入口：</span>
        <button
          v-for="row in treeRows"
          :key="String(row.id)"
          class="link"
          type="button"
          :data-testid="`tree-retrieve-${row.id}`"
          @click="quickTreeRetrieve(row)"
        >
          {{ String(row['入口模块'] ?? '') }}（{{ String(row['登记编号'] ?? row.id) }}）
        </button>
      </div>
      <p v-if="retrieveError" class="rp-error" data-testid="retrieve-error">{{ retrieveError }}</p>
    </div>

    <!-- 检索结果 -->
    <div v-if="activeRecord" class="rp-card" data-testid="retrieval-result" :data-result-id="activeRecord.retrieval.resultId">
      <div class="rp-result-head">
        <h4>
          检索结果 {{ activeRecord.retrieval.resultId }}
          <span class="rp-rev">第 {{ activeRecord.retrieval.revision }} 版</span>
          <span class="rp-mode">{{ modeLabel(activeRecord.retrieval.mode) }}</span>
        </h4>
        <p class="rp-meta">
          入口「{{ activeRecord.retrieval.entry.entryModule }}」实际解析为
          <code>{{ activeRecord.retrieval.entry.resolvedUrl || '—' }}</code>
          <template v-if="activeRecord.retrieval.entry.releaseId"> · 发布 {{ activeRecord.retrieval.entry.releaseId }}</template>
        </p>
      </div>

      <div class="rp-shared-box" data-testid="shared-first-open">
        <div class="rp-shared-line">
          <strong>首开共同使用（按两页禁缓存观测计算）：</strong>
          <template v-if="activeRecord.retrieval.sharedFirstOpen.length">
            <span
              v-for="shared in activeRecord.retrieval.sharedFirstOpen"
              :key="shared.key"
              class="rp-tag shared"
              :data-testid="`shared-script-${shared.name}`"
            >
              {{ shared.name }}（{{ shared.pageNames.join(' × ') }}）
            </span>
          </template>
          <span v-else class="rp-muted">本次结果中没有跨页首开共用脚本</span>
        </div>
        <div class="rp-click-line" data-testid="click-only-scripts">
          <strong>点击后的剖面请求（不得当作首开共用）：</strong>
          <span v-if="activeRecord.retrieval.clickOnly.length" class="rp-tag click">{{ activeRecord.retrieval.clickOnly.join('、') }}</span>
          <span v-else class="rp-muted">无</span>
        </div>
        <p v-if="activeRecord.retrieval.warnings.length" class="rp-warn-text">
          <span v-for="(warning, i) in activeRecord.retrieval.warnings" :key="i">⚠ {{ warning }}；</span>
        </p>
      </div>

      <div class="table-scroll">
        <table class="data-table rp-dep-table">
          <thead>
            <tr>
              <th>选</th>
              <th>脚本 / 发布内路径</th>
              <th>发布版本</th>
              <th>加载阶段</th>
              <th>首开共用</th>
              <th>可核对来源</th>
              <th>内容指纹</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(dep, index) in activeDeps"
              :key="dep.depId"
              :data-testid="`dep-row-${index}`"
              :data-dep-id="dep.depId"
              :data-phase="dep.loadPhase"
            >
              <td>
                <input
                  type="checkbox"
                  :checked="Boolean(selectedMap[dep.depId])"
                  :data-testid="`dep-select-${dep.depId}`"
                  @change="toggleDep(dep.depId, ($event.target as HTMLInputElement).checked)"
                />
              </td>
              <td>
                <div class="rp-script-name">{{ dep.name }}</div>
                <code class="rp-path">{{ dep.scriptPath }}</code>
                <div v-if="dep.trigger" class="rp-meta">触发：{{ dep.trigger }}</div>
                <div v-if="dep.sameNamePeers.length" class="rp-warn-text" data-testid="same-name-peer-warning">
                  其他发布存在同名脚本（{{ dep.sameNamePeers.length }} 个身份），同名不等于同一资源，不能互相替代
                </div>
                <div v-for="(warning, i) in dep.warnings" :key="i" class="rp-warn-text">⚠ {{ warning }}</div>
              </td>
              <td>{{ dep.releaseVersion || dep.releaseId }}</td>
              <td>
                <span class="rp-phase" :class="phaseClass(dep.loadPhase)" :data-testid="`dep-phase-${dep.depId}`">
                  {{ phaseLabel(dep.loadPhase) }}
                </span>
              </td>
              <td>
                <span v-if="dep.firstOpenShared" class="rp-tag shared" data-testid="dep-shared-yes">首开共用</span>
                <span v-else class="rp-muted">—</span>
              </td>
              <td>
                <span :class="dep.obtained ? 'rp-ok' : 'rp-bad'" :data-testid="`dep-obtained-${dep.depId}`">
                  {{ dep.obtained && dep.sha256 ? '已取得并留存' : '仅定位，未取得' }}
                </span>
              </td>
              <td><code class="rp-hash">{{ dep.sha256 ? dep.sha256.slice(0, 16) : '—' }}</code></td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="rp-action-bar">
        <button class="btn" type="button" data-testid="sync-checklist" :disabled="busy === 'sync'" @click="syncNow">
          {{ busy === 'sync' ? '同步中…' : '定位结果同步到拆包分片待复查清单' }}
        </button>
        <label class="rp-engineer">
          复查工程师
          <input v-model="engineer" class="rp-input rp-engineer-input" data-testid="review-engineer" />
        </label>
        <button
          class="btn primary"
          type="button"
          data-testid="submit-review"
          :disabled="!selectedCount || busy === 'submit'"
          @click="submitReview"
        >
          {{ busy === 'submit' ? '提交中…' : `提交已选依赖复查（已选 ${selectedCount} 项）` }}
        </button>
      </div>
    </div>

    <!-- 拆包分片待复查清单 -->
    <div class="rp-card" data-testid="checklist-panel">
      <h3>拆包分片 · 待复查清单 <span class="rp-count-badge" data-testid="checklist-count">{{ checklist.length }}</span></h3>
      <p class="rp-sub">检索定位到的脚本分片在此清单内待复查；提交复查后关联到原申请。</p>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>清单号</th>
              <th>脚本 / 分片</th>
              <th>所属发布</th>
              <th>加载阶段</th>
              <th>首开共用</th>
              <th>来源指纹</th>
              <th>清单状态</th>
              <th>关联原复查</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in checklist"
              :key="item.checklistId"
              :data-testid="`checklist-item-${item.checklistId}`"
              :data-status="item.status"
            >
              <td>{{ item.checklistId }}</td>
              <td>
                <strong>{{ item.scriptName }}</strong>
                <br />
                <code class="rp-path">{{ item.scriptPath }}</code>
              </td>
              <td>{{ item.releaseVersion }}<br /><span class="rp-muted">{{ item.releaseId }}</span></td>
              <td><span class="rp-phase" :class="phaseClass(item.loadPhase)">{{ phaseLabel(item.loadPhase) }}</span></td>
              <td>
                <span v-if="item.firstOpenShared" class="rp-tag shared">是</span>
                <span v-else class="rp-muted">否</span>
              </td>
              <td><code class="rp-hash">{{ item.contentHash ? item.contentHash.slice(0, 12) : '无' }}</code></td>
              <td>
                <span class="rp-status" :class="checklistStatusClass(item.status)" :data-testid="`checklist-status-${item.checklistId}`">{{ item.status }}</span>
              </td>
              <td>
                <button
                  v-if="item.applicationId"
                  class="link"
                  type="button"
                  :data-testid="`open-application-${item.applicationId}`"
                  @click="openApp(item.applicationId)"
                >
                  {{ item.applicationId }}
                </button>
                <span v-else class="rp-muted">待提交</span>
              </td>
            </tr>
            <tr v-if="!checklist.length">
              <td colspan="8" class="empty-state">待复查清单为空：执行一次「独立发布依赖检索」，定位结果会自动同步到这里。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 复查申请（原申请） -->
    <div class="rp-card" data-testid="application-list">
      <h3>复查申请（原申请）</h3>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>申请号</th>
              <th>标题</th>
              <th>工程师</th>
              <th>依据检索结果</th>
              <th>涉及发布</th>
              <th>状态</th>
              <th>办理</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="app in applications" :key="app.applicationId" :data-testid="`application-${app.applicationId}`" :data-status="app.status">
              <td><code>{{ app.applicationId }}</code></td>
              <td>{{ app.title }}</td>
              <td>{{ app.applicant }}</td>
              <td>{{ app.sourceResultId }}（第 {{ app.sourceResultRevision }} 版）</td>
              <td>{{ app.releaseIds.join('、') }}</td>
              <td><span class="rp-status" :class="appStatusClass(app.status)" :data-testid="`application-status-${app.applicationId}`">{{ app.status }}</span></td>
              <td class="row-actions">
                <button class="link" type="button" :data-testid="`open-application-${app.applicationId}`" @click="openApp(app.applicationId)">打开原复查</button>
                <button
                  class="link"
                  type="button"
                  :data-testid="`accept-list-${app.applicationId}`"
                  :disabled="app.status === '验收通过'"
                  @click="acceptApp(app)"
                >
                  按下验收
                </button>
              </td>
            </tr>
            <tr v-if="!applications.length">
              <td colspan="7" class="empty-state">还没有复查申请：在上方检索结果中勾选依赖并提交。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 发布 / 清理 / 观测 场景操作 -->
    <details class="rp-card rp-scenario" data-testid="scenario-ops">
      <summary>发布与清理场景操作（两个发布、旧分片清理、图册观测导入、数据重置）</summary>
      <div class="rp-release-grid">
        <article v-for="rel in releases" :key="rel.releaseId" class="rp-release" :data-testid="`release-card-${rel.releaseId}`">
          <h4>
            {{ rel.version }} · {{ rel.releaseId }}
            <span :class="rel.cleaned ? 'rp-bad' : 'rp-ok'" :data-testid="`release-state-${rel.releaseId}`">
              {{ rel.cleaned ? `旧分片已清理${rel.cleanedBy ? `（${rel.cleanedBy}）` : ''}` : '发布可读' }}
            </span>
          </h4>
          <p class="rp-meta">发布时间 {{ rel.publishedAt }} ｜ 根地址 <code>{{ rel.baseUrl }}</code></p>
          <ul class="rp-script-list">
            <li v-for="script in rel.scripts" :key="script.path">
              {{ script.name }} <code>{{ script.path }}</code>
              <span class="rp-phase" :class="phaseClass(script.phase ?? 'unknown')">{{ phaseLabel(script.phase ?? 'unknown') }}</span>
              <span v-if="script.cleaned" class="rp-bad">已清理</span>
            </li>
          </ul>
          <button
            class="btn"
            type="button"
            :data-testid="`cleanup-release-${rel.releaseId}`"
            :disabled="rel.cleaned || busy === 'cleanup'"
            @click="cleanupRelease(rel.releaseId)"
          >
            清理该发布旧分片
          </button>
        </article>
      </div>
      <div class="rp-action-bar">
        <button class="btn" type="button" data-testid="import-desk-observations" @click="importDeskObservations">
          导入生产图册页实际观测
        </button>
        <button class="btn ghost" type="button" data-testid="reset-review-store" @click="resetAll">重置复查场景数据</button>
        <span class="rp-meta">自动化驱动：<code>window.__PERF_DESK_REVIEW__</code> 提供 retrieve / submitApplication / acceptApplication / reconfirmBinding / cleanupRelease。</span>
      </div>
    </details>

    <!-- 原复查详情 / 验收 -->
    <div v-if="detailApp" class="modal-backdrop" data-testid="review-detail-modal" @click.self="closeDetail">
      <div class="modal rp-modal" role="dialog" aria-label="原复查详情">
        <h3 data-testid="detail-title">
          原复查 {{ detailApp.applicationId }}
          <span class="rp-status" :class="appStatusClass(detailApp.status)" data-testid="detail-app-status">{{ detailApp.status }}</span>
        </h3>
        <p class="rp-meta">{{ detailApp.title }} ｜ 工程师 {{ detailApp.applicant }} ｜ 提交于 {{ formatTime(detailApp.createdAt) }}</p>
        <p class="rp-meta">
          依据检索结果 <code>{{ detailApp.sourceResultId }}</code>（第 {{ detailApp.sourceResultRevision }} 版），入口
          <code>{{ detailApp.sourceEntryModule }}</code>；涉及发布 {{ detailApp.releaseIds.join('、') }}；申请 revision {{ detailApp.revision }}
        </p>

        <div
          v-for="binding in detailApp.bindings"
          :key="binding.bindingId"
          class="rp-binding"
          :data-testid="`binding-${binding.bindingId}`"
          :data-verdict="binding.verdict"
        >
          <div class="rp-binding-head">
            <strong>{{ binding.name }}</strong>
            <code class="rp-path">{{ binding.scriptPath }}</code>
            <span
              class="rp-tag"
              :class="binding.source.state === 'captured' ? 'shared' : 'warn'"
              :data-testid="`binding-source-${binding.bindingId}`"
            >
              {{ binding.source.state === 'captured'
                ? `原申请已取得可核对来源 ${(binding.source.sha256 ?? '').slice(0, 12)}`
                : '原申请记载：清理前未实际取得旧依赖' }}
            </span>
            <span class="rp-verdict" :data-testid="`binding-verdict-${binding.bindingId}`">{{ verdictLabel(binding.verdict) }}</span>
          </div>
          <p class="rp-meta">
            旧发布 {{ binding.releaseVersion }}（{{ binding.releaseId }}）｜ 旧指纹
            <code>{{ binding.originalHash ? binding.originalHash.slice(0, 16) : '无' }}</code>
          </p>

          <ul v-if="binding.validation" class="rp-checks">
            <li v-for="check in binding.validation.checks" :key="check.name" :class="check.ok ? 'rp-ok' : 'rp-bad'">
              {{ check.ok ? '✓' : '✗' }} {{ check.name }}：{{ check.detail }}
            </li>
          </ul>

          <div v-if="binding.reconfirmation" class="rp-reconfirm-record" data-testid="reconfirmation-record">
            已显式重新确认可读发布：{{ binding.reconfirmation.fromVersion }} → {{ binding.reconfirmation.releaseVersion }} ／
            <code>{{ binding.reconfirmation.scriptPath }}</code>，指纹 <code>{{ binding.reconfirmation.sha256.slice(0, 16) }}</code>
            （办理人 {{ binding.reconfirmation.actor }}，{{ formatTime(binding.reconfirmation.at) }}）
          </div>

          <div v-if="binding.verdict === 'reconfirm-required'" class="rp-reconfirm-actions">
            <label class="rp-field rp-reconfirm-select">
              <span>重新确认一次可读发布（显式选择；新版同名脚本不会自动替旧申请通过）</span>
              <select v-model="reconfirmChoice[binding.bindingId]" class="rp-input" :data-testid="`reconfirm-choice-${binding.bindingId}`">
                <option value="">优先原发布（若旧分片已清理请显式选择）</option>
                <option
                  v-for="candidate in candidatesFor(binding)"
                  :key="`${candidate.releaseId}-${candidate.scriptPath}`"
                  :value="candidate.releaseId"
                  :disabled="candidate.cleaned"
                >
                  {{ candidate.releaseId }}@{{ candidate.version }} {{ candidate.scriptPath }}{{ candidate.cleaned ? '（已清理）' : '（可读）' }}
                </option>
              </select>
            </label>
            <button
              class="btn primary"
              type="button"
              :data-testid="`reconfirm-${binding.bindingId}`"
              :disabled="busy === `reconfirm-${binding.bindingId}`"
              @click="reconfirmBindingAction(binding)"
            >
              重新确认可读发布
            </button>
          </div>
        </div>

        <div class="rp-events">
          <h4>办理记录</h4>
          <ol>
            <li v-for="event in detailApp.events" :key="`${event.revision}-${event.at}-${event.type}`" :data-testid="`event-${event.type}`">
              <span class="rp-event-time">{{ formatTime(event.at) }}</span> · {{ event.actor }} · {{ event.message }}
            </li>
          </ol>
        </div>

        <div class="page-actions rp-modal-actions">
          <button class="btn" type="button" data-testid="close-detail" @click="closeDetail">关闭</button>
          <button
            class="btn primary"
            type="button"
            data-testid="accept-application-detail"
            :disabled="detailApp.status === '验收通过' || busy === 'accept'"
            @click="acceptApp(detailApp)"
          >
            按下验收
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'

import { listRows } from '@/data/local-store'
import { reviewApi } from '@/api/review-service'
import type {
  ApplicationBinding,
  ChecklistItem,
  ReviewApplication,
  ReviewStoreShape,
} from '@/api/review-store'
import type { EntryRow } from '@/data/types'
import type { LoadPhase, PageObservation } from '@/domain/release-deps'

const props = defineProps<{ moduleKey: string }>()

const snap = ref<ReviewStoreShape | null>(null)
const busy = ref('')
const banner = ref<{ kind: 'ok' | 'err'; text: string } | null>(null)
const retrieveError = ref('')

const entryInput = ref('src/pages/Product.ts')
const sourceMode = ref<'registry' | 'live'>('registry')
const baseUrl = ref('')
const captureContent = ref(true)
const attachPages = ref(true)
const engineer = ref('zhangsan')

const activeResultId = ref('')
const selectedMap = reactive<Record<string, boolean>>({})
const detailAppId = ref<string | null>(null)
const reconfirmChoice = reactive<Record<string, string>>({})

const treeRows = ref<EntryRow[]>([])

const checklist = computed<ChecklistItem[]>(() => snap.value?.checklist ?? [])
const applications = computed<ReviewApplication[]>(() => snap.value?.applications ?? [])
const releases = computed(() => snap.value?.releases ?? [])
const activeRecord = computed(() => {
  const records = snap.value?.retrievals ?? []
  return records.find((r) => r.retrieval.resultId === activeResultId.value) ?? records[records.length - 1] ?? null
})
const activeDeps = computed(() => activeRecord.value?.retrieval.dependencies ?? [])
const selectedCount = computed(() => activeDeps.value.filter((dep) => selectedMap[dep.depId]).length)
const detailApp = computed<ReviewApplication | null>(
  () => applications.value.find((app) => app.applicationId === detailAppId.value) ?? null,
)

function refresh(): void {
  snap.value = reviewApi.snapshot()
  if (!activeResultId.value && activeRecord.value) activeResultId.value = activeRecord.value.retrieval.resultId
}

function showBanner(kind: 'ok' | 'err', text: string): void {
  banner.value = { kind, text }
}

function phaseLabel(phase: string): string {
  if (phase === 'first-open') return '首开'
  if (phase === 'on-click') return '点击后'
  if (phase === 'later') return '稍后'
  return '阶段未知'
}

function phaseClass(phase: string): string {
  if (phase === 'first-open') return 'phase-first'
  if (phase === 'on-click') return 'phase-click'
  return 'phase-unknown'
}

function modeLabel(mode: string): string {
  if (mode === 'registry') return '发布登记检索'
  if (mode === 'live-http') return '实时发布检索'
  return '混合检索'
}

function checklistStatusClass(status: string): string {
  if (status === '复查通过') return 'status-pass'
  if (status === '需重新确认') return 'status-reconfirm'
  if (status === '已提交申请') return 'status-submitted'
  if (status === '已撤回') return 'status-withdrawn'
  return 'status-pending'
}

function appStatusClass(status: string): string {
  if (status === '验收通过') return 'status-pass'
  if (status === '需重新确认') return 'status-reconfirm'
  if (status === '已撤回') return 'status-withdrawn'
  return 'status-pending'
}

function verdictLabel(verdict: ApplicationBinding['verdict']): string {
  switch (verdict) {
    case 'pass-captured':
      return '已按旧资源快照验证通过'
    case 'pass-reconfirmed':
      return '已按重新确认的发布验证通过'
    case 'reconfirm-required':
      return '须重新确认可读发布'
    case 'rejected':
      return '已驳回'
    default:
      return '待验收'
  }
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', { hour12: false })
}

function toggleDep(depId: string, checked: boolean): void {
  selectedMap[depId] = checked
}

function candidatesFor(binding: ApplicationBinding): { releaseId: string; version: string; scriptPath: string; cleaned: boolean }[] {
  const result: { releaseId: string; version: string; scriptPath: string; cleaned: boolean }[] = []
  for (const release of releases.value) {
    for (const script of release.scripts) {
      if (script.name !== binding.name) continue
      result.push({
        releaseId: release.releaseId,
        version: release.version,
        scriptPath: script.path,
        cleaned: Boolean(script.cleaned || release.cleaned),
      })
    }
  }
  return result
}

function quickTreeRetrieve(row: EntryRow): void {
  entryInput.value = String(row['入口模块'] ?? '')
  sourceMode.value = 'registry'
  void runRetrieval()
}

async function runRetrieval(): Promise<void> {
  retrieveError.value = ''
  const input = entryInput.value.trim()
  if (!input) {
    retrieveError.value = '请填写本次引用的入口模块或发布脚本路径'
    return
  }
  busy.value = 'retrieve'
  banner.value = null
  try {
    const outcome = await reviewApi.retrieve(input, {
      mode: sourceMode.value,
      baseUrl: baseUrl.value.trim() || undefined,
      captureContent: captureContent.value,
      attachPages: sourceMode.value === 'registry' && attachPages.value,
      entryMeta: { moduleKey: props.moduleKey },
    })
    activeResultId.value = outcome.record.retrieval.resultId
    for (const key of Object.keys(selectedMap)) delete selectedMap[key]
    for (const dep of outcome.retrieval.dependencies) selectedMap[dep.depId] = true
    refresh()
    showBanner(
      'ok',
      `独立发布依赖检索完成：定位 ${outcome.retrieval.stats.scriptsLocated} 个脚本（首开 ${outcome.retrieval.stats.firstOpen}、点击后 ${outcome.retrieval.stats.onClick}、首开共用 ${outcome.retrieval.stats.sharedFirstOpen}），清单新增 ${outcome.checklistSummary.added}、更新 ${outcome.checklistSummary.updated}。`,
    )
  } catch (error) {
    retrieveError.value = error instanceof Error ? error.message : '发布依赖检索失败'
    showBanner('err', retrieveError.value)
  } finally {
    busy.value = ''
  }
}

async function syncNow(): Promise<void> {
  busy.value = 'sync'
  try {
    const summary = await reviewApi.syncChecklist(activeResultId.value || undefined)
    refresh()
    showBanner('ok', `已同步到拆包分片待复查清单：新增 ${summary.added} 项，更新 ${summary.updated} 项。`)
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '同步失败')
  } finally {
    busy.value = ''
  }
}

async function submitReview(): Promise<void> {
  const resultId = activeRecord.value?.retrieval.resultId
  const depIds = activeDeps.value.filter((dep) => selectedMap[dep.depId]).map((dep) => dep.depId)
  if (!resultId || !depIds.length) {
    showBanner('err', '请先执行检索并至少勾选一个已定位依赖')
    return
  }
  busy.value = 'submit'
  try {
    const app = await reviewApi.submitApplication({
      resultId,
      selectedDepIds: depIds,
      applicant: engineer.value.trim() || 'zhangsan',
    })
    refresh()
    detailAppId.value = app.applicationId
    showBanner('ok', `已基于检索结果 ${resultId} 提交 ${depIds.length} 个已选依赖的复查申请 ${app.applicationId}，并同步到待复查清单。`)
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '提交复查失败')
  } finally {
    busy.value = ''
  }
}

function openApp(appId: string): void {
  detailAppId.value = appId
  const app = applications.value.find((a) => a.applicationId === appId)
  if (app) {
    for (const binding of app.bindings) {
      if (reconfirmChoice[binding.bindingId] === undefined) reconfirmChoice[binding.bindingId] = ''
    }
  }
}

function closeDetail(): void {
  detailAppId.value = null
}

async function acceptApp(app: ReviewApplication): Promise<void> {
  busy.value = 'accept'
  try {
    const outcome = await reviewApi.acceptApplication(app.applicationId, engineer.value.trim() || app.applicant)
    refresh()
    if (outcome.ok) {
      showBanner('ok', `原复查 ${app.applicationId} 验收通过：${outcome.validatedBindings} 个依赖按原申请记载的旧资源可核对来源（或显式重新确认的发布）完成验证；新版同名脚本未顶替旧申请。`)
    } else if (outcome.code === 'RECONFIRM_REQUIRED') {
      showBanner('err', outcome.message)
      detailAppId.value = app.applicationId
    } else {
      showBanner('err', outcome.message)
    }
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '验收失败')
  } finally {
    busy.value = ''
  }
}

async function reconfirmBindingAction(binding: ApplicationBinding): Promise<void> {
  busy.value = `reconfirm-${binding.bindingId}`
  try {
    const choice = reconfirmChoice[binding.bindingId] ?? ''
    const result = await reviewApi.reconfirmBinding({
      applicationId: detailAppId.value ?? '',
      bindingId: binding.bindingId,
      actor: engineer.value.trim() || 'zhangsan',
      releaseId: choice || undefined,
    })
    refresh()
    showBanner(
      'ok',
      `已显式重新确认可读发布 ${result.binding.reconfirmation?.releaseVersion}（${result.binding.reconfirmation?.scriptPath}）。请再次按下「按下验收」完成原复查。`,
    )
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '重新确认失败')
  } finally {
    busy.value = ''
  }
}

async function cleanupRelease(releaseId: string): Promise<void> {
  const rel = releases.value.find((r) => r.releaseId === releaseId)
  if (!rel) return
  if (!window.confirm(`确认清理发布 ${rel.version}（${releaseId}）的旧分片？清理只登记台账并标记发布，不会删除原申请留存的旧资源快照。`)) return
  busy.value = 'cleanup'
  try {
    const ledger = await reviewApi.cleanupRelease({ releaseId, actor: engineer.value.trim() || 'zhangsan' })
    refresh()
    showBanner('ok', `已清理 ${ledger.identities.length} 个旧分片并写入台账 ${ledger.ledgerId}；并发办理中的旧申请绑定与快照保持不变。`)
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '清理失败')
  } finally {
    busy.value = ''
  }
}

async function importDeskObservations(): Promise<void> {
  try {
    const raw = window.localStorage.getItem('perf-profile-desk:page-observations')
    if (!raw) {
      showBanner('err', '未找到生产图册页观测：请先用禁用缓存方式打开 /desk.html 并点击「查看沿线剖面」，再导入。')
      return
    }
    const store = JSON.parse(raw) as Record<string, unknown>
    const requests = Array.isArray(store['production-atlas']) ? (store['production-atlas'] as PageObservation['requests']) : []
    if (!requests.length) {
      showBanner('err', '图册观测记录为空。')
      return
    }
    const page: PageObservation = {
      // 使用独立 pageId，避免覆盖内置两版发布场景的 canonical 观测
      pageId: 'production-atlas-desk',
      pageName: '生产图册（/desk.html 实测）',
      url: '/desk.html',
      observedAt: new Date().toISOString(),
      requests,
    }
    await reviewApi.ingestObservations([page])
    refresh()
    showBanner('ok', `已导入生产图册页 ${requests.length} 条真实脚本观测（首开 / 点击后阶段已保留）；可用该观测或实时检索核对 /desk.js 与 profile.js。`)
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '导入观测失败')
  }
}

async function resetAll(): Promise<void> {
  if (!window.confirm('确认重置发布依赖复查的全部场景数据（检索结果 / 清单 / 申请 / 快照 / 台账）？')) return
  busy.value = 'reset'
  try {
    const shape = await reviewApi.resetScenario()
    snap.value = shape
    activeResultId.value = reviewApi.scenarioIds.SEED_RESULT_ID
    for (const key of Object.keys(selectedMap)) delete selectedMap[key]
    detailAppId.value = null
    retrieveError.value = ''
    const seedRecord = shape.retrievals.find((r) => r.retrieval.resultId === reviewApi.scenarioIds.SEED_RESULT_ID)
    if (seedRecord) for (const dep of seedRecord.retrieval.dependencies) selectedMap[dep.depId] = true
    showBanner('ok', '复查场景数据已重置为两版发布与原始复查申请。')
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '重置失败')
  } finally {
    busy.value = ''
  }
}

onMounted(async () => {
  treeRows.value = listRows('tree')
  try {
    await reviewApi.ensureSeeded()
    refresh()
    activeResultId.value = reviewApi.scenarioIds.SEED_RESULT_ID
    const seedRecord = snap.value?.retrievals.find((r) => r.retrieval.resultId === reviewApi.scenarioIds.SEED_RESULT_ID)
    if (seedRecord) for (const dep of seedRecord.retrieval.dependencies) selectedMap[dep.depId] = true
    const seedApp = snap.value?.applications.find((a) => a.applicationId === reviewApi.scenarioIds.SEED_APPLICATION_ID)
    if (seedApp) for (const binding of seedApp.bindings) reconfirmChoice[binding.bindingId] = ''
  } catch (error) {
    showBanner('err', error instanceof Error ? error.message : '复查模块初始化失败')
  }
})
</script>

<style scoped>
.review-panel {
  margin: 16px 0 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.rp-head h3 {
  margin: 0 0 4px;
  font-size: 16px;
  color: #0f172a;
}
.rp-sub {
  margin: 0;
  font-size: 12.5px;
  color: #64748b;
  line-height: 1.6;
}
.rp-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 16px;
}
.rp-card h3 {
  margin: 0 0 8px;
  font-size: 15px;
  color: #0f172a;
  display: flex;
  align-items: center;
  gap: 8px;
}
.rp-card h4 {
  margin: 0 0 6px;
  font-size: 14px;
  color: #1e293b;
}
.rp-banner {
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
  line-height: 1.6;
  border: 1px solid;
}
.rp-banner.ok {
  background: #f0fdf4;
  border-color: #86efac;
  color: #166534;
}
.rp-banner.err {
  background: #fef2f2;
  border-color: #fca5a5;
  color: #991b1b;
}
.rp-form-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 12px;
  align-items: flex-end;
}
.rp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #475569;
  flex: 1 1 200px;
  min-width: 180px;
}
.rp-grow {
  flex: 2 1 280px;
  min-width: 240px;
}
.rp-input {
  border: 1px solid var(--border, #d8dee6);
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 13px;
  width: 100%;
  background: #fff;
  color: #1f2937;
}
.rp-check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: #475569;
  flex: 0 1 auto;
  white-space: normal;
  line-height: 1.4;
  max-width: 260px;
  padding-bottom: 7px;
}
.rp-check input {
  flex: 0 0 auto;
}
.rp-run {
  white-space: nowrap;
  padding: 8px 14px;
  flex: 0 0 auto;
}
.rp-quick {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  align-items: center;
  font-size: 12.5px;
}
.rp-error {
  color: #b42318;
  font-size: 13px;
  margin: 10px 0 0;
}
.rp-result-head {
  margin-bottom: 10px;
}
.rp-rev {
  font-size: 12px;
  background: #e0e7ff;
  color: #3730a3;
  border-radius: 999px;
  padding: 2px 8px;
  margin-left: 6px;
}
.rp-mode {
  font-size: 12px;
  background: #f1f5f9;
  color: #475569;
  border-radius: 999px;
  padding: 2px 8px;
  margin-left: 8px;
}
.rp-meta {
  font-size: 12px;
  color: #64748b;
  margin: 4px 0;
  line-height: 1.6;
}
.rp-shared-box {
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.rp-shared-line,
.rp-click-line {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.rp-tag {
  display: inline-block;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  line-height: 1.6;
  border: 1px solid transparent;
}
.rp-tag.shared {
  background: #dcfce7;
  border-color: #86efac;
  color: #166534;
}
.rp-tag.click {
  background: #ffedd5;
  border-color: #fdba74;
  color: #9a3412;
}
.rp-tag.warn {
  background: #fef9c3;
  border-color: #fde047;
  color: #854d0e;
}
.rp-dep-table th,
.rp-dep-table td {
  vertical-align: top;
}
.rp-script-name {
  font-weight: 600;
  color: #0f172a;
}
.rp-path,
.rp-hash {
  font-size: 11.5px;
  color: #475569;
  word-break: break-all;
}
.rp-hash {
  white-space: nowrap;
}
.rp-warn-text {
  color: #b45309;
  font-size: 12px;
  margin-top: 2px;
}
.rp-phase {
  display: inline-block;
  border-radius: 6px;
  padding: 1px 8px;
  font-size: 12px;
  white-space: nowrap;
}
.phase-first {
  background: #dbeafe;
  color: #1e40af;
}
.phase-click {
  background: #ffedd5;
  color: #9a3412;
}
.phase-unknown {
  background: #e2e8f0;
  color: #475569;
}
.rp-ok {
  color: #15803d;
  font-size: 12.5px;
}
.rp-bad {
  color: #b91c1c;
  font-size: 12.5px;
}
.rp-muted {
  color: #94a3b8;
  font-size: 12.5px;
}
.rp-status {
  display: inline-block;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  white-space: nowrap;
}
.status-pending {
  background: #f1f5f9;
  color: #475569;
}
.status-submitted {
  background: #dbeafe;
  color: #1e40af;
}
.status-reconfirm {
  background: #fef3c7;
  color: #92400e;
}
.status-pass {
  background: #dcfce7;
  color: #166534;
}
.status-withdrawn {
  background: #fee2e2;
  color: #991b1b;
}
.rp-count-badge {
  background: #101828;
  color: #fff;
  border-radius: 999px;
  font-size: 12px;
  padding: 1px 9px;
}
.rp-action-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-top: 12px;
}
.rp-engineer {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: #475569;
}
.rp-engineer-input {
  width: 130px;
  padding: 6px 8px;
}
.rp-scenario summary {
  cursor: pointer;
  font-size: 14px;
  font-weight: 600;
  color: #1e293b;
  padding: 4px 0;
}
.rp-release-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
  margin: 12px 0;
}
.rp-release {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 12px;
  background: #f8fafc;
}
.rp-release h4 {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.rp-script-list {
  margin: 6px 0 10px;
  padding-left: 18px;
  font-size: 12.5px;
  color: #334155;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.rp-modal {
  width: min(820px, 100%);
}
.rp-modal h3 {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.rp-binding {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 12px;
  margin: 10px 0;
  background: #fcfdff;
}
.rp-binding[data-verdict='reconfirm-required'] {
  border-color: #fcd34d;
  background: #fffbeb;
}
.rp-binding[data-verdict='pass-captured'],
.rp-binding[data-verdict='pass-reconfirmed'] {
  border-color: #86efac;
  background: #f0fdf4;
}
.rp-binding-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.rp-verdict {
  margin-left: auto;
  font-size: 12.5px;
  font-weight: 600;
  color: #334155;
}
.rp-checks {
  margin: 8px 0 0;
  padding-left: 18px;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rp-reconfirm-record {
  margin-top: 8px;
  font-size: 12.5px;
  color: #166534;
  background: #dcfce7;
  border-radius: 6px;
  padding: 8px 10px;
  line-height: 1.6;
}
.rp-reconfirm-actions {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-end;
}
.rp-reconfirm-select {
  flex: 1;
  min-width: 280px;
}
.rp-events {
  margin-top: 12px;
  border-top: 1px dashed #cbd5e1;
  padding-top: 10px;
}
.rp-events h4 {
  margin-bottom: 6px;
}
.rp-events ol {
  margin: 0;
  padding-left: 20px;
  max-height: 180px;
  overflow: auto;
  font-size: 12.5px;
  color: #475569;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.rp-event-time {
  color: #94a3b8;
}
.rp-modal-actions {
  margin-top: 14px;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
@media (max-width: 720px) {
  .rp-modal {
    width: 100%;
    padding: 14px;
  }
  .rp-reconfirm-select {
    min-width: 100%;
  }
}</style>
