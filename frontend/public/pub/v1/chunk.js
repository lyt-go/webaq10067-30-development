// 拆包分片页面首开入口（旧发布 1.2.1）
import { sharedTag } from './common.js'

export const chunkVersion = '1.2.1'
export function chunkTag() {
  return `chunk@1.2.1+${sharedTag()}`
}
