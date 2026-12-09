import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import ReleaseReviewPanel from '/workspace/frontend/src/components/ReleaseReviewPanel.vue'
import { reviewApi } from '/workspace/frontend/src/api/review-service'

async function settle(ms = 250): Promise<void> {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, ms))
  await flushPromises()
}

describe('ReleaseReviewPanel 浏览器挂载与办理流程', () => {
  it('chunk 页：种子待复查清单与原复查渲染，打开原复查按下验收→按旧快照通过', async () => {
    await reviewApi.resetScenario()
    const wrapper = mount(ReleaseReviewPanel, { props: { moduleKey: 'chunk' } })
    await settle()

    expect(wrapper.find('[data-testid="review-panel"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('独立发布依赖检索')
    expect(wrapper.find('[data-testid="checklist-item-CHK-0001"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('profile.js')
    expect(wrapper.find('[data-testid="application-REV-20251121-02"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="shared-script-common.js"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="click-only-scripts"]').text()).toContain('profile.js')

    await wrapper.find('[data-testid="open-application-REV-20251121-02"]').trigger('click')
    await settle(100)
    expect(wrapper.find('[data-testid="review-detail-modal"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="binding-REV-20251121-02-B02"]').exists()).toBe(true)

    await wrapper.find('[data-testid="accept-application-detail"]').trigger('click')
    await settle(300)

    const app = reviewApi.snapshot().applications.find((a) => a.applicationId === 'REV-20251121-02')!
    expect(app.status).toBe('验收通过')
    expect(app.bindings.every((b) => b.verdict === 'pass-captured')).toBe(true)
    expect(wrapper.find('[data-testid="detail-app-status"]').text()).toContain('验收通过')
    expect(wrapper.find('[data-testid="review-banner"]').text()).toContain('验收通过')

    wrapper.unmount()
  })

  it('tree 页：渲染摇树入口快捷检索按钮', async () => {
    const wrapper = mount(ReleaseReviewPanel, { props: { moduleKey: 'tree' } })
    await settle()
    expect(wrapper.find('[data-testid="tree-retrieve-2"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="retrieve-run"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('UI 全流程：未取得来源的复查被验收拦截→显式重确认 v2 同名脚本→再次验收通过且旧绑定身份不变', async () => {
    await reviewApi.resetScenario()
    const wrapper = mount(ReleaseReviewPanel, { props: { moduleKey: 'chunk' } })
    await settle()

    // 关闭“抓取留存内容”，制造清理前未实际取得旧来源的检索
    await wrapper.find('[data-testid="retrieve-capture"]').setValue(false)
    await wrapper.find('[data-testid="retrieve-run"]').trigger('click')
    await settle(400)

    const profileCheckbox = wrapper.find('[data-testid="dep-select-rel-1.2.1::pub/v1/profile.js"]')
    expect(profileCheckbox.exists()).toBe(true)

    // 只勾选旧版 profile.js 一个依赖
    const allChecks = wrapper.findAll('[data-testid^="dep-select-"]')
    for (const checkbox of allChecks) {
      await checkbox.setValue(false)
    }
    await profileCheckbox.setValue(true)
    await settle(50)

    await wrapper.find('[data-testid="submit-review"]').trigger('click')
    await settle(400)
    expect(wrapper.find('[data-testid="review-detail-modal"]').exists()).toBe(true)

    // 第一次按下验收：必须拦截
    await wrapper.find('[data-testid="accept-application-detail"]').trigger('click')
    await settle(300)
    const banner = wrapper.find('[data-testid="review-banner"]').text()
    expect(banner).toContain('重新确认')
    const appId = wrapper.find('[data-testid="detail-title"]').text().match(/REV-\d{8}-\d{4}/)?.[0] ?? ''
    expect(appId).toBeTruthy()
    const bindingId = `${appId}-B01`
    expect(wrapper.find(`[data-testid="binding-verdict-${bindingId}"]`).text()).toContain('须重新确认')

    // 清理旧发布（模拟另一人），再通过 UI 显式选择 v2 可读发布
    await reviewApi.cleanupRelease({ releaseId: 'rel-1.2.1', actor: 'lisi' })

    const choice = wrapper.find(`[data-testid="reconfirm-choice-${bindingId}"]`)
    expect(choice.exists()).toBe(true)
    await choice.setValue('rel-1.3.0')
    await wrapper.find(`[data-testid="reconfirm-${bindingId}"]`).trigger('click')
    await settle(400)
    expect(wrapper.text()).toContain('已显式重新确认可读发布')

    // 再次按下验收 → 通过
    await wrapper.find('[data-testid="accept-application-detail"]').trigger('click')
    await settle(400)
    expect(wrapper.find('[data-testid="detail-app-status"]').text()).toContain('验收通过')

    const finalApp = reviewApi.snapshot().applications.find((a) => a.applicationId === appId)!
    expect(finalApp.status).toBe('验收通过')
    expect(finalApp.bindings[0].releaseId).toBe('rel-1.2.1')
    expect(finalApp.bindings[0].scriptPath).toBe('pub/v1/profile.js')
    expect(finalApp.bindings[0].reconfirmation?.releaseId).toBe('rel-1.3.0')
    expect(finalApp.bindings[0].verdict).toBe('pass-reconfirmed')

    wrapper.unmount()
  })
})
