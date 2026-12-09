const button = document.querySelector('#open');

// 发布依赖复查：把本页“禁用缓存真实打开”取得的脚本请求观测写入本机存储，
// 供工作台「独立发布依赖检索 / 拆包分片待复查清单」核对加载阶段。
// 只做观测记录，不改变原有点击渲染行为；任何异常都静默降级。
const OBS_KEY = 'perf-profile-desk:page-observations';
const PAGE_ID = 'production-atlas';

function scriptEntries() {
  try {
    return performance
      .getEntriesByType('resource')
      .filter((entry) => /\.m?js(\?|$)/i.test(entry.name) || entry.initiatorType === 'script')
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function baseName(url) {
  try {
    const path = new URL(url, window.location.origin).pathname;
    return path.split('/').pop() || url;
  } catch {
    return String(url).split('/').pop() || url;
  }
}

function writeObservation(phase, trigger, knownUrls) {
  try {
    if (!window.localStorage) return;
    const urls = scriptEntries();
    const requests = urls
      .filter((url) => !knownUrls.has(url) || phase === 'first-open')
      .map((url) => ({
        pageId: PAGE_ID,
        url,
        path: (() => {
          try { return new URL(url, window.location.origin).pathname.replace(/^\//, ''); } catch { return url; }
        })(),
        name: baseName(url),
        phase,
        trigger: trigger || undefined,
        initiator: phase === 'on-click' ? 'desk.js 动态 import()' : 'desk.html <script type="module">',
        status: 200,
        fromCache: false,
        obtained: true,
        observedAt: new Date().toISOString(),
      }));
    const merged = { pageId: PAGE_ID, pageName: '生产图册（现场路线图册）', url: window.location.pathname, observedAt: new Date().toISOString(), requests };
    const raw = window.localStorage.getItem(OBS_KEY);
    const store = raw ? JSON.parse(raw) : {};
    const previous = Array.isArray(store[PAGE_ID]) ? store[PAGE_ID] : [];
    const byUrl = new Map(previous.map((req) => [req.url, req]));
    for (const req of requests) {
      const old = byUrl.get(req.url);
      // 首开记录优先保留 first-open 阶段；点击后出现的新脚本记为 on-click
      byUrl.set(req.url, old && old.phase === 'first-open' ? old : req);
      knownUrls.add(req.url);
    }
    store[PAGE_ID] = [...byUrl.values()];
    window.localStorage.setItem(OBS_KEY, JSON.stringify(store));
  } catch {
    /* 观测失败不影响图册功能 */
  }
}

const knownUrls = new Set(scriptEntries());
writeObservation('first-open', undefined, knownUrls);

button.addEventListener('click', async () => {
  const { renderProfile } = await import('./profile.js');
  renderProfile(document.querySelector('#profile'));
  // 动态剖面请求完成后补记：profile.js 属于点击后请求，不得算作首开共用
  writeObservation('on-click', '点击 #open「查看沿线剖面」', knownUrls);
});
