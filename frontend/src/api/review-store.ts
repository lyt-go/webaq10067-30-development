/**
 * 发布依赖复查的本地持久化层（存储适配器可注入，浏览器用 localStorage，
 *  Node 自测用内存实现）。
 *
 * 关键不变量：
 *  - 检索结果、待复查清单、原复查申请、不可变资源快照、清理台账分实体存放；
 *  - 申请绑定按 releaseId + 发布内路径 + 内容指纹固定旧资源身份，
 *    绝不只存文件名；
 *  - 已取得的旧资源正文写入 artifacts，清理旧分片只改发布登记/台账，
 *    不删除申请引用的快照；
 *  - 所有写操作经串行队列 + 实体 revision CAS，支撑并发办理。
 */
import type { DependencyRetrieval, PageObservation, ReleasePublication } from '@/domain/release-deps'

export const REVIEW_STORAGE_KEY = 'perf-profile-desk:release-review:v1'
export const REVIEW_SEED_VERSION = 'scenario-2025-11-21-v1'

export interface KVStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function memoryStorage(): KVStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  }
}

export interface ArtifactSnapshot {
  snapshotId: string
  sha256: string
  content: string
  scriptPath: string
  releaseId: string
  name: string
  createdAt: string
  /** 来源说明：retrieval / browser-observation / seed / reconfirm */
  via: string
}

export type ChecklistStatus = '待复查' | '已提交申请' | '复查通过' | '需重新确认' | '已撤回'

export interface ChecklistItem {
  checklistId: string
  /** 关联的拆包分片模块行 id（如能对应） */
  chunkRowId?: number
  depId: string
  resultId: string
  resultRevision: number
  scriptName: string
  scriptPath: string
  releaseId: string
  releaseVersion: string
  contentHash: string | null
  loadPhase: string
  firstOpenShared: boolean
  selected: boolean
  status: ChecklistStatus
  applicationId?: string
  createdAt: string
  updatedAt: string
  note?: string
}

export type BindingSourceState = 'captured' | 'not-obtained'

export interface BindingSourceEvidence {
  state: BindingSourceState
  sha256?: string
  snapshotId?: string
  obtainedAt?: string
  via?: 'retrieval' | 'browser-observation' | 'seed' | 'reconfirm'
}

export type BindingVerdict = 'pending' | 'pass-captured' | 'reconfirm-required' | 'pass-reconfirmed' | 'rejected'

export interface ArtifactCheckResult {
  name: string
  ok: boolean
  detail: string
}

export interface BindingValidation {
  at: string
  actor: string
  mode: 'captured' | 'reconfirmed'
  sha256: string
  checks: ArtifactCheckResult[]
  ok: boolean
}

export interface ReconfirmationRecord {
  at: string
  actor: string
  reason: string
  fromReleaseId: string
  fromVersion: string
  fromHash: string | null
  releaseId: string
  releaseVersion: string
  scriptPath: string
  sha256: string
  snapshotId: string
}

export interface ApplicationBinding {
  bindingId: string
  checklistId: string
  depId: string
  name: string
  scriptPath: string
  releaseId: string
  releaseVersion: string
  /** 申请所指旧资源的指纹（上一版检索结果） */
  originalHash: string | null
  /** 原申请对“旧依赖是否已实际取得可核对来源”的记载 —— 分支判定依据 */
  source: BindingSourceEvidence
  verdict: BindingVerdict
  validation?: BindingValidation
  reconfirmation?: ReconfirmationRecord
}

export type ApplicationStatus = '待验收' | '验收通过' | '需重新确认' | '已撤回'

export interface ApplicationEvent {
  at: string
  actor: string
  type: string
  message: string
  fromStatus?: ApplicationStatus
  toStatus?: ApplicationStatus
  revision: number
}

export interface HandlingLock {
  actor: string
  token: string
  startedAt: string
}

export interface ReviewApplication {
  applicationId: string
  title: string
  applicant: string
  createdAt: string
  status: ApplicationStatus
  /** 原申请依据的检索结果（上一版）身份与版本 */
  sourceResultId: string
  sourceResultRevision: number
  sourceEntryModule: string
  treeRowId?: number
  bindings: ApplicationBinding[]
  /** 同一次办理涉及的全部发布 */
  releaseIds: string[]
  revision: number
  events: ApplicationEvent[]
  lock?: HandlingLock | null
  acceptedAt?: string
  acceptedBy?: string
}

export interface CleanupIdentity {
  path: string
  name: string
  sha256?: string | null
}

export interface CleanupRecord {
  ledgerId: string
  releaseId: string
  releaseVersion: string
  actor: string
  at: string
  reason: string
  identities: CleanupIdentity[]
}

export interface RetrievalRecord {
  retrieval: DependencyRetrieval
  /** 检索时取得的快照 id 映射 depId -> snapshotId */
  snapshotIds: Record<string, string>
}

export interface ReviewStoreShape {
  seedVersion: string
  storeRevision: number
  releases: ReleasePublication[]
  retrievals: RetrievalRecord[]
  checklist: ChecklistItem[]
  applications: ReviewApplication[]
  artifacts: Record<string, ArtifactSnapshot>
  cleanupLedger: CleanupRecord[]
  observations: PageObservation[]
  seq: { retrieval: number; checklist: number; application: number; ledger: number; snapshot: number }
}

export function createEmptyStore(): ReviewStoreShape {
  return {
    seedVersion: '',
    storeRevision: 0,
    releases: [],
    retrievals: [],
    checklist: [],
    applications: [],
    artifacts: {},
    cleanupLedger: [],
    observations: [],
    seq: { retrieval: 0, checklist: 0, application: 0, ledger: 0, snapshot: 0 },
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 同步 JSON 存储 + 串行写队列。业务服务的每个用例都通过 `mutate`
 * 在读-改-写临界区内完成，避免两个办理并发时互相覆盖。
 */
export class ReviewStore {
  private storage: KVStorage
  private key: string
  private state: ReviewStoreShape
  private lastRaw: string | null
  private chain: Promise<unknown> = Promise.resolve()

  constructor(storage?: KVStorage, key: string = REVIEW_STORAGE_KEY) {
    this.storage = storage ?? defaultBrowserStorage()
    this.key = key
    this.lastRaw = this.storage.getItem(this.key)
    this.state = this.parse(this.lastRaw)
  }

  private parse(raw: string | null): ReviewStoreShape {
    if (!raw) return createEmptyStore()
    try {
      const parsed = JSON.parse(raw) as ReviewStoreShape
      return { ...createEmptyStore(), ...parsed, seq: { ...createEmptyStore().seq, ...(parsed.seq ?? {}) } }
    } catch {
      return createEmptyStore()
    }
  }

  /** 其他标签页 / 办理上下文可能已写入；每个临界区开始前对齐到最新持久化状态。 */
  private reloadIfExternalChange(): void {
    const raw = this.storage.getItem(this.key)
    if (raw !== this.lastRaw) {
      this.lastRaw = raw
      this.state = this.parse(raw)
    }
  }

  snapshot(): ReviewStoreShape {
    return clone(this.state)
  }

  get raw(): ReviewStoreShape {
    return this.state
  }

  /** 排队执行一次读-改-写；mutator 直接修改 draft 并返回结果。 */
  async mutate<T>(mutator: (draft: ReviewStoreShape) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      this.reloadIfExternalChange()
      const draft = clone(this.state)
      const result = await mutator(draft)
      draft.storeRevision += 1
      this.state = draft
      this.persist()
      return result
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  /** 只读排队，保证看到的是已提交状态。 */
  async read<T>(reader: (state: ReviewStoreShape) => T): Promise<T> {
    await this.chain
    this.reloadIfExternalChange()
    return reader(this.state)
  }

  private persist(): void {
    const raw = JSON.stringify(this.state)
    this.lastRaw = raw
    try {
      this.storage.setItem(this.key, raw)
    } catch {
      // localStorage 配额 / 隐私模式下退化为内存态，不阻断办理
    }
  }

  replaceAll(next: ReviewStoreShape): void {
    this.state = clone(next)
    this.persist()
  }

  reset(): ReviewStoreShape {
    const fresh = createEmptyStore()
    this.state = fresh
    this.lastRaw = null
    try {
      this.storage.removeItem(this.key)
    } catch {
      /* ignore */
    }
    return clone(fresh)
  }
}

function defaultBrowserStorage(): KVStorage {
  if (typeof window !== 'undefined' && window.localStorage) {
    return {
      getItem: (key) => window.localStorage.getItem(key),
      setItem: (key, value) => window.localStorage.setItem(key, value),
      removeItem: (key) => window.localStorage.removeItem(key),
    }
  }
  return memoryStorage()
}

export class ReviewConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewConflictError'
  }
}

export class ReviewGateError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ReviewGateError'
    this.code = code
  }
}

export function nowIso(now?: string | Date): string {
  if (!now) return new Date().toISOString()
  return typeof now === 'string' ? new Date(now).toISOString() : now.toISOString()
}

export function padSeq(value: number, width = 4): string {
  return String(value).padStart(width, '0')
}
