/**
 * 任务场景的两版发布资源（确定性种子）。
 *
 * 物理文件同时存在于 frontend/public/pub/v1|v2/，由 Vite 作为真实发布资源
 * 对外提供（dev 与 build 后均可读）；这里内嵌同一份文本，使本地数据层在
 * 没有 HTTP 时也能完成「独立发布依赖检索 → 复查申请 → 验收」的完整办理。
 *
 * 观测事实（禁用缓存分别打开两页）：
 *   生产图册 /pub/v1/atlas.html：首开 atlas.js + 静态依赖 common.js；
 *                                 点击 #open 后动态 import profile.js（剖面请求）。
 *   拆包分片 /pub/v1/chunk.html ：首开 chunk.js + 静态依赖 common.js。
 * 两页首开共同使用的脚本只有 common.js；profile.js 是点击后请求，不算首开共用。
 * v2 中存在同名脚本 profile.js（内容/指纹不同），不能替 v1 的旧申请通过。
 */
import type { PageObservation, ReleasePublication } from './release-deps'

export const SCENARIO_SEED_AT = '2025-11-21T14:05:00+08:00'
export const OLD_RELEASE_ID = 'rel-1.2.1'
export const NEW_RELEASE_ID = 'rel-1.3.0'

export const V1_COMMON_JS = `// 拆包分片公共运行时（旧发布 1.2.1，首开共同使用）
export const SHARED_RUNTIME = 'common-runtime-v1'
export function sharedTag() {
  return 'common@1.2.1'
}
`

export const V1_ATLAS_JS = `// 生产图册页面首开入口（旧发布 1.2.1）
import { sharedTag } from './common.js'

const button = document.querySelector('#open')
if (button) {
  button.addEventListener('click', async () => {
    // 点击后的沿线剖面请求：动态加载，不属于首开共用
    const { renderProfile } = await import('./profile.js')
    renderProfile(document.querySelector('#profile'))
  })
}

export const atlasVersion = '1.2.1'
export function atlasTag() {
  return \`atlas@1.2.1+\${sharedTag()}\`
}
`

export const V1_PROFILE_JS = `// 沿线剖面渲染（旧发布 1.2.1）
// 注意：这是旧版同名脚本 profile.js，内容指纹与新版 1.3.0 不同。
const segments = [['北坡', 116, 238], ['山脊', 238, 351], ['东谷', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = \`\${name}：\${start} 至 \${finish} 米（旧版 1.2.1）\`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.2.1'
`

export const V1_CHUNK_JS = `// 拆包分片页面首开入口（旧发布 1.2.1）
import { sharedTag } from './common.js'

export const chunkVersion = '1.2.1'
export function chunkTag() {
  return \`chunk@1.2.1+\${sharedTag()}\`
}
`

export const V2_COMMON_JS = `// 拆包分片公共运行时（新发布 1.3.0，首开共同使用）
export const SHARED_RUNTIME = 'common-runtime-v2'
export function sharedTag() {
  return 'common@1.3.0'
}
`

export const V2_ATLAS_JS = `// 生产图册页面首开入口（新发布 1.3.0）
import { sharedTag } from './common.js'

const button = document.querySelector('#open')
if (button) {
  button.addEventListener('click', async () => {
    const { renderProfile } = await import('./profile.js')
    renderProfile(document.querySelector('#profile'))
  })
}

export const atlasVersion = '1.3.0'
export function atlasTag() {
  return \`atlas@1.3.0+\${sharedTag()}\`
}
`

export const V2_PROFILE_JS = `// 沿线剖面渲染（新发布 1.3.0）
// 同名脚本 profile.js 的新版本：不得替旧发布 1.2.1 的复查申请通过。
const segments = [['北坡', 116, 238], ['山脊', 238, 351], ['东谷', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = \`\${name}：\${start} 至 \${finish} 米（新版 1.3.0）\`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.3.0'
`

export const V2_CHUNK_JS = `// 拆包分片页面首开入口（新发布 1.3.0）
import { sharedTag } from './common.js'

export const chunkVersion = '1.3.0'
export function chunkTag() {
  return \`chunk@1.3.0+\${sharedTag()}\`
}
`

export function buildScenarioReleases(): ReleasePublication[] {
  return [
    {
      releaseId: OLD_RELEASE_ID,
      version: '1.2.1',
      publishedAt: '2025-11-21T14:10:00+08:00',
      baseUrl: '/pub/v1/',
      current: false,
      cleaned: false,
      scripts: [
        {
          path: 'pub/v1/atlas.js',
          name: 'atlas.js',
          url: '/pub/v1/atlas.js',
          releaseId: OLD_RELEASE_ID,
          releaseVersion: '1.2.1',
          content: V1_ATLAS_JS,
          treeEntry: 'src/pages/Product.ts',
          phase: 'first-open',
          importKind: 'entry',
        },
        {
          path: 'pub/v1/common.js',
          name: 'common.js',
          url: '/pub/v1/common.js',
          releaseId: OLD_RELEASE_ID,
          releaseVersion: '1.2.1',
          content: V1_COMMON_JS,
          phase: 'first-open',
          importKind: 'static',
        },
        {
          path: 'pub/v1/profile.js',
          name: 'profile.js',
          url: '/pub/v1/profile.js',
          releaseId: OLD_RELEASE_ID,
          releaseVersion: '1.2.1',
          content: V1_PROFILE_JS,
          phase: 'on-click',
          importKind: 'dynamic',
          trigger: 'button#open click',
        },
        {
          path: 'pub/v1/chunk.js',
          name: 'chunk.js',
          url: '/pub/v1/chunk.js',
          releaseId: OLD_RELEASE_ID,
          releaseVersion: '1.2.1',
          content: V1_CHUNK_JS,
          phase: 'first-open',
          importKind: 'entry',
        },
      ],
    },
    {
      releaseId: NEW_RELEASE_ID,
      version: '1.3.0',
      publishedAt: '2025-12-01T10:00:00+08:00',
      baseUrl: '/pub/v2/',
      current: true,
      cleaned: false,
      scripts: [
        {
          path: 'pub/v2/atlas.js',
          name: 'atlas.js',
          url: '/pub/v2/atlas.js',
          releaseId: NEW_RELEASE_ID,
          releaseVersion: '1.3.0',
          content: V2_ATLAS_JS,
          phase: 'first-open',
          importKind: 'entry',
        },
        {
          path: 'pub/v2/common.js',
          name: 'common.js',
          url: '/pub/v2/common.js',
          releaseId: NEW_RELEASE_ID,
          releaseVersion: '1.3.0',
          content: V2_COMMON_JS,
          phase: 'first-open',
          importKind: 'static',
        },
        {
          path: 'pub/v2/profile.js',
          name: 'profile.js',
          url: '/pub/v2/profile.js',
          releaseId: NEW_RELEASE_ID,
          releaseVersion: '1.3.0',
          content: V2_PROFILE_JS,
          phase: 'on-click',
          importKind: 'dynamic',
          trigger: 'button#open click',
        },
        {
          path: 'pub/v2/chunk.js',
          name: 'chunk.js',
          url: '/pub/v2/chunk.js',
          releaseId: NEW_RELEASE_ID,
          releaseVersion: '1.3.0',
          content: V2_CHUNK_JS,
          phase: 'first-open',
          importKind: 'entry',
        },
      ],
    },
  ]
}

/** 禁用缓存后分别打开两页的真实请求观测（上一版发布 1.2.1）。 */
export function buildScenarioPages(): PageObservation[] {
  const at = SCENARIO_SEED_AT
  return [
    {
      pageId: 'production-atlas',
      pageName: '生产图册（现场路线图册）',
      url: '/pub/v1/atlas.html',
      observedAt: at,
      requests: [
        {
          pageId: 'production-atlas',
          url: '/pub/v1/atlas.js',
          path: 'pub/v1/atlas.js',
          name: 'atlas.js',
          phase: 'first-open',
          initiator: 'HTML <script type="module" src="./atlas.js">',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at,
        },
        {
          pageId: 'production-atlas',
          url: '/pub/v1/common.js',
          path: 'pub/v1/common.js',
          name: 'common.js',
          phase: 'first-open',
          initiator: 'atlas.js 静态 import',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at,
        },
        {
          pageId: 'production-atlas',
          url: '/pub/v1/profile.js',
          path: 'pub/v1/profile.js',
          name: 'profile.js',
          phase: 'on-click',
          trigger: '点击 #open「查看沿线剖面」',
          initiator: 'atlas.js 动态 import("./profile.js")',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: '2025-11-21T14:06:10+08:00',
        },
      ],
    },
    {
      pageId: 'chunk-shards',
      pageName: '拆包分片工作台',
      url: '/chunk',
      observedAt: at,
      requests: [
        {
          pageId: 'chunk-shards',
          url: '/pub/v1/chunk.js',
          path: 'pub/v1/chunk.js',
          name: 'chunk.js',
          phase: 'first-open',
          initiator: '拆包分片页首开入口',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at,
        },
        {
          pageId: 'chunk-shards',
          url: '/pub/v1/common.js',
          path: 'pub/v1/common.js',
          name: 'common.js',
          phase: 'first-open',
          initiator: 'chunk.js 静态 import',
          status: 200,
          fromCache: false,
          obtained: true,
          observedAt: at,
        },
      ],
    },
  ]
}
