// 生产图册页面首开入口（旧发布 1.2.1）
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
  return `atlas@1.2.1+${sharedTag()}`
}
