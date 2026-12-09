/**
 * 发布依赖复查办理服务（用例编排层）。
 *
 * 流程：
 *   独立检索实际发布资源 → 定位结果同步拆包分片「待复查清单」
 *   → 工程师基于某一版检索结果勾选依赖提交复查（原申请）
 *   → 下次打开原复查按下验收：
 *       · 申请绑定记载旧依赖已实际取得且快照可核对 → 按旧资源快照继续验证通过；
 *       · 记载为未取得 / 快照失效 → 不放行，必须显式「重新确认可读发布」，
 *         且只能由办理人显式选择仍可读的发布（同名新版不会自动顶替旧申请）。
 *   → 清理旧分片只写清理台账、标记发布登记，绝不改写申请绑定或删除快照。
 */
import {
  createFetchReader,
  retrievePublishedDependencies,
  sha256Hex,
  verifyCapturedArtifact,
  type DependencyRetrieval,
  type PageObservation,
  type ResourceReader,
  type RetrieveParams,
  type LocatedDependency,
} from '@/domain/release-deps'
import {
  buildScenarioPages,
  buildScenarioReleases,
  NEW_RELEASE_ID,
  OLD_RELEASE_ID,
  SCENARIO_SEED_AT,
} from '@/domain/release-scenario'
import {
  ReviewConflictError,
  ReviewGateError,
  ReviewStore,
  nowIso,
  padSeq,
  type ApplicationBinding,
  type ChecklistItem,
  type CleanupRecord,
  type KVStorage,
  type ReviewApplication,
  type ReviewStoreShape,
  type RetrievalRecord,
  type HandlingLock,
} from './review-store'

export interface CreateReviewApiOptions {
  storage?: KVStorage
  now?: () => Date
  /** live 检索使用的读取器（测试可注入） */
  reader?: ResourceReader
}

export interface RetrieveOutcome {
  retrieval: DependencyRetrieval
  record: RetrievalRecord
  checklistSummary: { added: number; updated: number }
}

export interface SubmitApplicationRequest {
  resultId: string
  selectedDepIds: string[]
  applicant: string
  title?: string
  now?: string
}

export type AcceptOutcome =
  | { ok: true; application: ReviewApplication; validatedBindings: number }
  | {
      ok: false
      code: 'RECONFIRM_REQUIRED' | 'ALREADY_ACCEPTED' | 'WITHDRAWN' | 'NOT_FOUND' | 'CONFLICT'
      message: string
      application?: ReviewApplication
      pendingBindingIds?: string[]
    }

export interface ReconfirmRequest {
  applicationId: string
  bindingId: string
  actor: string
  /** 显式选择的可读发布；不传则只尝试原发布，旧发布已清理时要求调用方显式选择 */
  releaseId?: string
  reason?: string
  reader?: ResourceReader
  baseUrl?: string
  now?: string
}

export interface CleanupRequest {
  releaseId: string
  actor: string
  paths?: string[]
  reason?: string
  now?: string
}

const DEFAULT_APPLICANT = 'zhangsan'

export function createReviewApi(options: CreateReviewApiOptions = {}) {
  const store = new ReviewStore(options.storage)
  const clock = options.now ?? (() => new Date())
  const defaultReader = options.reader ?? createFetchReader()

  function timestamp(value?: string): string {
    return nowIso(value ?? clock().toISOString())
  }

  function newId(prefix: string, seqKey: keyof ReviewStoreShape['seq'], seq: number, date: Date = clock()): string {
    const y = date.getFullYear()
    const m = String(date.getMonth() + 1).padStart(2, '0')
    const d = String(date.getDate()).padStart(2, '0')
    return `${prefix}-${y}${m}${d}-${padSeq(seq)}`
  }

  /* ----------------------------- 场景种子 ----------------------------- */

  async function buildSeedShape(): Promise<ReviewStoreShape> {
    const releases = buildScenarioReleases()
    const pages = buildScenarioPages()
    const { retrieval, contents } = await retrievePublishedDependencies({
      input: 'src/pages/Product.ts',
      mode: 'registry',
      releases,
      pages,
      captureContent: true,
      resultId: 'RET-20251121-02',
      revision: 1,
      now: SCENARIO_SEED_AT,
      entryMeta: { moduleKey: 'tree', rowId: 2, treeRegistrationId: 'TREE-0002' },
    })

    const shape = store.snapshot()
    shape.seedVersion = 'scenario-2025-11-21-v1'
    shape.releases = releases
    shape.observations = pages
    shape.seq = { retrieval: 2, checklist: 0, application: 0, ledger: 0, snapshot: 0 }

    const snapshotIds: Record<string, string> = {}
    for (const dep of retrieval.dependencies) {
      const content = contents[dep.depId]
      if (content !== undefined && dep.sha256) {
        shape.seq.snapshot += 1
        const snapshotId = `SNAP-${padSeq(shape.seq.snapshot, 4)}`
        shape.artifacts[snapshotId] = {
          snapshotId,
          sha256: dep.sha256,
          content,
          scriptPath: dep.scriptPath,
          releaseId: dep.releaseId,
          name: dep.name,
          createdAt: timestamp(SCENARIO_SEED_AT),
          via: 'seed',
        }
        snapshotIds[dep.depId] = snapshotId
        dep.snapshotId = snapshotId
      }
    }

    const record: RetrievalRecord = { retrieval, snapshotIds }
    shape.retrievals = [record]

    // 定位结果同步到拆包分片待复查清单
    const checklist = buildChecklistFromRecord(record, SCENARIO_SEED_AT)
    checklist.forEach((item, index) => {
      item.checklistId = `CHK-${padSeq(index + 1, 4)}`
    })
    shape.checklist = checklist
    shape.seq.checklist = checklist.length

    // 工程师从上一版检索结果提交已选依赖的复查（选中图册入口的三个依赖）
    const selectedIds = retrieval.dependencies
      .filter((dep) => dep.releaseId === OLD_RELEASE_ID && ['atlas.js', 'common.js', 'profile.js'].includes(dep.name))
      .map((dep) => dep.depId)
    const app = buildApplicationFromRecord({
      appId: 'REV-20251121-02',
      title: '生产图册旧发布依赖复查（1.2.1）',
      applicant: DEFAULT_APPLICANT,
      createdAt: '2025-11-21T14:20:00+08:00',
      record,
      selectedDepIds: selectedIds,
      checklistByIdDep: new Map(checklist.map((item) => [item.depId, item])),
      snapshotIds,
      artifacts: shape.artifacts,
      revision: 1,
    })
    shape.applications = [app]
    shape.seq.application = 2
    for (const binding of app.bindings) {
      const item = checklist.find((c) => c.checklistId === binding.checklistId)
      if (item) {
        item.status = '已提交申请'
        item.applicationId = app.applicationId
        item.selected = true
        item.updatedAt = app.createdAt
      }
    }
    return shape
  }

  async function ensureSeeded(): Promise<ReviewStoreShape> {
    const current = store.snapshot()
    if (current.seedVersion === 'scenario-2025-11-21-v1' && current.applications.length > 0) return current
    const seeded = await buildSeedShape()
    store.replaceAll(seeded)
    return store.snapshot()
  }

  async function resetScenario(): Promise<ReviewStoreShape> {
    store.reset()
    const seeded = await buildSeedShape()
    store.replaceAll(seeded)
    return store.snapshot()
  }

  /* ----------------------------- 检索 ----------------------------- */

  async function retrieve(input: string, params: Partial<RetrieveParams> & { attachPages?: boolean } = {}): Promise<RetrieveOutcome> {
    const current = store.snapshot()
    const releases = params.releases ?? current.releases
    const pages = params.pages ?? (params.attachPages ? current.observations : [])
    const sameEntryRevisions = current.retrievals.filter((r) => r.retrieval.entry.entryModule === input).length
    const revision = params.revision ?? sameEntryRevisions + 1
    const mode = params.mode ?? (releases.length ? 'registry' : 'live')

    const output = await retrievePublishedDependencies({
      input,
      mode,
      releases,
      pages,
      captureContent: params.captureContent ?? true,
      resultId: params.resultId ?? newId('RET', 'retrieval', current.seq.retrieval + 1),
      revision,
      now: params.now ?? clock().toISOString(),
      entryMeta: params.entryMeta,
      baseUrl: params.baseUrl,
      reader: params.reader ?? defaultReader,
    })

    const record: RetrievalRecord = { retrieval: output.retrieval, snapshotIds: {} }
    await store.mutate((draft) => {
      draft.seq.retrieval += 1
      for (const dep of output.retrieval.dependencies) {
        const content = output.contents[dep.depId]
        if (content !== undefined && dep.sha256 && !record.snapshotIds[dep.depId]) {
          draft.seq.snapshot += 1
          const snapshotId = `SNAP-${padSeq(draft.seq.snapshot, 4)}`
          draft.artifacts[snapshotId] = {
            snapshotId,
            sha256: dep.sha256,
            content,
            scriptPath: dep.scriptPath,
            releaseId: dep.releaseId,
            name: dep.name,
            createdAt: timestamp(output.retrieval.queriedAt),
            via: 'retrieval',
          }
          record.snapshotIds[dep.depId] = snapshotId
          dep.snapshotId = snapshotId
        }
      }
      draft.retrievals.push(record)
    })

    const checklistSummary = await syncChecklist(record.retrieval.resultId)
    return { retrieval: output.retrieval, record, checklistSummary }
  }

  /** 把某次检索的定位结果同步到拆包分片待复查清单（按 depId 幂等 upsert）。 */
  async function syncChecklist(resultId?: string): Promise<{ added: number; updated: number }> {
    return store.mutate((draft) => {
      const records = resultId ? draft.retrievals.filter((r) => r.retrieval.resultId === resultId) : draft.retrievals
      let added = 0
      let updated = 0
      for (const record of records) {
        const items = buildChecklistFromRecord(record, record.retrieval.queriedAt)
        for (const item of items) {
          const existing = draft.checklist.find((c) => c.depId === item.depId)
          if (!existing) {
            draft.seq.checklist += 1
            item.checklistId = `CHK-${padSeq(draft.seq.checklist, 4)}`
            draft.checklist.push(item)
            added += 1
          } else {
            // 定位信息刷新到最新检索版本；已进入办理流程的状态不被覆盖
            existing.resultId = item.resultId
            existing.resultRevision = item.resultRevision
            existing.scriptName = item.scriptName
            existing.scriptPath = item.scriptPath
            existing.releaseId = item.releaseId
            existing.releaseVersion = item.releaseVersion
            existing.contentHash = item.contentHash
            existing.loadPhase = item.loadPhase
            existing.firstOpenShared = item.firstOpenShared
            existing.updatedAt = item.updatedAt
            updated += 1
          }
        }
      }
      return { added, updated }
    })
  }

  /* ----------------------------- 提交复查申请 ----------------------------- */

  async function submitApplication(req: SubmitApplicationRequest): Promise<ReviewApplication> {
    const applicant = req.applicant?.trim() || DEFAULT_APPLICANT
    return store.mutate((draft) => {
      const record = draft.retrievals.find((r) => r.retrieval.resultId === req.resultId)
      if (!record) throw new ReviewGateError('RESULT_NOT_FOUND', `没有找到检索结果 ${req.resultId}`)
      const selected = req.selectedDepIds
        .map((depId) => record.retrieval.dependencies.find((d) => d.depId === depId))
        .filter((d): d is LocatedDependency => Boolean(d))
      if (!selected.length) throw new ReviewGateError('NO_SELECTION', '请至少勾选一个已定位依赖再提交复查')

      draft.seq.application += 1
      const appId = `REV-${newId('REV', 'application', draft.seq.application).slice(4)}`
      const checklistByIdDep = new Map(draft.checklist.map((c) => [c.depId, c]))
      const app = buildApplicationFromRecord({
        appId,
        title: req.title?.trim() || `已选依赖复查（基于 ${req.resultId}）`,
        applicant,
        createdAt: timestamp(req.now),
        record,
        selectedDepIds: selected.map((d) => d.depId),
        checklistByIdDep,
        snapshotIds: record.snapshotIds,
        artifacts: draft.artifacts,
        revision: 1,
      })
      draft.applications.unshift(app)

      for (const binding of app.bindings) {
        const item = draft.checklist.find((c) => c.checklistId === binding.checklistId)
        if (item) {
          item.status = '已提交申请'
          item.applicationId = app.applicationId
          item.selected = true
          item.updatedAt = app.createdAt
        }
      }
      return app
    })
  }

  /* ----------------------------- 验收 ----------------------------- */

  async function acceptApplication(appId: string, actor: string, opts: { expectedRevision?: number; now?: string } = {}): Promise<AcceptOutcome> {
    try {
      return await store.mutate(async (draft) => {
        const app = draft.applications.find((a) => a.applicationId === appId)
        if (!app) return { ok: false, code: 'NOT_FOUND', message: `没有找到原复查申请 ${appId}` } as AcceptOutcome
        if (opts.expectedRevision !== undefined && app.revision !== opts.expectedRevision) {
          throw new ReviewConflictError(`复查申请 ${appId} 已被其他办理更新（版本 ${app.revision}，期望 ${opts.expectedRevision}），请刷新后再验收`)
        }
        if (app.status === '验收通过') {
          return { ok: false, code: 'ALREADY_ACCEPTED', message: `原复查 ${appId} 已验收通过，不能重复放行`, application: app } as AcceptOutcome
        }
        if (app.status === '已撤回') {
          return { ok: false, code: 'WITHDRAWN', message: `原复查 ${appId} 已撤回`, application: app } as AcceptOutcome
        }

        const at = timestamp(opts.now)
        const pendingBindingIds: string[] = []
        let validated = 0

        for (const binding of app.bindings) {
          if (binding.reconfirmation) {
            const snap = draft.artifacts[binding.reconfirmation.snapshotId]
            if (snap) {
              const report = await verifyCapturedArtifact(snap.content, binding.reconfirmation.sha256)
              binding.validation = { at, actor, mode: 'reconfirmed', sha256: report.sha256, checks: report.checks, ok: report.ok }
              binding.verdict = report.ok ? 'pass-reconfirmed' : 'reconfirm-required'
              if (report.ok) validated += 1
              else pendingBindingIds.push(binding.bindingId)
            } else {
              binding.verdict = 'reconfirm-required'
              pendingBindingIds.push(binding.bindingId)
            }
            continue
          }

          if (binding.source.state === 'captured' && binding.source.snapshotId) {
            const snap = draft.artifacts[binding.source.snapshotId]
            const hashOk = snap && snap.sha256 === binding.source.sha256 && (!binding.originalHash || snap.sha256 === binding.originalHash)
            if (snap && hashOk) {
              const report = await verifyCapturedArtifact(snap.content, binding.source.sha256!)
              binding.validation = { at, actor, mode: 'captured', sha256: report.sha256, checks: report.checks, ok: report.ok }
              binding.verdict = report.ok ? 'pass-captured' : 'reconfirm-required'
              if (report.ok) validated += 1
              else pendingBindingIds.push(binding.bindingId)
              continue
            }
          }

          // 原申请记载“清理前未实际取得旧依赖来源”，或快照不可核对：
          // 不得用当前同名脚本自动顶替，必须重新确认可读发布。
          binding.verdict = 'reconfirm-required'
          pendingBindingIds.push(binding.bindingId)
        }

        app.revision += 1
        if (pendingBindingIds.length === 0) {
          app.status = '验收通过'
          app.acceptedAt = at
          app.acceptedBy = actor
          app.events.push({
            at,
            actor,
            type: 'accept',
            message: `按下验收：${app.bindings.length} 个依赖均按原申请留存的旧资源可核对来源（或已显式重新确认的发布）继续验证通过`,
            fromStatus: '需重新确认',
            toStatus: '验收通过',
            revision: app.revision,
          })
          for (const binding of app.bindings) {
            const item = draft.checklist.find((c) => c.checklistId === binding.checklistId)
            if (item && item.applicationId === app.applicationId) {
              item.status = '复查通过'
              item.updatedAt = at
            }
          }
          return { ok: true, application: app, validatedBindings: validated } as AcceptOutcome
        }

        app.status = '需重新确认'
        app.events.push({
          at,
          actor,
          type: 'accept-need-reconfirm',
          message: `按下验收：${pendingBindingIds.length} 个旧依赖在原申请中没有可核对的旧资源来源，不能由新版同名脚本替过；须重新确认一次可读发布（${pendingBindingIds.join('、')}）`,
          fromStatus: '待验收',
          toStatus: '需重新确认',
          revision: app.revision,
        })
        for (const bindingId of pendingBindingIds) {
          const binding = app.bindings.find((b) => b.bindingId === bindingId)
          const item = draft.checklist.find((c) => c.checklistId === binding?.checklistId)
          if (item && item.applicationId === app.applicationId) {
            item.status = '需重新确认'
            item.updatedAt = at
          }
        }
        return {
          ok: false,
          code: 'RECONFIRM_REQUIRED',
          message: '原复查暂不能按旧资源通过：存在未取得可核对来源的旧依赖，请对相应依赖执行「重新确认可读发布」后再次按下验收',
          application: app,
          pendingBindingIds,
        } as AcceptOutcome
      })
    } catch (error) {
      if (error instanceof ReviewConflictError) {
        return { ok: false, code: 'CONFLICT' as const, message: error.message }
      }
      throw error
    }
  }

  /* ----------------------------- 重新确认可读发布 ----------------------------- */

  async function reconfirmBinding(req: ReconfirmRequest): Promise<{ application: ReviewApplication; binding: ApplicationBinding }> {
    const reader = req.reader ?? defaultReader
    return store.mutate(async (draft) => {
      const app = draft.applications.find((a) => a.applicationId === req.applicationId)
      if (!app) throw new ReviewGateError('NOT_FOUND', `没有找到原复查申请 ${req.applicationId}`)
      const binding = app.bindings.find((b) => b.bindingId === req.bindingId)
      if (!binding) throw new ReviewGateError('BINDING_NOT_FOUND', `申请 ${req.applicationId} 中没有依赖 ${req.bindingId}`)
      if (app.status === '验收通过') throw new ReviewGateError('ALREADY_ACCEPTED', '申请已验收通过，无需重新确认')

      const target = pickReconfirmTarget(draft, binding, req.releaseId)
      if (target.script.cleaned) {
        throw new ReviewGateError(
          'SOURCE_CLEANED',
          `发布 ${target.release.version}（${target.release.releaseId}）中的同名分片 ${binding.name} 已被清理，不能作为可读发布重新确认`,
        )
      }

      let content = target.script.content
      let sha = target.script.sha256 ?? null
      if (content === undefined) {
        const read = await reader.read(target.script.url)
        if (read.status >= 400) {
          throw new ReviewGateError('SOURCE_UNREADABLE', `重新确认的发布资源不可读（HTTP ${read.status}）：${target.script.url}`)
        }
        content = read.text
      }
      const expectedSha = sha ?? await sha256Hex(content)
      const report = await verifyCapturedArtifact(content, expectedSha)
      sha = report.sha256

      const at = timestamp(req.now)
      draft.seq.snapshot += 1
      const snapshotId = `SNAP-${padSeq(draft.seq.snapshot, 4)}`
      draft.artifacts[snapshotId] = {
        snapshotId,
        sha256: sha,
        content,
        scriptPath: target.script.path,
        releaseId: target.release.releaseId,
        name: binding.name,
        createdAt: at,
        via: 'reconfirm',
      }

      binding.reconfirmation = {
        at,
        actor: req.actor,
        reason: req.reason?.trim() || '原申请缺少清理前取得的旧资源可核对来源，办理人显式重新确认可读发布',
        fromReleaseId: binding.releaseId,
        fromVersion: binding.releaseVersion,
        fromHash: binding.originalHash,
        releaseId: target.release.releaseId,
        releaseVersion: target.release.version,
        scriptPath: target.script.path,
        sha256: sha,
        snapshotId,
      }
      binding.verdict = report.ok ? 'pass-reconfirmed' : 'reconfirm-required'
      binding.validation = { at, actor: req.actor, mode: 'reconfirmed', sha256: sha, checks: report.checks, ok: report.ok }

      if (app.status === '需重新确认') app.status = '待验收'
      app.revision += 1
      app.events.push({
        at,
        actor: req.actor,
        type: 'reconfirm',
        message: `重新确认可读发布：${binding.name} 由旧发布 ${binding.releaseVersion}（${binding.originalHash?.slice(0, 12) ?? '无指纹'}）显式改绑到 ${target.release.version} / ${target.script.path}（${sha.slice(0, 12)}）；新版同名脚本不会自动替旧申请通过`,
        fromStatus: '需重新确认',
        toStatus: '待验收',
        revision: app.revision,
      })

      const item = draft.checklist.find((c) => c.checklistId === binding.checklistId)
      if (item && item.applicationId === app.applicationId) {
        item.status = '已提交申请'
        item.releaseId = target.release.releaseId
        item.releaseVersion = target.release.version
        item.contentHash = sha
        item.scriptPath = target.script.path
        item.updatedAt = at
      }
      return { application: app, binding }
    })
  }

  /** 列出某绑定可显式重新确认的仍可读同名脚本候选（跨发布，但必须显式选择）。 */
  function reconfirmCandidates(binding: ApplicationBinding): { releaseId: string; version: string; scriptPath: string; url: string; cleaned: boolean; hash: string | null }[] {
    const state = store.snapshot()
    const candidates: { releaseId: string; version: string; scriptPath: string; url: string; cleaned: boolean; hash: string | null }[] = []
    for (const release of state.releases) {
      for (const script of release.scripts) {
        if (script.name !== binding.name) continue
        candidates.push({
          releaseId: release.releaseId,
          version: release.version,
          scriptPath: script.path,
          url: script.url,
          cleaned: Boolean(script.cleaned || release.cleaned),
          hash: script.sha256 ?? null,
        })
      }
    }
    return candidates
  }

  /* ----------------------------- 清理旧分片（并发安全） ----------------------------- */

  async function cleanupRelease(req: CleanupRequest): Promise<CleanupRecord> {
    const actor = req.actor?.trim() || 'unknown'
    return store.mutate((draft) => {
      const release = draft.releases.find((r) => r.releaseId === req.releaseId)
      if (!release) throw new ReviewGateError('RELEASE_NOT_FOUND', `没有找到发布 ${req.releaseId}`)
      const at = timestamp(req.now)
      const targets = req.paths?.length
        ? release.scripts.filter((s) => req.paths!.includes(s.path) || req.paths!.includes(s.url))
        : release.scripts
      if (!targets.length) throw new ReviewGateError('NO_SHARDS', `发布 ${req.releaseId} 没有可清理的分片`)

      const identities = targets.map((script) => {
        script.cleaned = true
        script.cleanedAt = at
        script.cleanedBy = actor
        return { path: script.path, name: script.name, sha256: script.sha256 ?? null }
      })
      release.cleaned = true
      release.cleanedAt = at
      release.cleanedBy = actor
      release.cleanupNote = req.reason?.trim() || '旧发布分片清理'
      release.cleanedScriptPaths = Array.from(new Set([...(release.cleanedScriptPaths ?? []), ...targets.map((s) => s.path)]))

      draft.seq.ledger += 1
      const ledger: CleanupRecord = {
        ledgerId: `LEDG-${padSeq(draft.seq.ledger, 4)}`,
        releaseId: release.releaseId,
        releaseVersion: release.version,
        actor,
        at,
        reason: release.cleanupNote,
        identities,
      }
      draft.cleanupLedger.unshift(ledger)
      // 注意：刻意不修改 applications / bindings / artifacts / checklist ——
      // 另一人并发办理旧申请时，绑定仍指向清理前的固定身份与快照。
      return ledger
    })
  }

  /* ----------------------------- 页面观测导入 ----------------------------- */

  async function ingestObservations(pages: PageObservation[]): Promise<number> {
    return store.mutate((draft) => {
      for (const page of pages) {
        const idx = draft.observations.findIndex((p) => p.pageId === page.pageId)
        if (idx >= 0) draft.observations[idx] = page
        else draft.observations.push(page)
      }
      return draft.observations.length
    })
  }

  /* ----------------------------- 办理锁（并发办理） ----------------------------- */

  async function acquireLock(appId: string, actor: string): Promise<HandlingLock> {
    return store.mutate((draft) => {
      const app = draft.applications.find((a) => a.applicationId === appId)
      if (!app) throw new ReviewGateError('NOT_FOUND', `没有找到原复查申请 ${appId}`)
      if (app.lock && app.lock.actor !== actor) {
        throw new ReviewGateError('LOCKED', `复查 ${appId} 正由「${app.lock.actor}」办理，两个办理不能并发改写同一份原申请`)
      }
      const lock: HandlingLock = { actor, token: `lock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, startedAt: timestamp() }
      app.lock = lock
      app.revision += 1
      app.events.push({ at: lock.startedAt, actor, type: 'lock', message: `${actor} 开始办理该复查`, revision: app.revision })
      return lock
    })
  }

  async function releaseLock(appId: string, token: string): Promise<void> {
    await store.mutate((draft) => {
      const app = draft.applications.find((a) => a.applicationId === appId)
      if (app?.lock && (!token || app.lock.token === token)) app.lock = null
    })
  }

  function snapshot(): ReviewStoreShape {
    return store.snapshot()
  }

  return {
    store,
    ensureSeeded,
    resetScenario,
    retrieve,
    syncChecklist,
    submitApplication,
    acceptApplication,
    reconfirmBinding,
    reconfirmCandidates,
    cleanupRelease,
    ingestObservations,
    acquireLock,
    releaseLock,
    snapshot,
    // 场景常量便于 UI / 测试使用
    scenarioIds: { OLD_RELEASE_ID, NEW_RELEASE_ID, SEED_APPLICATION_ID: 'REV-20251121-02', SEED_RESULT_ID: 'RET-20251121-02' },
  }
}

export type ReviewApi = ReturnType<typeof createReviewApi>

/** 浏览器工作台使用的单例（localStorage 持久化）。 */
export const reviewApi: ReviewApi = createReviewApi()

/* --------------------------- 纯装配辅助函数 --------------------------- */

function buildChecklistFromRecord(record: RetrievalRecord, at: string): ChecklistItem[] {
  return record.retrieval.dependencies.map((dep, index) => ({
    checklistId: `CHK-TMP-${record.retrieval.resultId}-${index}`,
    depId: dep.depId,
    resultId: record.retrieval.resultId,
    resultRevision: record.retrieval.revision,
    scriptName: dep.name,
    scriptPath: dep.scriptPath,
    releaseId: dep.releaseId,
    releaseVersion: dep.releaseVersion,
    contentHash: dep.sha256,
    loadPhase: dep.loadPhase,
    firstOpenShared: dep.firstOpenShared,
    selected: false,
    status: '待复查' as const,
    createdAt: at,
    updatedAt: at,
  }))
}

function buildApplicationFromRecord(args: {
  appId: string
  title: string
  applicant: string
  createdAt: string
  record: RetrievalRecord
  selectedDepIds: string[]
  checklistByIdDep: Map<string, ChecklistItem>
  snapshotIds: Record<string, string>
  artifacts: ReviewStoreShape['artifacts']
  revision: number
}): ReviewApplication {
  const { appId, title, applicant, createdAt, record, selectedDepIds, checklistByIdDep, snapshotIds, artifacts, revision } = args
  const bindings: ApplicationBinding[] = selectedDepIds.map((depId, index) => {
    const dep = record.retrieval.dependencies.find((d) => d.depId === depId)!
    const checklist = checklistByIdDep.get(depId)
    const snapshotId = record.snapshotIds[depId] ?? snapshotIds[depId]
    const artifact = snapshotId ? artifacts[snapshotId] : undefined
    const captured = Boolean(dep.obtained && dep.sha256 && artifact)
    return {
      bindingId: `${appId}-B${String(index + 1).padStart(2, '0')}`,
      checklistId: checklist?.checklistId ?? `CHK-TMP-${record.retrieval.resultId}-${depId}`,
      depId,
      name: dep.name,
      scriptPath: dep.scriptPath,
      releaseId: dep.releaseId,
      releaseVersion: dep.releaseVersion,
      originalHash: dep.sha256,
      source: captured
        ? {
            state: 'captured',
            sha256: dep.sha256 ?? artifact?.sha256,
            snapshotId: snapshotId!,
            obtainedAt: dep.capturedAt ?? createdAt,
            via: 'retrieval',
          }
        : { state: 'not-obtained' },
      verdict: 'pending',
    }
  })

  const releaseIds = Array.from(new Set(bindings.map((b) => b.releaseId)))
  return {
    applicationId: appId,
    title,
    applicant,
    createdAt,
    status: '待验收',
    sourceResultId: record.retrieval.resultId,
    sourceResultRevision: record.retrieval.revision,
    sourceEntryModule: record.retrieval.entry.entryModule,
    treeRowId: record.retrieval.entry.rowId,
    bindings,
    releaseIds,
    revision,
    events: [
      {
        at: createdAt,
        actor: applicant,
        type: 'submit',
        message: `工程师基于检索结果 ${record.retrieval.resultId}（第 ${record.retrieval.revision} 版）勾选 ${bindings.length} 个已选依赖提交复查`,
        toStatus: '待验收',
        revision,
      },
    ],
    lock: null,
  }
}

function pickReconfirmTarget(
  draft: ReviewStoreShape,
  binding: ApplicationBinding,
  preferredReleaseId?: string,
): { release: ReviewStoreShape['releases'][number]; script: ReviewStoreShape['releases'][number]['scripts'][number] } {
  const sameName = (script: ReviewStoreShape['releases'][number]['scripts'][number]) => script.name === binding.name
  if (preferredReleaseId) {
    const release = draft.releases.find((r) => r.releaseId === preferredReleaseId)
    if (!release) throw new ReviewGateError('RELEASE_NOT_FOUND', `没有找到发布 ${preferredReleaseId}`)
    const script = release.scripts.find(sameName) ?? release.scripts.find((s) => s.path === binding.scriptPath)
    if (!script) throw new ReviewGateError('SCRIPT_NOT_FOUND', `发布 ${release.version} 中没有同名脚本 ${binding.name}`)
    return { release, script }
  }
  const original = draft.releases.find((r) => r.releaseId === binding.releaseId)
  const originalScript = original?.scripts.find((s) => s.path === binding.scriptPath)
  if (original && originalScript && !originalScript.cleaned && !original.cleaned) {
    return { release: original, script: originalScript }
  }
  const candidates = draft.releases.flatMap((r) => r.scripts.filter(sameName).map((s) => ({ r, s })))
  const readable = candidates.filter(({ r, s }) => !s.cleaned && !r.cleaned)
  const hint = candidates
    .map(({ r, s }) => `${r.releaseId}@${r.version} ${s.path}${s.cleaned || r.cleaned ? '（已清理）' : '（可读）'}`)
    .join('；')
  throw new ReviewGateError(
    'RECONFIRM_CHOICE_REQUIRED',
    `原发布 ${binding.releaseVersion} 的旧分片 ${binding.name} 已清理或不可读，不能自动改用现有同名脚本；请显式选择一个仍可读的发布重新确认。候选：${hint || '无'}`,
  )
}

/** 把复查 API 挂到 window，供浏览器自动化 / 外部校验脚本直接驱动与断言。 */
export function installReviewGlobalApi(api: ReviewApi = reviewApi): void {
  if (typeof window === 'undefined') return
  const w = window as Window & { __PERF_DESK_REVIEW__?: ReviewApi }
  w.__PERF_DESK_REVIEW__ = api
}