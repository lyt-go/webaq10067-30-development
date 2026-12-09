// 生产图册页面首开入口（新发布 1.3.0）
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
  return `atlas@1.3.0+${sharedTag()}`
}
