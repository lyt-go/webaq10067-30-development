# 性能剖析分析台

登记性能剖析剖面，核对操作前后的资源传输时间序列及脚本加载差异。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 剖析剖面 | `profile` | 剖析剖面 | 剖面名称、采集时刻、页面URL |
| 资源捆包 | `bundle` | 资源捆包 | 捆包名称、文件数量、总体积 |
| 拆包分片 | `chunk` | 拆包分片 | 分片编号、所属捆包、分片尺寸 |
| 加载时序 | `waterfall` | 加载时序 | 请求编号、资源路径、耗时毫秒 |
| 脚本开销 | `scriptcost` | 脚本开销 | 脚本路径、解析耗时、执行耗时 |
| 布局偏移 | `layout` | 布局偏移 | 偏移分数、触发元素、记录时刻 |
| 绘制事件 | `paint` | 绘制事件 | 事件类型、涉及元素、发生时刻 |
| 缓存策略 | `cache` | 缓存策略 | 资源路径、缓存命中、过期策略 |
| 预加载项 | `prefetch` | 预加载项 | 目标路径、预载策略、触发时机 |
| 字体加载 | `font` | 字体加载 | 字体名称、文件格式、加载耗时 |
| 图片加载 | `image` | 图片加载 | 图片路径、原始尺寸、压缩比 |
| 三方脚本 | `thirdparty` | 三方脚本 | 脚本来源、注入方式、加载后果 |
| DOM节点 | `dom` | DOM节点 | 节点标签、子节点数、渲染时刻 |
| 懒加载项 | `lazy` | 懒加载项 | 组件路径、可见阈值、触发滚动 |
| 摇树结果 | `tree` | 摇树结果 | 入口模块、移除导出、回收体积 |
| 性能报告 | `report` | 性能报告 | 报告标题、覆盖版本、生成时刻 |
| 性能基线 | `baseline` | 性能基线 | 基线版本、测量指标、基线数值 |
| 对比分析 | `compare` | 对比分析 | 基准剖面、目标剖面、差异比率 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `perf-profile-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 发布依赖检索与拆包分片复查

摇树结果引用的入口不再用资源捆包表名称做 `includes` 模糊匹配，而是由独立的发布依赖检索
按**实际发布资源**解析：

- `frontend/src/domain/release-deps.ts`：纯领域核心。读取入口脚本真实文本，解析静态
  `import` 与点击后的动态 `import()`，沿模块图定位依赖；按真实加载时机区分
  `first-open`（HTML 标签 / 静态图）与 `on-click`（交互后动态剖面请求），并依据禁用缓存
  打开两页的请求观测计算「首开共同使用」。资源身份固定为 `发布 + 发布内路径 + 内容指纹`，
  不同发布中的同名脚本（如 v1/v2 的 `profile.js`）是不同依赖，禁止互相顶替。
- `frontend/src/domain/release-scenario.ts` 与 `frontend/public/pub/v1|v2/`：两版发布
  场景的确定性数据与真实静态资源。两页首开共同脚本只有 `common.js`；`profile.js` 是图册页
  点击 `#open` 后才加载的剖面脚本；v2 的同名 `profile.js` 指纹与 v1 不同。
- `frontend/src/api/review-store.ts` / `review-service.ts`：检索结果、拆包分片
  「待复查清单」、复查申请（原申请）、不可变旧资源快照、清理台账的持久化与办理规则。
  存储键为 `perf-profile-desk:release-review:v1`，写操作经串行队列 + 申请 revision CAS +
  办理锁，支撑两个办理并发；清理旧分片只登记台账并标记发布，不删除申请引用的快照。
- `frontend/src/components/ReleaseReviewPanel.vue`：挂在 `/chunk`（拆包分片）与 `/tree`
  （摇树结果）工作台。流程为：执行独立发布依赖检索 → 定位结果自动同步待复查清单 →
  勾选已选依赖提交复查 → 打开原复查「按下验收」：
  - 原申请记载旧依赖**已实际取得可核对来源**（快照+指纹一致）时，按曾经获得的旧资源继续验证通过；
  - 记载**清理前未实际取得**或快照不可核对时，验收不放行，必须由办理人显式
    「重新确认可读发布」（可选择仍可读的发布），新版同名脚本不会自动替旧申请通过。
- `frontend/desk.js` 在保留原点击渲染的同时，把生产图册页真实脚本观测写入
  `perf-profile-desk:page-observations`，面板可一键导入。
- 浏览器控制台可用 `window.__PERF_DESK_REVIEW__` 直接驱动/断言：
  `ensureSeeded / retrieve / syncChecklist / submitApplication / acceptApplication /
  reconfirmBinding / cleanupRelease / ingestObservations / resetScenario / snapshot`。
  面板内「重置复查场景数据」可恢复内置的上一版检索 `RET-20251121-02` 与原复查
  `REV-20251121-02`（其三个绑定均带 v1 旧资源快照）。

