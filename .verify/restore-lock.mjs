// 移除误入 frontend/package-lock.json 的 playwright 条目，恢复原始锁文件结构。
import fs from 'node:fs'

const lockPath = '/workspace/frontend/package-lock.json'
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'))

let removed = 0
if (lock.packages?.['']) {
  for (const section of ['dependencies', 'devDependencies']) {
    if (lock.packages[''][section] && 'playwright' in lock.packages[''][section]) {
      delete lock.packages[''][section].playwright
      removed += 1
    }
  }
}
for (const key of Object.keys(lock.packages ?? {})) {
  if (key === 'node_modules/playwright' || key === 'node_modules/playwright-core') {
    delete lock.packages[key]
    removed += 1
  }
}
if (lock.dependencies) {
  delete lock.dependencies.playwright
  delete lock.dependencies['playwright-core']
}

fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n')
console.log('removed entries:', removed)
