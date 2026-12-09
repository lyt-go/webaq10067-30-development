import type { ReviewApi } from './api/review-service'

declare global {
  interface Window {
    /** 发布依赖复查办理 API（浏览器自动化 / 外部校验脚本可直接驱动场景） */
    __PERF_DESK_REVIEW__?: ReviewApi
  }
}

export {}
