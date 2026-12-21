# 测试层级与覆盖率口径（候选 fa0cff8）

按被测边界分类，不按文件名中的 core/unit 字样判断。纯单测的独立性要求不启动 HTTP、浏览器、子进程或实际数据库/文件系统；依赖可通过注入 fixture 替代。

| 层级 | 当前测试 |
|---|---|
| 前端独立纯单测 | frontend/test/ui-contract.test.mjs、ui-host.test.mjs、managed-groups.test.mjs |
| 独立前端集成 | frontend/test/build.test.mjs（文件构建）、gateway.test.mjs（HTTP/WS） |
| 后端持久化集成 | test/core-*.test.mjs（SQLite 工作区） |
| HTTP/WS 跨层集成 | test/api-*.test.mjs、im-realtime.test.mjs |
| UI 集成 | test/ui-*.test.mjs（JSDOM + HTTP/SQLite） |
| 部署和连接器集成 | test/deploy-lifecycle.test.mjs、deploy-bootstrap.test.ps1、connector-status.test.mjs、mcp-chat.test.mjs |
| 工程工具测试 | test/architecture-gate.test.mjs（CLI/临时文件）；coverage-diagnostics.test.mjs（含 CLI）；deploy-desktop.test.mjs、sonar-gate.test.mjs 中注入依赖的独立逻辑测试 |
| 存储集成 | storage/test/local.test.mjs（真实临时文件） |
| 端到端 | e2e/human-im.spec.mjs（独立真实前后端进程、Chromium、多真人会话） |

2026-11-28 本地复验：既有混合 LCOV 已出现的 Sonar 源文件行覆盖 4634/4847（95.61%），分支 2405/2770（86.82%），函数 675/737（91.59%）；server/api.mjs 未出现，不能据此宣称全量单测达标。仅运行三份前端独立测试文件，已加载模块行覆盖分别为 chat-model 100%、host-model 100%、managed-groups 14.89%，合计 28.57%（未加载的应用入口、图标、gateway/build 不计入该数；整体更低）。现有 Sonar 新代码覆盖率为 82.1%，阈值 80%，不能替代 90% 的严格单测门禁。

后续新增单测应先固定模块分母、区分纯逻辑和 I/O 适配器、以函数依赖注入测试状态与失败处理，分别出具单测和跨层报告；不移除未执行文件来提高分数、不把现有集成测试改名充数。已有集成和 Playwright 流程继续保留。
