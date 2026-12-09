// 沿线剖面渲染（新发布 1.3.0）
// 同名脚本 profile.js 的新版本：不得替旧发布 1.2.1 的复查申请通过。
const segments = [['北坡', 116, 238], ['山脊', 238, 351], ['东谷', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = `${name}：${start} 至 ${finish} 米（新版 1.3.0）`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.3.0'
