# Spec2Agent Implementation Workspace (`spec2agent`)

## 双仓配对关系

- 本仓库为 **Spec2Agent 源码实现仓库**，存放 TypeScript/Node.js Control Plane、Worker 适配器、Go/WeKnora RAG 引擎适配、测试套件与容器部署配置。
- 配对规格仓库（OpenSpec Store）：`../api-forge-spec`（Store ID: `api-forge-spec`，可通过 `SPEC2AGENT_SPEC_ROOT` 覆盖）。
- 本仓库 `openspec/config.yaml` 仅作为 config-only 指针指向 `store: api-forge-spec`。**严禁**在本仓库 `openspec/` 目录下手动或通过命令创建 `specs/` 或 `changes/` 目录。

## 编码与变更纪律

1. 所有功能开发、契约修改、重构与 Bug 修复必须先在 `api-forge-spec` 存在对应且已评审的 OpenSpec Change。
2. 实施前在源码仓运行 `openspec status --change "<name>"` 确认 Change 处于可执行状态，严格按 `tasks.md` 范围编码。
3. 每次实施必须同步补齐对应的 `TC-*` 验收测试与 Spec-Code Parity 测试；未通过测试不得推进到 `openspec archive`。
4. 禁止绕过 `Command Dispatcher` 或 `bridge-rag: 1.0` / `bridge-llm: 1.0` 契约直接耦合内部状态。
