// 把复查领域/服务层打包成 Node 可直接 import 的 ESM（解析 @ 别名）。
import { build } from '/workspace/frontend/node_modules/esbuild/lib/main.js'

await build({
  entryPoints: ['/workspace/frontend/src/api/review-service.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outfile: '/workspace/.verify/review-bundle.mjs',
  alias: { '@': '/workspace/frontend/src' },
  logLevel: 'info',
})
console.log('bundle ok')
