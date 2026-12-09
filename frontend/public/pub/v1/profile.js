// 沿线剖面渲染（旧发布 1.2.1）
// 注意：这是旧版同名脚本 profile.js，内容指纹与新版 1.3.0 不同。
const segments = [['北坡', 116, 238], ['山脊', 238, 351], ['东谷', 351, 127]]

export function renderProfile(container) {
  const list = document.createElement('ol')
  for (const [name, start, finish] of segments) {
    const row = document.createElement('li')
    row.textContent = `${name}：${start} 至 ${finish} 米（旧版 1.2.1）`
    list.append(row)
  }
  container.replaceChildren(list)
}

export const PROFILE_RELEASE = '1.2.1'
