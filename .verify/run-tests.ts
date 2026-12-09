import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'

import { createReviewApi } from '/workspace/frontend/src/api/review-service'
import { memoryStorage, ReviewGateError } from '/workspace/frontend/src/api/review-store'
import {
  retrievePublishedDependencies,
  sha256Hex,
  type ResourceReader,
} from '/workspace/frontend/src/domain/release-deps'
import {
  buildScenarioPages,
  buildScenarioReleases,
  NEW_RELEASE_ID,
  OLD_RELEASE_ID,
  V1_PROFILE_JS,
  V2_PROFILE_JS,
} from '/workspace/frontend/src/domain/release-scenario'

const FIXED_NOW = () => new Date('2026-12-09T08:00:00.000Z')
const FRONTEND_ROOT = '/workspace/frontend'

function fsReader(root: string): ResourceReader {
  return {
    async read(url: string) {
      const u = new URL(url, 'http://127.0.0.1:5173/')
      const file = path.join(root, decodeURIComponent(u.pathname).replace(/^\//, ''))
      try {
        const text = await fs.readFile(file, 'utf8')
        return { text, status: 200, url }
      } catch {
        return { text: '', status: 404, url }
      }
    },
  }
}

test('分类规则：两页禁缓存观测中只有 common.js 是首开共同使用，profile.js 是点击后请求', async () => {
  const releases = buildScenarioReleases()
  const pages = buildScenarioPages()
  const out = await retrievePublishedDependencies({
    input: 'src/pages/Product.ts',
    mode: 'registry',
    releases,
    pages,
    now: '2025-11-21T14:05:00+08:00',
  })
  const r = out.retrieval

  const profileV1 = r.dependencies.find((d) => d.scriptPath === 'pub/v1/profile.js')!
  assert.ok(profileV1, '应定位到旧版 profile.js')
  assert.equal(profileV1.loadPhase, 'on-click')
  assert.equal(profileV1.importKind, 'dynamic')
  assert.equal(profileV1.firstOpenShared, false)

  const common = r.dependencies.find((d) => d.scriptPath === 'pub/v1/common.js')!
  assert.equal(common.loadPhase, 'first-open')
  assert.equal(common.firstOpenShared, true)
  assert.deepEqual(common.sharedPages.sort(), ['chunk-shards', 'production-atlas'])

  assert.equal(r.sharedFirstOpen.length, 1)
  assert.equal(r.sharedFirstOpen[0].name, 'common.js')
  assert.ok(r.clickOnly.includes('profile.js'))

  const h1 = await sha256Hex(V1_PROFILE_JS)
  const h2 = await sha256Hex(V2_PROFILE_JS)
  assert.notEqual(h1, h2, '两版同名 profile.js 内容指纹必须不同')
  assert.equal(profileV1.sha256, h1)
})

test('种子原复查：旧依赖已取得可核对快照时，重开按下验收可按旧资源通过', async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW })
  const seed = await api.ensureSeeded()

  const app = seed.applications[0]
  assert.equal(app.applicationId, 'REV-20251121-02')
  assert.equal(app.sourceResultId, 'RET-20251121-02')
  assert.equal(app.status, '待验收')
  assert.equal(app.bindings.length, 3)
  assert.equal(seed.checklist.length, 4, '图册入口3个依赖 + 观测中的 chunk.js')

  for (const binding of app.bindings) {
    assert.equal(binding.source.state, 'captured')
    assert.ok(binding.source.snapshotId)
    const artifact = seed.artifacts[binding.source.snapshotId!]
    assert.ok(artifact, '旧资源快照必须存在')
    assert.equal(artifact.sha256, binding.source.sha256)
  }

  const result = await api.acceptApplication('REV-20251121-02', 'zhangsan')
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.application.status, '验收通过')

  const after = api.snapshot()
  const accepted = after.applications.find((a) => a.applicationId === 'REV-20251121-02')!
  assert.equal(accepted.status, '验收通过')
  assert.ok(accepted.bindings.every((b) => b.verdict === 'pass-captured'))
  assert.ok(accepted.bindings.every((b) => !b.reconfirmation))

  const linked = after.checklist.filter((c) => c.applicationId === 'REV-20251121-02')
  assert.equal(linked.length, 3)
  assert.ok(linked.every((c) => c.status === '复查通过'))
  const chunkOnly = after.checklist.find((c) => c.scriptPath === 'pub/v1/chunk.js')!
  assert.equal(chunkOnly.status, '待复查')

  const again = await api.acceptApplication('REV-20251121-02', 'zhangsan')
  assert.equal(again.ok, false)
  assert.equal(again.code, 'ALREADY_ACCEPTED')
})

test('清理发生在重开验收之前：有快照的原申请仍按旧资源通过，绑定不被换成现有同名脚本', async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW })
  await api.ensureSeeded()

  await api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: 'lisi', reason: '旧版下线，清理旧分片' })

  const before = api.snapshot().applications[0]
  const profileBefore = before.bindings.find((b) => b.name === 'profile.js')!
  assert.equal(profileBefore.releaseId, OLD_RELEASE_ID)
  assert.equal(profileBefore.originalHash, await sha256Hex(V1_PROFILE_JS))

  const result = await api.acceptApplication('REV-20251121-02', 'zhangsan')
  assert.equal(result.ok, true)

  const after = api.snapshot()
  const app = after.applications.find((a) => a.applicationId === 'REV-20251121-02')!
  const profileBinding = app.bindings.find((b) => b.name === 'profile.js')!
  assert.equal(profileBinding.releaseId, OLD_RELEASE_ID, '绑定身份不得改写为新发布')
  assert.equal(profileBinding.scriptPath, 'pub/v1/profile.js')
  assert.equal(profileBinding.verdict, 'pass-captured')
  assert.equal(profileBinding.reconfirmation, undefined)
  assert.equal(after.cleanupLedger.length, 1)
  assert.ok(after.artifacts[profileBinding.source.snapshotId!], '清理不得删除申请引用的不可变快照')

  const v2 = after.releases.find((r) => r.releaseId === NEW_RELEASE_ID)!
  const v2Profile = v2.scripts.find((s) => s.path === 'pub/v2/profile.js')!
  assert.equal(v2.cleaned, false)
  assert.equal(await sha256Hex(v2Profile.content!), await sha256Hex(V2_PROFILE_JS))
})

test('清理前未实际取得旧来源：验收不放行；须显式重确认可读发布，新版同名脚本不能替旧申请通过', async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW })
  await api.ensureSeeded()

  // 不抓取留存内容的检索：只定位，不取得旧依赖可核对来源
  const retrieval = await api.retrieve('src/pages/Product.ts', {
    mode: 'registry',
    captureContent: false,
    attachPages: true,
  })
  const profileDep = retrieval.retrieval.dependencies.find((d) => d.scriptPath === 'pub/v1/profile.js')!
  assert.equal(profileDep.obtained, false)
  assert.equal(profileDep.sha256, null)

  const submitted = await api.submitApplication({
    resultId: retrieval.record.retrieval.resultId,
    selectedDepIds: [profileDep.depId],
    applicant: 'wangwu',
  })
  const appId = submitted.applicationId
  const bindingId = submitted.bindings[0].bindingId
  assert.equal(submitted.bindings[0].source.state, 'not-obtained')

  const firstAccept = await api.acceptApplication(appId, 'wangwu')
  assert.equal(firstAccept.ok, false)
  assert.equal(firstAccept.code, 'RECONFIRM_REQUIRED')
  assert.deepEqual(firstAccept.pendingBindingIds, [bindingId])

  // 另一人清理旧发布
  await api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: 'lisi' })

  // 未显式选择发布时，不允许静默改绑到现有同名新脚本
  await assert.rejects(
    () => api.reconfirmBinding({ applicationId: appId, bindingId, actor: 'wangwu' }),
    (error: unknown) => error instanceof ReviewGateError && error.code === 'RECONFIRM_CHOICE_REQUIRED',
  )

  // 再按一次验收：新版同名脚本仍不能替旧申请通过
  const secondAccept = await api.acceptApplication(appId, 'wangwu')
  assert.equal(secondAccept.ok, false)
  assert.equal(secondAccept.code, 'RECONFIRM_REQUIRED')

  // 显式选择仍可读的 v2 发布重新确认
  const reconfirm = await api.reconfirmBinding({
    applicationId: appId,
    bindingId,
    actor: 'wangwu',
    releaseId: NEW_RELEASE_ID,
  })
  assert.equal(reconfirm.binding.reconfirmation!.fromReleaseId, OLD_RELEASE_ID)
  assert.equal(reconfirm.binding.reconfirmation!.releaseId, NEW_RELEASE_ID)
  assert.equal(reconfirm.binding.reconfirmation!.sha256, await sha256Hex(V2_PROFILE_JS))

  const afterReconfirm = api.snapshot().applications.find((a) => a.applicationId === appId)!
  const binding = afterReconfirm.bindings[0]
  assert.equal(binding.releaseId, OLD_RELEASE_ID, '原申请绑定身份保持旧发布')
  assert.equal(binding.scriptPath, 'pub/v1/profile.js')
  assert.equal(afterReconfirm.status, '待验收')

  // 再次按下验收：基于显式重确认的可读发布通过
  const finalAccept = await api.acceptApplication(appId, 'wangwu')
  assert.equal(finalAccept.ok, true)
  const finalApp = api.snapshot().applications.find((a) => a.applicationId === appId)!
  assert.equal(finalApp.status, '验收通过')
  assert.equal(finalApp.bindings[0].verdict, 'pass-reconfirmed')

  const checklistItem = api.snapshot().checklist.find((c) => c.applicationId === appId)!
  assert.equal(checklistItem.status, '复查通过')
})

test('并发办理：清理与两份验收并发，队列+CAS 保证旧分片身份不被换成同名脚本，锁互斥', async () => {
  const api = createReviewApi({ storage: memoryStorage(), now: FIXED_NOW })
  await api.ensureSeeded()

  const secondRetrieval = await api.retrieve('src/pages/Product.ts', {
    mode: 'registry',
    captureContent: true,
    attachPages: true,
  })
  assert.equal(secondRetrieval.retrieval.revision, 2)
  const profileDep = secondRetrieval.retrieval.dependencies.find((d) => d.scriptPath === 'pub/v1/profile.js')!
  const appB = await api.submitApplication({
    resultId: secondRetrieval.record.retrieval.resultId,
    selectedDepIds: [profileDep.depId],
    applicant: 'zhao',
  })

  const [cleanupResult, acceptA, acceptB] = await Promise.all([
    api.cleanupRelease({ releaseId: OLD_RELEASE_ID, actor: 'li' }),
    api.acceptApplication('REV-20251121-02', 'wang'),
    api.acceptApplication(appB.applicationId, 'zhao'),
  ])

  assert.equal(cleanupResult.releaseId, OLD_RELEASE_ID)
  assert.equal(acceptA.ok, true)
  assert.equal(acceptB.ok, true)

  const state = api.snapshot()
  assert.equal(state.cleanupLedger.length, 1)
  for (const appId of ['REV-20251121-02', appB.applicationId]) {
    const app = state.applications.find((a) => a.applicationId === appId)!
    assert.equal(app.status, '验收通过')
    for (const binding of app.bindings) {
      assert.equal(binding.releaseId, OLD_RELEASE_ID)
      assert.equal(binding.scriptPath.startsWith('pub/v1/'), true)
      assert.equal(binding.reconfirmation, undefined)
      assert.equal(binding.verdict, 'pass-captured')
    }
  }

  // 办理锁互斥
  await api.acquireLock('REV-20251121-02', 'wang')
  await assert.rejects(
    () => api.acquireLock('REV-20251121-02', 'li'),
    (error: unknown) => error instanceof ReviewGateError && error.code === 'LOCKED',
  )
  await api.releaseLock('REV-20251121-02', '')

  // 乐观版本冲突
  const conflict = await api.acceptApplication(appB.applicationId, 'zhao', { expectedRevision: 1 })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'CONFLICT')
})

test('持久化重载：写入存储后新实例能读到已验收的原申请', async () => {
  const mem = memoryStorage()
  const api1 = createReviewApi({ storage: mem, now: FIXED_NOW })
  await api1.ensureSeeded()
  await api1.acceptApplication('REV-20251121-02', 'zhangsan')

  const api2 = createReviewApi({ storage: mem, now: FIXED_NOW })
  const state = await api2.ensureSeeded()
  const app = state.applications.find((a) => a.applicationId === 'REV-20251121-02')!
  assert.equal(app.status, '验收通过')
  assert.equal(state.cleanupLedger.length, 0)
})

test('实时 HTTP 风格检索读取真实 public 发布文件：v2 图册图分类正确且指纹一致', async () => {
  const reader = fsReader(path.join(FRONTEND_ROOT, 'public'))
  const out = await retrievePublishedDependencies({
    input: '/pub/v2/atlas.js',
    mode: 'live',
    reader,
    captureContent: true,
    now: '2026-12-09T00:00:00Z',
  })
  const deps = out.retrieval.dependencies
  assert.ok(deps.some((d) => d.scriptPath === 'pub/v2/atlas.js' && d.loadPhase === 'first-open'))
  assert.ok(deps.some((d) => d.scriptPath === 'pub/v2/common.js' && d.importKind === 'static'))
  const profile = deps.find((d) => d.scriptPath === 'pub/v2/profile.js')!
  assert.equal(profile.loadPhase, 'on-click')
  assert.equal(profile.importKind, 'dynamic')
  assert.equal(profile.sha256, await sha256Hex(V2_PROFILE_JS))
})

test('真实播种页 desk.js：首开入口 + 点击动态 profile.js 的分类与根 profile.js 指纹一致', async () => {
  const reader = fsReader(FRONTEND_ROOT)
  const out = await retrievePublishedDependencies({
    input: 'desk.js',
    mode: 'live',
    reader,
    captureContent: true,
    now: '2026-12-09T00:00:00Z',
  })
  const profile = out.retrieval.dependencies.find((d) => d.name === 'profile.js')!
  assert.equal(profile.loadPhase, 'on-click')
  assert.equal(profile.importKind, 'dynamic')
  const rootProfile = await fs.readFile(path.join(FRONTEND_ROOT, 'profile.js'), 'utf8')
  assert.equal(profile.sha256, await sha256Hex(rootProfile))
})
