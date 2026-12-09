// 拆包分片页面首开入口（新发布 1.3.0）
import { sharedTag } from './common.js'

export const chunkVersion = '1.3.0'
export function chunkTag() {
  return `chunk@1.3.0+${sharedTag()}`
}
