/**
 * 独立发布依赖检索（纯领域核心，不依赖 Vue / localStorage / DOM）。
 *
 * 与摇树模块里“拿入口名去资源捆包表做 includes 模糊匹配”不同，这里只依据
 * 「实际发布资源」本身：读取入口脚本的真实文本，解析静态 / 动态 import，
 * 沿模块图定位本次引用的脚本依赖，并按真实加载时机区分：
 *   - first-open：页面首开即随静态图 / HTML <script> 取得（首开共用只能来自这一类）
 *   - on-click ：点击等交互后才 dynamic import 的剖面请求（不得计入首开共用）
 *
 * 资源身份按「发布 + 发布内逻辑路径 + 内容指纹」固定，同名脚本在不同发布中
 * 是不同依赖，绝不能用文件名互相顶替。
 */

export type LoadPhase = 'first-open' | 'on-click' | 'later' | 'unknown'
export type ImportKind = 'html-tag' | 'static' | 'dynamic' | 'entry'

export interface ResourceRead {
  text: string
  status: number
  url: string
}

/** 可注入的资源读取器：浏览器里用全局 fetch，测试里用内存/文件读取器。 */
export interface ResourceReader {
  read(url: string): Promise<ResourceRead>
}

export interface PublishedScript {
  /** 发布内逻辑路径（不含前导斜杠与查询串），如 pub/v1/profile.js */
  path: string
  /** 文件名，如 profile.js（同名判定仅作提示，不作身份） */
  name: string
  /** 实际读取 URL */
  url: string
  releaseId: string
  releaseVersion: string
  /** 发布登记中留存的文本（登记型来源一定有；实时抓取在 captureContent 时填入） */
  content?: string
  sha256?: string | null
  /** 对应的摇树入口模块（如 src/pages/Product.ts），用于把摇树记录映射到发布入口 */
  treeEntry?: string
  /** 登记的加载阶段（可被真实页面观测覆盖） */
  phase?: LoadPhase
  importKind?: ImportKind
  trigger?: string
  cleaned?: boolean
  cleanedAt?: string
  cleanedBy?: string
}

export interface ReleasePublication {
  releaseId: string
  version: string
  publishedAt: string
  /** 发布根 URL / 路径，如 /pub/v1/  */
  baseUrl: string
  current: boolean
  cleaned: boolean
  cleanedAt?: string
  cleanedBy?: string
  cleanupNote?: string
  /** 被清理的分片逻辑路径（清理台账的权威来源之一） */
  cleanedScriptPaths?: string[]
  scripts: PublishedScript[]
}

export interface ScriptRequestObservation {
  pageId: string
  url: string
  path: string
  name: string
  phase: LoadPhase
  trigger?: string
  initiator?: string
  status?: number
  fromCache?: boolean
  /** 浏览器当时是否真正取得了响应体 */
  obtained: boolean
  sha256?: string | null
  observedAt?: string
}

export interface PageObservation {
  pageId: string
  pageName: string
  url: string
  observedAt: string
  requests: ScriptRequestObservation[]
}

export interface SharedFirstOpen {
  /** 资源逻辑键（跨页一致的发布内路径） */
  key: string
  path: string
  name: string
  pages: string[]
  pageNames: string[]
  releaseId?: string
}

export interface LocatedDependency {
  /** 稳定身份：releaseId::path；未识别发布时为 live::key */
  depId: string
  scriptPath: string
  name: string
  url: string
  releaseId: string
  releaseVersion: string
  /** 实际取得内容的指纹；仅定位、未取得时为 null */
  sha256: string | null
  /** 本次检索是否真正取得了该依赖的可核对内容 */
  obtained: boolean
  capturedAt?: string
  /** 不可变内容快照 id（由持久化层登记 artifacts 后回填） */
  snapshotId?: string
  loadPhase: LoadPhase
  importKind: ImportKind
  trigger?: string
  /** 本次引用的入口原始值 */
  viaEntry: string
  importerPath?: string
  /** 是否为两个（或以上）页面首开共同使用 */
  firstOpenShared: boolean
  sharedPages: string[]
  /** 各页面观测到的阶段 */
  pagePhases: Record<string, LoadPhase>
  /** 其他发布中的同名脚本 depId（仅提示，禁止互相替代） */
  sameNamePeers: string[]
  warnings: string[]
}

export interface EntryRef {
  moduleKey?: string
  rowId?: number
  treeRegistrationId?: string
  /** 摇树结果里的入口模块原文 */
  entryModule: string
  /** 解析到的实际发布入口 URL / 逻辑路径 */
  resolvedUrl?: string
  releaseId?: string
}

export interface RetrievalStats {
  scriptsLocated: number
  firstOpen: number
  onClick: number
  sharedFirstOpen: number
  captured: number
  unreadable: number
}

export interface DependencyRetrieval {
  resultId: string
  /** 同一入口的检索版本号：工程师可能基于“上一版”结果提交复查 */
  revision: number
  entry: EntryRef
  queriedAt: string
  mode: 'live-http' | 'registry' | 'mixed'
  releases: { releaseId: string; version: string; baseUrl: string }[]
  dependencies: LocatedDependency[]
  pages: PageObservation[]
  sharedFirstOpen: SharedFirstOpen[]
  /** 仅在点击后出现的脚本名（剖面请求等） */
  clickOnly: string[]
  unreadable: { url: string; reason: string }[]
  warnings: string[]
  stats: RetrievalStats
}

export interface RetrieveParams {
  /** 入口原始引用：摇树入口模块 / 逻辑路径 / 完整 URL */
  input: string
  mode?: 'registry' | 'live' | 'auto'
  /** 登记型发布资源（内置两版场景或外部发布登记） */
  releases?: ReleasePublication[]
  /** 实时读取器；缺省在浏览器环境使用全局 fetch */
  reader?: ResourceReader
  /** 禁用缓存打开两个页面后记录的真实请求观测 */
  pages?: PageObservation[]
  /** 是否继续抓取并留存每个依赖的内容（false = 仅按入口 import 定位，不取得旧依赖来源） */
  captureContent?: boolean
  resultId?: string
  revision?: number
  now?: string
  entryMeta?: Omit<EntryRef, 'entryModule' | 'resolvedUrl' | 'releaseId'>
  /** live 模式的发布根（相对路径如 /pub/v2/ 或完整 origin） */
  baseUrl?: string
}

export interface RetrieveOutput {
  retrieval: DependencyRetrieval
  /** depId -> 实际取得的脚本文本（供持久化层写入不可变快照） */
  contents: Record<string, string>
}

/* ------------------------------- 基础工具 ------------------------------- */

export function stripQuery(value: string): string {
  return value.split('?')[0].split('#')[0]
}

/** posix 风格路径归一化（处理 ./ 与 ../） */
export function normalizeLogicalPath(value: string): string {
  const raw = stripQuery(value).replace(/\\/g, '/')
  const isAbsolute = raw.startsWith('/')
  const parts = raw.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else if (!isAbsolute) out.push('..')
      continue
    }
    out.push(part)
  }
  return (isAbsolute ? '/' : '') + out.join('/')
}

export function basenameOf(pathOrUrl: string): string {
  const clean = stripQuery(pathOrUrl)
  const segments = clean.replace(/\\/g, '/').split('/').filter(Boolean)
  return segments[segments.length - 1] || clean
}

/** 跨来源统一的资源键：路径名归一化（保留发布目录前缀，因此 v1/v2 同名脚本不同键） */
export function resourceKey(pathOrUrl: string): string {
  const clean = stripQuery(pathOrUrl)
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    try {
      return normalizeLogicalPath(new URL(clean).pathname).replace(/^\/+/, '')
    } catch {
      return normalizeLogicalPath(clean).replace(/^\/+/, '')
    }
  }
  return normalizeLogicalPath(clean).replace(/^\/+/, '')
}

/** 把相对说明符按导入者位置解析为逻辑路径（无主导斜杠） */
export function resolveLogicalSpecifier(specifier: string, importerLogicalPath: string): string | null {
  const spec = specifier.trim()
  if (!spec || /^[a-z][a-z0-9+.-]*:/i.test(spec) && !/^file:/i.test(spec)) {
    // http(s)/data/blob 等绝对 URI 不当作发布内分片
    if (/^https?:\/\//i.test(spec)) return resourceKey(spec)
    return null
  }
  if (spec.startsWith('/')) return normalizeLogicalPath(spec).replace(/^\/+/, '')
  const dir = importerLogicalPath.includes('/')
    ? importerLogicalPath.slice(0, importerLogicalPath.lastIndexOf('/') + 1)
    : ''
  return normalizeLogicalPath(dir + spec).replace(/^\/+/, '')
}

export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('')
  }
  // 极端环境下的同步兜底（Node 18+/现代浏览器均有 crypto.subtle）
  let h1 = 0x811c9dc5
  let h2 = 0x1000193
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ ((code + i) & 0xff), 0x85ebca6b) >>> 0
  }
  return `fnv1a-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

/* ----------------------------- import 解析 ----------------------------- */

export interface ParsedImport {
  specifier: string
  kind: 'static' | 'dynamic'
  /** 在源码中的字符位置，便于去重/定位 */
  index: number
}

const STATIC_IMPORT_RE = /(?:^|[\s;}])(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|[\s;}])import\s*['"]([^'"]+)['"]/g
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g

/** 从真实脚本文本中解析静态与动态 import（足够覆盖本工作台的 ESM 产物）。 */
export function parseModuleImports(source: string): ParsedImport[] {
  const found: ParsedImport[] = []
  const seen = new Set<string>()
  const push = (specifier: string, kind: 'static' | 'dynamic', index: number) => {
    const dedupeKey = `${kind}:${specifier}:${index}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    found.push({ specifier, kind, index })
  }
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const specifier = match[1] ?? match[2]
    if (specifier) push(specifier, 'static', match.index ?? 0)
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_RE)) {
    if (match[1]) push(match[1], 'dynamic', match.index ?? 0)
  }
  return found.sort((a, b) => a.index - b.index)
}

/** 解析 HTML 中直接声明的 <script type="module" src="..."> */
export function parseHtmlModuleScripts(html: string): string[] {
  const result: string[] = []
  const re = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi
  for (const match of html.matchAll(re)) {
    const tag = match[0]
    if (/type\s*=\s*["']module["']/i.test(tag)) result.push(match[1])
  }
  return result
}

export function isRelativeSpecifier(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/')
}

/* --------------------------- 页面观测 / 共用 --------------------------- */

export interface SharedComputeResult {
  sharedFirstOpen: SharedFirstOpen[]
  clickOnly: string[]
  /** key -> 各页面阶段 */
  phaseByKey: Map<string, Record<string, LoadPhase>>
  requestByKey: Map<string, ScriptRequestObservation>
}

/**
 * 依据禁用缓存后的真实页面请求观测，计算「首开共同使用」。
 * 只有同一资源键在两个及以上页面都以 first-open 阶段出现才算共用；
 * 点击后才请求的剖面脚本即使同名同路径也被排除。
 */
export function computeSharedFirstOpen(pages: PageObservation[]): SharedComputeResult {
  const phaseByKey = new Map<string, Record<string, LoadPhase>>()
  const requestByKey = new Map<string, ScriptRequestObservation>()
  const nameByKey = new Map<string, { path: string; name: string; releaseId?: string }>()

  for (const page of pages) {
    for (const req of page.requests) {
      const key = resourceKey(req.url || req.path)
      if (!key) continue
      const phases = phaseByKey.get(key) ?? {}
      // 同一页面同一资源若有多条记录，首开阶段优先
      const previous = phases[page.pageId]
      if (!previous || (previous === 'on-click' && req.phase === 'first-open')) {
        phases[page.pageId] = req.phase
      }
      phaseByKey.set(key, phases)
      if (!requestByKey.has(key)) requestByKey.set(key, req)
      if (!nameByKey.has(key)) {
        nameByKey.set(key, { path: key, name: req.name || basenameOf(req.url || req.path) })
      }
    }
  }

  const sharedFirstOpen: SharedFirstOpen[] = []
  const clickOnlySet = new Set<string>()
  for (const [key, phases] of phaseByKey) {
    const firstOpenPages = Object.entries(phases).filter(([, phase]) => phase === 'first-open').map(([pageId]) => pageId)
    const meta = nameByKey.get(key)!
    const req = requestByKey.get(key)!
    if (firstOpenPages.length >= 2) {
      const pageNames = pages.filter((p) => firstOpenPages.includes(p.pageId)).map((p) => p.pageName)
      sharedFirstOpen.push({
        key,
        path: meta.path,
        name: meta.name,
        pages: firstOpenPages,
        pageNames,
        releaseId: inferReleaseId(key, pages, req),
      })
    }
    const allPhases = Object.values(phases)
    if (allPhases.every((phase) => phase === 'on-click')) {
      clickOnlySet.add(meta.name)
    } else if (allPhases.includes('on-click') && !firstOpenPages.length) {
      clickOnlySet.add(meta.name)
    }
  }

  return {
    sharedFirstOpen: sharedFirstOpen.sort((a, b) => a.key.localeCompare(b.key)),
    clickOnly: [...new Set([...clickOnlySet])].sort(),
    phaseByKey,
    requestByKey,
  }
}

function inferReleaseId(key: string, pages: PageObservation[], req: ScriptRequestObservation): string | undefined {
  const marker = key.split('/')[0] === 'pub' && key.split('/')[1] ? `rel-dir-${key.split('/')[1]}` : undefined
  if (marker) return marker
  void pages
  void req
  return undefined
}

/* ----------------------------- 发布索引 ----------------------------- */

export interface ReleaseIndexEntry {
  release: ReleasePublication
  script: PublishedScript
  key: string
}

export function buildReleaseIndex(releases: ReleasePublication[]): Map<string, ReleaseIndexEntry> {
  const index = new Map<string, ReleaseIndexEntry>()
  for (const release of releases) {
    for (const script of release.scripts) {
      const key = resourceKey(script.path || script.url)
      index.set(key, { release, script, key })
      // 同时登记 URL 路径键
      if (script.url) index.set(resourceKey(script.url), { release, script, key })
    }
  }
  return index
}

/** 在发布登记中按摇树入口原文找实际发布入口（treeEntry / 路径 / 文件名）。 */
export function resolveRegistryEntry(
  input: string,
  releases: ReleasePublication[],
): { release: ReleasePublication; script: PublishedScript } | null {
  const raw = input.trim()
  const key = resourceKey(raw)
  const name = basenameOf(raw)
  let fallback: { release: ReleasePublication; script: PublishedScript } | null = null
  for (const release of releases) {
    for (const script of release.scripts) {
      if (script.treeEntry && script.treeEntry.trim() === raw) return { release, script }
      if (resourceKey(script.path) === key || resourceKey(script.url) === key) return { release, script }
      if (script.name === name && (script.importKind === 'entry' || script.phase === 'first-open' || script.treeEntry)) {
        fallback = { release, script }
      }
    }
  }
  return fallback
}

/* ----------------------------- 模块图遍历 ----------------------------- */

interface GraphNode {
  key: string
  specifier: string
  kind: ImportKind
  phase: LoadPhase
  importerKey?: string
  trigger?: string
  text?: string
  status?: number
  unreadableReason?: string
  depth: number
}

interface WalkEnv {
  resolve(specifier: string, importerKey: string): string | null
  read(key: string): Promise<{ text: string; status: number }>
  captureContent: boolean
  maxDepth?: number
  triggerBySpecifier?: (specifier: string) => string | undefined
}

async function walkGraph(rootKey: string, rootText: string | undefined, env: WalkEnv): Promise<GraphNode[]> {
  const nodes: GraphNode[] = []
  const byKey = new Map<string, GraphNode>()
  const queue: { key: string; text?: string; depth: number; from?: string; edge?: ParsedImport }[] = [
    { key: rootKey, text: rootText, depth: 0 },
  ]
  const maxDepth = env.maxDepth ?? 12

  while (queue.length) {
    const task = queue.shift()!
    const existing = byKey.get(task.key)
    if (existing && existing.text !== undefined && task.text === undefined) {
      // 已抓取过内容，仅补充边信息
    }
    let text = task.text
    let status: number | undefined
    let unreadableReason: string | undefined
    if (text === undefined) {
      if (!env.captureContent && task.depth > 0) {
        // 仅定位模式：不取得依赖内容
        const stub: GraphNode = {
          key: task.key,
          specifier: task.edge?.specifier ?? task.key,
          kind: task.edge?.kind === 'dynamic' ? 'dynamic' : 'static',
          phase: task.edge?.kind === 'dynamic' ? 'on-click' : 'first-open',
          importerKey: task.from,
          trigger: task.edge?.kind === 'dynamic' ? env.triggerBySpecifier?.(task.edge.specifier) : undefined,
          depth: task.depth,
        }
        nodes.push(stub)
        byKey.set(task.key, stub)
        continue
      }
      const read = await env.read(task.key)
      text = read.text
      status = read.status
      if (read.status >= 400 || text === null) {
        unreadableReason = `实际发布资源不可读（HTTP ${read.status}）`
      }
    }

    const edgeKind: ImportKind = task.edge?.kind === 'dynamic' ? 'dynamic' : task.edge ? 'static' : 'entry'
    const phase: LoadPhase = task.edge?.kind === 'dynamic' ? 'on-click' : 'first-open'
    const node: GraphNode = {
      key: task.key,
      specifier: task.edge?.specifier ?? task.key,
      kind: edgeKind,
      phase,
      importerKey: task.from,
      trigger: task.edge?.kind === 'dynamic' ? env.triggerBySpecifier?.(task.edge.specifier) : undefined,
      text: unreadableReason ? undefined : text,
      status,
      unreadableReason,
      depth: task.depth,
    }
    if (byKey.has(task.key)) {
      const prev = byKey.get(task.key)!
      // 静态与动态都可达时，首开阶段优先，但保留动态标记信息
      if (prev.phase === 'first-open' || node.phase === 'first-open') prev.phase = 'first-open'
      if (node.kind === 'dynamic' && prev.kind !== 'entry') prev.kind = prev.kind === 'static' ? 'static' : prev.kind
      if (node.unreadableReason) prev.unreadableReason = node.unreadableReason
      if (node.text !== undefined) prev.text = node.text
      continue
    }
    byKey.set(task.key, node)
    nodes.push(node)

    if (!node.text || task.depth >= maxDepth) continue
    const imports = parseModuleImports(node.text)
    for (const imp of imports) {
      const resolved = env.resolve(imp.specifier, task.key)
      if (!resolved) continue
      if (byKey.has(resolved) || queue.some((q) => q.key === resolved)) continue
      queue.push({ key: resolved, depth: task.depth + 1, from: task.key, edge: imp })
    }
  }
  return nodes
}

/* ----------------------------- 主检索入口 ----------------------------- */

export interface DefaultFetchReaderOptions {
  baseUrl?: string
}

/** 浏览器/Node 18+ 通用的 fetch 读取器。 */
export function createFetchReader(options: DefaultFetchReaderOptions = {}): ResourceReader {
  return {
    async read(url: string): Promise<ResourceRead> {
      const target = resolveLiveUrl(url, options.baseUrl)
      const response = await fetch(target, { cache: 'no-store' })
      const text = await response.text()
      return { text, status: response.status, url: response.url || target }
    },
  }
}

export function resolveLiveUrl(input: string, baseUrl?: string): string {
  if (/^https?:\/\//i.test(input) || input.startsWith('data:') || input.startsWith('blob:')) return input
  const origin =
    typeof globalThis !== 'undefined'
      ? (globalThis as { location?: { origin?: string } }).location?.origin
      : undefined
  const base: string = baseUrl ?? origin ?? 'http://127.0.0.1:5173/'
  try {
    return new URL(input, base.endsWith('/') ? base : `${base}/`).toString()
  } catch {
    return input
  }
}

function makeResultId(now: Date, seq: number): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `RET-${y}${m}${d}-${String(seq).padStart(2, '0')}`
}

let fallbackSeq = 0

export async function retrievePublishedDependencies(params: RetrieveParams): Promise<RetrieveOutput> {
  const now = params.now ? new Date(params.now) : new Date()
  const resultId = params.resultId ?? makeResultId(now, ++fallbackSeq)
  const revision = params.revision ?? 1
  const pages = params.pages ?? []
  const releases = params.releases ?? []
  const captureContent = params.captureContent !== false
  const shared = computeSharedFirstOpen(pages)
  const releaseIndex = buildReleaseIndex(releases)
  const warnings: string[] = []
  const unreadable: { url: string; reason: string }[] = []
  const contents: Record<string, string> = {}

  const mode: DependencyRetrieval['mode'] =
    params.mode === 'live' ? 'live-http' : params.mode === 'registry' ? 'registry' : releases.length ? 'registry' : 'live-http'

  const entry: EntryRef = {
    ...params.entryMeta,
    entryModule: params.input,
  }

  let nodes: GraphNode[] = []
  let usedMode = mode

  if (mode === 'registry') {
    const matched = resolveRegistryEntry(params.input, releases)
    if (!matched) {
      warnings.push(`入口“${params.input}”未在任何发布登记中解析到实际发布脚本，改为实时发布地址检索`)
      usedMode = 'live-http'
    } else {
      const { release, script } = matched
      entry.resolvedUrl = script.url
      entry.releaseId = release.releaseId
      const rootKey = resourceKey(script.path || script.url)
      const registryReader: ResourceReader = {
        async read(key: string) {
          const hit = releaseIndex.get(key)
          if (hit && hit.script.content !== undefined) {
            return { text: hit.script.content, status: hit.script.cleaned ? 410 : 200, url: hit.script.url }
          }
          // 可能命中其他发布
          const anyHit = releaseIndex.get(key)
          if (anyHit && anyHit.script.content !== undefined) {
            return { text: anyHit.script.content, status: anyHit.script.cleaned ? 410 : 200, url: anyHit.script.url }
          }
          return { text: '', status: 404, url: key }
        },
      }
      nodes = await walkGraph(rootKey, script.content, {
        resolve: (spec, importerKey) => resolveLogicalSpecifier(spec, importerKey),
        read: (key) => registryReader.read(key),
        captureContent,
      })
      if (script.cleaned) unreadable.push({ url: script.url, reason: `入口所属旧分片已被 ${script.cleanedBy ?? '他人'} 清理` })
    }
  }

  if (usedMode === 'live-http') {
    const reader = params.reader ?? createFetchReader({ baseUrl: params.baseUrl })
    const rootUrl = resolveLiveUrl(params.input, params.baseUrl)
    entry.resolvedUrl = rootUrl
    const rootKey = resourceKey(rootUrl)
    const rootRead = await reader.read(rootUrl)
    if (rootRead.status >= 400) {
      unreadable.push({ url: rootUrl, reason: `入口在实际发布资源中不可读（HTTP ${rootRead.status}）` })
    }
    nodes = await walkGraph(rootKey, rootRead.text || undefined, {
      resolve: (spec, importerKey) => {
        if (/^https?:\/\//i.test(spec)) return resourceKey(spec)
        try {
          return resourceKey(new URL(spec, importerKey.startsWith('http') ? importerKey : rootUrl).toString())
        } catch {
          return resolveLogicalSpecifier(spec, importerKey)
        }
      },
      read: async (key) => {
        // key 是归一化路径键，需要还原成 URL：优先用发布索引，否则按同源根拼接
        const hit = releaseIndex.get(key)
        const url = hit ? hit.script.url : `/${key}`
        return reader.read(resolveLiveUrl(url, params.baseUrl))
      },
      captureContent,
    })
  }

  // 组装 LocatedDependency
  const dependencies: LocatedDependency[] = []
  const depKeyToDepId = new Map<string, string>()
  const namePeerMap = new Map<string, LocatedDependency[]>()

  for (const node of nodes) {
    const key = node.key
    const indexHit = releaseIndex.get(key)
    const obsReq = shared.requestByKey.get(key)
    const obsPhases = shared.phaseByKey.get(key) ?? {}

    let releaseId = indexHit?.release.releaseId ?? entry.releaseId ?? 'live'
    let releaseVersion = indexHit?.release.version ?? ''
    let scriptPath = indexHit?.script.path ?? key
    let url = indexHit?.script.url ?? (key.startsWith('/') ? key : `/${key}`)
    const name = indexHit?.script.name ?? basenameOf(key)

    const phase: LoadPhase = obsReq?.phase ?? node.phase
    const depId = `${releaseId}::${scriptPath}`
    depKeyToDepId.set(key, depId)

    const content = node.text
    let sha256: string | null = null
    let obtained = false
    if (content !== undefined && !node.unreadableReason) {
      sha256 = await sha256Hex(content)
      obtained = true
      contents[depId] = content
    } else if (captureContent && indexHit?.script.content !== undefined && !indexHit.script.cleaned) {
      // 遍历未带回正文时，仅在允许留存来源的前提下用发布登记文本作为可核对来源
      const registryContent = indexHit.script.content
      sha256 = indexHit.script.sha256 ?? (await sha256Hex(registryContent))
      obtained = true
      contents[depId] = registryContent
    }

    const sharedEntry = shared.sharedFirstOpen.find((s) => s.key === key)
    const warningsForDep: string[] = []
    if (node.unreadableReason) warningsForDep.push(node.unreadableReason)
    if (indexHit?.script.cleaned) warningsForDep.push('该发布分片已被清理（保留身份与台账，不与同名新脚本混用）')

    const dep: LocatedDependency = {
      depId,
      scriptPath,
      name,
      url,
      releaseId,
      releaseVersion,
      sha256,
      obtained,
      capturedAt: obtained ? now.toISOString() : undefined,
      loadPhase: phase,
      importKind: node.kind,
      trigger: node.trigger ?? obsReq?.trigger,
      viaEntry: params.input,
      importerPath: node.importerKey,
      firstOpenShared: Boolean(sharedEntry),
      sharedPages: sharedEntry?.pages ?? [],
      pagePhases: obsPhases,
      sameNamePeers: [],
      warnings: warningsForDep,
    }
    dependencies.push(dep)
    const peers = namePeerMap.get(name) ?? []
    peers.push(dep)
    namePeerMap.set(name, peers)
  }

  // 同名脚本跨发布互指（仅提示身份不同）
  for (const peers of namePeerMap.values()) {
    if (peers.length > 1) {
      for (const dep of peers) {
        dep.sameNamePeers = peers.filter((p) => p.depId !== dep.depId).map((p) => p.depId)
      }
    }
  }

  // 页面观测里出现、但模块图未遍历到的脚本（例如 HTML 直接声明且未被入口图覆盖）
  for (const page of pages) {
    for (const req of page.requests) {
      const key = resourceKey(req.url || req.path)
      if (dependencies.some((d) => resourceKey(d.scriptPath || d.url) === key)) continue
      const indexHit = releaseIndex.get(key)
      const releaseId = indexHit?.release.releaseId ?? 'observed'
      const scriptPath = indexHit?.script.path ?? key
      const depId = `${releaseId}::${scriptPath}`
      const sharedEntry = shared.sharedFirstOpen.find((s) => s.key === key)
      const dep: LocatedDependency = {
        depId,
        scriptPath,
        name: req.name || basenameOf(key),
        url: req.url,
        releaseId,
        releaseVersion: indexHit?.release.version ?? '',
        sha256: req.sha256 ?? indexHit?.script.sha256 ?? null,
        obtained: req.obtained || Boolean(indexHit?.script.content),
        capturedAt: req.obtained ? req.observedAt ?? now.toISOString() : undefined,
        loadPhase: req.phase,
        importKind: req.phase === 'first-open' ? 'html-tag' : 'dynamic',
        trigger: req.trigger,
        viaEntry: params.input,
        firstOpenShared: Boolean(sharedEntry),
        sharedPages: sharedEntry?.pages ?? [page.pageId],
        pagePhases: shared.phaseByKey.get(key) ?? { [page.pageId]: req.phase },
        sameNamePeers: [],
        warnings: [],
      }
      if (indexHit?.script.content && dep.obtained) contents[depId] = indexHit.script.content
      dependencies.push(dep)
    }
  }

  for (const u of unreadable) {
    if (!unreadable.some((x) => x.url === u.url)) unreadable.push(u)
  }

  const stats: RetrievalStats = {
    scriptsLocated: dependencies.length,
    firstOpen: dependencies.filter((d) => d.loadPhase === 'first-open').length,
    onClick: dependencies.filter((d) => d.loadPhase === 'on-click').length,
    sharedFirstOpen: dependencies.filter((d) => d.firstOpenShared).length,
    captured: dependencies.filter((d) => d.obtained && d.sha256).length,
    unreadable: unreadable.length,
  }

  const releaseRefs = new Map<string, { releaseId: string; version: string; baseUrl: string }>()
  for (const dep of dependencies) {
    const rel = releases.find((r) => r.releaseId === dep.releaseId)
    if (rel) releaseRefs.set(rel.releaseId, { releaseId: rel.releaseId, version: rel.version, baseUrl: rel.baseUrl })
  }
  if (entry.releaseId && !releaseRefs.has(entry.releaseId)) {
    const rel = releases.find((r) => r.releaseId === entry.releaseId)
    if (rel) releaseRefs.set(rel.releaseId, { releaseId: rel.releaseId, version: rel.version, baseUrl: rel.baseUrl })
  }

  const retrieval: DependencyRetrieval = {
    resultId,
    revision,
    entry,
    queriedAt: now.toISOString(),
    mode: usedMode,
    releases: [...releaseRefs.values()],
    dependencies,
    pages,
    sharedFirstOpen: shared.sharedFirstOpen,
    clickOnly: shared.clickOnly,
    unreadable,
    warnings,
    stats,
  }
  return { retrieval, contents }
}

/* --------------------------- 旧资源可核对验证 --------------------------- */

export interface ArtifactCheck {
  name: string
  ok: boolean
  detail: string
}

/** 用原申请留存的旧资源快照继续验证：指纹必须与申请绑定一致，且内容可读、可解析。 */
export async function verifyCapturedArtifact(
  content: string,
  expectedSha256: string,
): Promise<{ ok: boolean; sha256: string; checks: ArtifactCheck[] }> {
  const sha256 = await sha256Hex(content)
  const checks: ArtifactCheck[] = [
    { name: '内容指纹一致', ok: sha256 === expectedSha256, detail: `期望 ${expectedSha256.slice(0, 16)}…，实际 ${sha256.slice(0, 16)}…` },
    { name: '旧资源内容可读', ok: content.length > 0 && !content.includes('\u0000'), detail: `文本长度 ${content.length}` },
  ]
  const imports = parseModuleImports(content)
  const looksLikeModule = /\b(import|export|function|const|let|var|class)\b/.test(content) || imports.length > 0
  checks.push({
    name: '脚本结构可解析',
    ok: looksLikeModule,
    detail: imports.length ? `解析到 ${imports.length} 条 import` : '未发现 import，按普通脚本校验',
  })
  return { ok: checks.every((c) => c.ok), sha256, checks }
}
