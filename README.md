# ApiForge — API Intelligence & RAG Knowledge Base Builder

ApiForge（API 熔炉）将多格式技术文档与源码解析为标准 OpenAPI 3.0 Schema、结构化 RAG 知识库、Mock/Eval 验证资产与可调用 Skill/MCP 插件，并支持打包导出为 EvoSim 项目格式。

## 架构概览

- **Control Plane 主壳**：TypeScript / Node.js（CLI Wire Contract、Canonical IR、Command Dispatcher、F4 Skill/MCP 封装、F5 Preview/Mock/Eval 编排、F7 EvoSim 导出、F16 自身 MCP Server、A7/B7 LLM 适配）。
- **文档解析 Worker**：Rust `pdf-inspector` / `anydoc` + Python 隔离进程（`PaddleOCR` / `MinerU` / `MarkItDown`）。
- **RAG 引擎（WeKnora 改造）**：基于 `bridge-rag: 1.0` 契约提供轻量本地二进制 `api-forge-ragd`（个人版免 Docker）与完整 WeKnora 服务端（订阅/企业版）双形态。

## OpenSpec 协同开发

本仓库已通过 `openspec/config.yaml`（`store: api-forge-spec`）绑定至 `/root/codespace/workspace/api-forge-spec`。在本仓库根目录下可直接执行 OpenSpec 命令查看与校验规格：

```bash
openspec doctor
openspec list
openspec validate --all
```

全量研发路线图（Wave 0–6）与能力域规划见 `/root/codespace/workspace/api-forge-spec/roadmap/ROADMAP.md`。
