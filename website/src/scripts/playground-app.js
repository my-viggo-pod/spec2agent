import "../styles/compiled.css";
import SITE_TRUTH from "../data/site-truth.json";
import { initI18n, getLang, onLangChange } from "./i18n.js";
import { createTerminalController, ANSI } from "./terminal.js";

const COMMAND_CATALOG = [
  { id: "parse", group: "Ingest & Parse", groupZh: "解析", cmd: "parse", desc: "Parse OpenAPI, PDF, Office, Markdown, HTML, ZIP & URLs", descZh: "解析 OpenAPI、PDF、Office、Markdown、HTML、ZIP 与 URL 为结构化文档" },
  { id: "read-code", group: "Ingest & Parse", groupZh: "解析", cmd: "read-code", desc: "Extract routes, schemas & call graphs from TS/JS/Py/Go", descZh: "通过 AST 与调用图从 TS/JS/Python/Go 源码提取接口路由与 Schema" },
  { id: "export-rag", group: "Knowledge Base", groupZh: "知识库", cmd: "export-rag", desc: "Export ChromaDB & JSONL RAG bundles offline", descZh: "离线导出 ChromaDB 与 JSONL 格式的 RAG 语料包" },
  { id: "ingest", group: "Knowledge Base", groupZh: "知识库", cmd: "ingest", desc: "Index specs & docs into local SQLite + FTS5 KB", descZh: "将接口规范与文档索引至本地 SQLite + FTS5 知识库" },
  { id: "kb sync", group: "Knowledge Base", groupZh: "知识库", cmd: "kb sync", desc: "Incremental cursor-based KB directory sync", descZh: "基于游标的目录增量同步，自动更新知识库索引" },
  { id: "kb query", group: "Knowledge Base", groupZh: "知识库", cmd: "kb query", desc: "Hybrid RRF / BM25 search with mandatory citations", descZh: "混合 RRF / BM25 检索，每条结果强制附带来源引用" },
  { id: "kb recall-test", group: "Knowledge Base", groupZh: "知识库", cmd: "kb recall-test", desc: "Benchmark HitRate, MRR & NDCG@10 recall quality", descZh: "离线评测知识库召回质量（HitRate、MRR、NDCG@10）" },
  { id: "kb serve-dify", group: "Knowledge Base", groupZh: "知识库", cmd: "kb serve-dify", desc: "Serve Dify External Knowledge API on 127.0.0.1", descZh: "在 127.0.0.1 启动 Dify 外部知识库兼容检索服务" },
  { id: "package", group: "Agents & MCP", groupZh: "Agent", cmd: "package", desc: "Generate SKILL.md, mcp-server.json & 6 Tier-1 client configs", descZh: "一键打包 SKILL.md、mcp-server.json 及 Claude/VS Code/Cursor/Codex/Dify/GitHub 配置" },
  { id: "mcp", group: "Agents & MCP", groupZh: "Agent", cmd: "mcp", desc: `Run built-in ${SITE_TRUTH.counts.mcpTools}-tool MCP v2 server (stdio/HTTP/SSE)`, descZh: `启动内置 ${SITE_TRUTH.counts.mcpTools} 工具 MCP v2 服务端（支持 stdio / HTTP / SSE）` },
  { id: "preview", group: "Docs & Quality", groupZh: "文档", cmd: "preview", desc: "Build zero-CDN offline Scalar + CallGraph preview.html", descZh: "构建零 CDN 离线交互文档 preview.html（Scalar UI + 调用图）" },
  { id: "lint", group: "Docs & Quality", groupZh: "质量", cmd: "lint", desc: "Validate OpenAPI specs via @redocly/cli or offline builtin", descZh: "离线校验 OpenAPI 规范（支持 @redocly/cli 或内置规则）" },
  { id: "gen-mock", group: "Docs & Quality", groupZh: "质量", cmd: "gen-mock", desc: "Generate deterministic 200/4xx/5xx mock bundles", descZh: "生成确定性 200/4xx/5xx Mock 数据与本地服务包" },
  { id: "gen-eval", group: "Docs & Quality", groupZh: "质量", cmd: "gen-eval", desc: "Generate Python pytest contract suites", descZh: "基于接口规范自动生成 Python pytest 契约测试套件" },
  { id: "describe", group: "Inspection", groupZh: "自省", cmd: "describe", desc: "Inspect CLI manifest, flags & Self-MCP tools", descZh: "输出 CLI 命令清单、参数结构与内置 MCP 工具元数据" },
  { id: "doctor", group: "Inspection", groupZh: "自省", cmd: "doctor", desc: `Diagnose Node ${SITE_TRUTH.nodeMinShort}+ runtime, optional workers & env vars`, descZh: `诊断 Node ${SITE_TRUTH.nodeMinShort}+ 运行时、可选异构 Worker 与环境变量就绪状态` },
  { id: "exit-codes", group: "Inspection", groupZh: "自省", cmd: "exit-codes", desc: `List canonical CLI exit codes (0–${SITE_TRUTH.counts.exitCodeMax})`, descZh: `列出标准 CLI 退出码规范（0–${SITE_TRUTH.counts.exitCodeMax}）供脚本编排使用` },
  { id: "publish", group: "Reserved", groupZh: "预留", cmd: "publish", desc: "Reserved for signed asset bundle publishing", descZh: "预留命令：用于后续签名资产包发布流程" }
];

function getCmdDesc(c) {
  return getLang() === "zh" ? c.descZh : c.desc;
}
function getCmdGroupTag(c) {
  return getLang() === "zh" ? c.groupZh : c.group.split(" ")[0];
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderSimpleMarkdown(md, activeCmd) {
  const lines = md.split(/\r?\n/);
  let html = "";
  let inCode = false;
  let inTable = false;
  let inList = false;

  const closeList = () => { if (inList) { html += "</ul>"; inList = false; } };
  const closeTable = () => { if (inTable) { html += "</tbody></table>"; inTable = false; } };

  const inline = (t) =>
    escapeHtml(t)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      closeList(); closeTable();
      if (!inCode) { html += "<pre><code>"; inCode = true; }
      else { html += "</code></pre>"; inCode = false; }
      continue;
    }
    if (inCode) { html += escapeHtml(line) + "\n"; continue; }
    if (!line.trim()) { closeList(); closeTable(); continue; }

    if (/^\|/.test(line.trim())) {
      closeList();
      const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, "|").trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!inTable) {
        html += "<table><thead><tr>" + cells.map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>";
        inTable = true;
      } else {
        const hit = activeCmd && line.toLowerCase().includes("`" + activeCmd.toLowerCase() + "`");
        html += `<tr class="${hit ? "md-row-active" : ""}">` + cells.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>";
      }
      continue;
    }
    closeTable();

    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { closeList(); html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; continue; }
    if (/^[-*]\s+/.test(line.trim())) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(line.trim().replace(/^[-*]\s+/, ""))}</li>`;
      continue;
    }
    if (/^>\s*/.test(line.trim())) {
      closeList();
      html += `<blockquote>${inline(line.trim().replace(/^>\s*/, ""))}</blockquote>`;
      continue;
    }
    closeList();
    html += `<p>${inline(line)}</p>`;
  }
  closeList(); closeTable();
  if (inCode) html += "</code></pre>";
  return html;
}

document.addEventListener("DOMContentLoaded", async () => {
  initI18n();

  // Dynamically import the code-split 132KB real CLI outputs chunk
  const capturedModule = await import("../data/captured-cli-outputs.json");
  const CAPTURED = capturedModule.default || capturedModule;
  const cmdDocsModule = await import("../data/command-docs.json");
  const COMMAND_DOCS = cmdDocsModule.default || cmdDocsModule;
  window.REAL_CAPTURED_OUTPUTS = CAPTURED;

  const pgTerm = createTerminalController("pgXtermMount", {
    fontSize: 12,
    statusId: "pgTermStatus",
    wireBadgeId: "pgWireBadge",
    stderrId: "pgStderrLine"
  });

  const cmdListEl = document.getElementById("pgCmdList");
  const searchEl = document.getElementById("pgCmdSearch");
  const activeTitleEl = document.getElementById("pgActiveCmdTitle");
  const activeDescEl = document.getElementById("pgActiveCmdDesc");
  const activeArgsEl = document.getElementById("pgActiveCmdArgs");
  const activeExitEl = document.getElementById("pgActiveExitBadge");
  const manualForm = document.getElementById("pgManualForm");
  const manualInput = document.getElementById("pgManualInput");
  const docsBodyEl = document.getElementById("pgDocsBody");
  const docsSourceEl = document.getElementById("pgDocsSourceLink");

  let activeCmdId = "parse";
  let docsMode = "section";
  const readmeCache = {};

  function getReadmeUrl(lang) {
    return lang === "zh"
      ? "https://raw.githubusercontent.com/my-viggo-pod/spec2agent/main/README.zh-CN.md"
      : "https://raw.githubusercontent.com/my-viggo-pod/spec2agent/main/README.md";
  }

  function getReadmeBlobUrl(lang) {
    return lang === "zh"
      ? "https://github.com/my-viggo-pod/spec2agent/blob/main/README.zh-CN.md"
      : "https://github.com/my-viggo-pod/spec2agent/blob/main/README.md";
  }

  function renderCommandReadme(cmdId, lang) {
    const doc = COMMAND_DOCS[cmdId];
    const item = COMMAND_CATALOG.find((c) => c.id === cmdId) || COMMAND_CATALOG[0];
    if (!doc) {
      return `<h2><code>spec2agent ${escapeHtml(item.cmd)}</code></h2><p>${escapeHtml(getCmdDesc(item))}</p>`;
    }
    const isZh = lang === "zh";
    const isReserved = doc.status === "reserved";
    const statusBadge = isReserved
      ? `<span class="ml-2 inline-block rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 align-middle font-mono-code text-[10px] font-normal text-amber-300">${isZh ? "预留 · exit 9" : "reserved · exit 9"}</span>`
      : `<span class="ml-2 inline-block rounded border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 align-middle font-mono-code text-[10px] font-normal text-emerald-300">${isZh ? "已实现" : "implemented"}</span>`;

    const summary = isZh ? (doc.summaryZh || getCmdDesc(item)) : (doc.summaryEn || getCmdDesc(item));
    const example = `spec2agent ${doc.name}${doc.exampleArgs ? " " + doc.exampleArgs : ""}`;
    const flags = Array.isArray(doc.flags) ? doc.flags : [];

    const flagsHtml = flags.length
      ? `<ul class="mt-2 space-y-2">` +
        flags.map((f) => {
          const meta = [f.type];
          if (f.required) meta.push(isZh ? "必填" : "required");
          if (f.default !== null && f.default !== undefined && f.default !== "") {
            meta.push(`${isZh ? "默认" : "default"}: ${f.default}`);
          }
          const enumHtml = Array.isArray(f.enum) && f.enum.length
            ? `<div class="mt-0.5 font-mono-code text-[10px] text-[var(--text-muted)]">${escapeHtml(f.enum.join(" | "))}</div>`
            : "";
          return `<li class="rounded-lg border border-[var(--border-subtle)] bg-white/[0.02] px-2.5 py-2">
            <div class="flex flex-wrap items-baseline justify-between gap-1.5">
              <code>${escapeHtml(f.name)}</code>
              <span class="font-mono-code text-[10px] text-[var(--text-muted)]">${escapeHtml(meta.join(" · "))}</span>
            </div>
            <div class="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">${escapeHtml(f.description || "")}</div>
            ${enumHtml}
          </li>`;
        }).join("") +
        `</ul>`
      : `<p class="text-[11px] text-[var(--text-muted)]">${isZh ? "该命令无专属参数。" : "This command has no command-specific flags."}</p>`;

    const globalNote = isReserved
      ? (isZh
          ? "仅 <code>--dry-run</code> 返回 <code>exit 0</code>（预览预留元数据）；直接运行返回 <code>NOT_IMPLEMENTED (exit 9)</code>。"
          : "Only <code>--dry-run</code> exits <code>0</code> (inspects reserved metadata); running without it returns <code>NOT_IMPLEMENTED (exit 9)</code>.")
      : (isZh
          ? "支持全部全局参数：<code>--json</code>、<code>--ndjson</code>、<code>--format text|json|ndjson</code>、<code>--dry-run</code>、<code>--workdir &lt;dir&gt;</code>。"
          : "Supports all global flags: <code>--json</code>, <code>--ndjson</code>, <code>--format text|json|ndjson</code>, <code>--dry-run</code>, <code>--workdir &lt;dir&gt;</code>.");

    return `
      <h2><code>spec2agent ${escapeHtml(doc.name)}</code>${statusBadge}</h2>
      <p>${escapeHtml(summary)}</p>
      <h3>${isZh ? "示例" : "Usage"}</h3>
      <pre><code>${escapeHtml(example)}</code></pre>
      <h3>${isZh ? `命令参数 (${flags.length})` : `Command Flags (${flags.length})`}</h3>
      ${flagsHtml}
      <h3>${isZh ? "全局参数与退出码" : "Global Flags & Exit Code"}</h3>
      <p>${globalNote}</p>
      <p class="mt-3 text-[11px] text-[var(--text-muted)]"><a href="${getReadmeBlobUrl(lang)}" target="_blank" rel="noopener noreferrer">${isZh ? "在 GitHub 查看完整中文 README ↗" : "Open full README on GitHub ↗"}</a></p>
    `;
  }

  async function renderDocs() {
    if (!docsBodyEl) return;
    const lang = getLang();
    const url = getReadmeUrl(lang);
    if (docsSourceEl) docsSourceEl.href = getReadmeBlobUrl(lang);

    if (docsMode === "section") {
      docsBodyEl.innerHTML = renderCommandReadme(activeCmdId, lang);
      return;
    }

    if (!readmeCache[lang]) {
      docsBodyEl.innerHTML = `<p class="text-[var(--text-muted)]">${lang === "zh" ? "正在同步 GitHub 仓库文档…" : "Loading live README from GitHub…"}</p>`;
      try {
        const resp = await fetch(url);
        if (resp.ok) readmeCache[lang] = await resp.text();
      } catch {}
    }

    const md = readmeCache[lang];
    if (!md) {
      docsBodyEl.innerHTML = renderCommandReadme(activeCmdId, lang);
      return;
    }
    docsBodyEl.innerHTML = renderSimpleMarkdown(md, activeCmdId);
  }

  function buildFullCmd(cmdId) {
    const cap = CAPTURED[cmdId] || {};
    let full = `spec2agent ${cmdId}`;
    if (cap.args) full += " " + cap.args;
    if (pgTerm.format === "json") full += " --json";
    if (pgTerm.format === "ndjson") full += " --ndjson";
    if (pgTerm.dryRun && !full.includes("--dry-run")) full += " --dry-run";
    if (pgTerm.workdir) full += " --workdir ./workspace";
    return pgTerm.formatPaths(full);
  }

  function runCommand(cmdId, { syncUrl = true } = {}) {
    const item = COMMAND_CATALOG.find((c) => c.id === cmdId) || COMMAND_CATALOG[0];
    activeCmdId = item.id;
    const cap = CAPTURED[item.id] || { args: "", exitCode: 0, textLines: ["OK"], jsonText: "{}", ndjsonLines: [] };

    if (syncUrl && window.history && window.location.protocol !== "file:") {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("cmd", activeCmdId);
        url.searchParams.set("format", pgTerm.format);
        window.history.replaceState({}, "", url.toString());
      } catch {}
    }

    document.querySelectorAll("#pgCmdList [data-cmd-id]").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-cmd-id") === activeCmdId);
    });

    if (activeTitleEl) activeTitleEl.textContent = "spec2agent " + item.cmd;
    if (activeDescEl) activeDescEl.textContent = getCmdDesc(item);
    if (activeArgsEl) activeArgsEl.textContent = cap.args || (getLang() === "zh" ? "（无需必填参数）" : "(no required flags)");
    if (activeExitEl) activeExitEl.textContent = "exit " + (pgTerm.dryRun ? (cap.dryRunExitCode ?? 0) : (cap.exitCode ?? 0));

    const fullCmd = buildFullCmd(item.id);
    let outLines = [];
    const exitCodeToShow = pgTerm.dryRun ? (cap.dryRunExitCode ?? 0) : (cap.exitCode ?? 0);
    if (pgTerm.dryRun) {
      if (pgTerm.format === "json") {
        const pretty = cap.dryRunJsonText || "{}";
        outLines = [ANSI.cyan + pretty.slice(0, 900) + (pretty.length > 900 ? "…" : "") + ANSI.reset];
      } else if (pgTerm.format === "ndjson") {
        outLines = (cap.dryRunNdjsonLines || []).slice(0, 8).map((l) => ANSI.purple + l.slice(0, 140) + (l.length > 140 ? "…" : "") + ANSI.reset);
      } else {
        outLines = (cap.dryRunTextLines || []).map((l) => ANSI.amber + l + ANSI.reset);
      }
    } else if (pgTerm.format === "json") {
      const pretty = cap.jsonText || "{}";
      outLines = [ANSI.cyan + pretty.slice(0, 900) + (pretty.length > 900 ? "…" : "") + ANSI.reset];
    } else if (pgTerm.format === "ndjson") {
      outLines = (cap.ndjsonLines || []).slice(0, 8).map((l) => ANSI.purple + l.slice(0, 140) + (l.length > 140 ? "…" : "") + ANSI.reset);
    } else {
      outLines = (cap.textLines || []).map((l) => (cap.exitCode === 0 ? ANSI.soft : ANSI.red) + l + ANSI.reset);
    }

    if (pgTerm) {
      pgTerm.runAnimated(fullCmd, ["validate_args", "execute(" + item.id + ")"], outLines, exitCodeToShow);
    }
    renderDocs();
  }

  function renderCmdList(filter = "") {
    if (!cmdListEl) return;
    const q = filter.trim().toLowerCase();
    const filtered = COMMAND_CATALOG.filter(
      (c) =>
        !q ||
        c.id.toLowerCase().includes(q) ||
        c.desc.toLowerCase().includes(q) ||
        c.descZh.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        c.groupZh.toLowerCase().includes(q)
    );
    cmdListEl.innerHTML = filtered
      .map(
        (c) => `
      <button type="button" data-cmd-id="${c.id}" class="cmd-item ${c.id === activeCmdId ? "active" : ""} flex w-full flex-col items-start px-3.5 py-2.5 text-left">
        <div class="flex w-full items-center justify-between gap-2">
          <span class="font-mono-code text-xs font-medium text-[var(--ink-white)]">${c.cmd}</span>
          <span class="font-mono-code text-[10px] text-[var(--text-muted)]">${getCmdGroupTag(c)}</span>
        </div>
        <span data-overflow-tip class="mt-0.5 line-clamp-1 w-full text-[11px] text-[var(--text-secondary)]">${escapeHtml(getCmdDesc(c))}</span>
      </button>`
      )
      .join("");

    cmdListEl.querySelectorAll("[data-cmd-id]").forEach((btn) => {
      btn.addEventListener("click", () => runCommand(btn.getAttribute("data-cmd-id")));
    });
  }

  if (searchEl) {
    searchEl.addEventListener("input", () => renderCmdList(searchEl.value));
  }

  document.querySelectorAll("[data-pg-os]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const os = btn.getAttribute("data-pg-os");
      document.querySelectorAll("[data-pg-os]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      if (pgTerm) pgTerm.setOs(os);
      runCommand(activeCmdId, { syncUrl: false });
    });
  });

  document.querySelectorAll("[data-value]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fmt = btn.getAttribute("data-value");
      if (!["text", "json", "ndjson"].includes(fmt)) return;
      pgTerm.format = fmt;
      document.querySelectorAll("[data-value]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      runCommand(activeCmdId);
    });
  });

  const dryRunBtn = document.getElementById("pgDryRunBtn");
  if (dryRunBtn) {
    dryRunBtn.addEventListener("click", () => {
      pgTerm.dryRun = !pgTerm.dryRun;
      dryRunBtn.classList.toggle("active", pgTerm.dryRun);
      dryRunBtn.setAttribute("aria-pressed", String(pgTerm.dryRun));
      runCommand(activeCmdId, { syncUrl: false });
    });
  }

  const workdirBtn = document.getElementById("pgWorkdirBtn");
  if (workdirBtn) {
    workdirBtn.addEventListener("click", () => {
      pgTerm.workdir = !pgTerm.workdir;
      workdirBtn.classList.toggle("active", pgTerm.workdir);
      workdirBtn.setAttribute("aria-pressed", String(pgTerm.workdir));
      runCommand(activeCmdId, { syncUrl: false });
    });
  }

  document.querySelectorAll("[data-docs-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      docsMode = btn.getAttribute("data-docs-mode") || "section";
      document.querySelectorAll("[data-docs-mode]").forEach((b) => {
        b.classList.toggle("bg-white/[0.1]", b === btn);
        b.classList.toggle("text-white", b === btn);
      });
      renderDocs();
    });
  });

  if (manualForm && manualInput) {
    manualForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = manualInput.value.trim().replace(/^spec2agent\s+/, "");
      if (!raw) return;
      const found = COMMAND_CATALOG.find((c) => raw === c.id || raw.startsWith(c.id + " "));
      if (found) {
        runCommand(found.id);
      } else if (pgTerm) {
        pgTerm.runAnimated(
          "spec2agent " + raw,
          ["parse_argv"],
          [ANSI.red + `Error [INVALID_ARGUMENT] (exit 2): Unknown command '${raw}'` + ANSI.reset],
          2
        );
      }
      manualInput.value = "";
    });
  }

  onLangChange(() => {
    renderCmdList(searchEl ? searchEl.value : "");
    const item = COMMAND_CATALOG.find((c) => c.id === activeCmdId);
    const cap = CAPTURED[activeCmdId] || {};
    if (activeDescEl && item) activeDescEl.textContent = getCmdDesc(item);
    if (activeArgsEl && !cap.args) activeArgsEl.textContent = getLang() === "zh" ? "（无需必填参数）" : "(no required flags)";
    renderDocs();
  });

  // P1 Deep-linking: read ?cmd=<id>&format=<fmt> on initial load
  const params = new URLSearchParams(window.location.search);
  const qFmt = params.get("format");
  if (qFmt && ["text", "json", "ndjson"].includes(qFmt)) {
    pgTerm.format = qFmt;
    document.querySelectorAll("[data-value]").forEach((b) => {
      const on = b.getAttribute("data-value") === qFmt;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }
  const qCmd = params.get("cmd");
  const initialMatch = qCmd ? COMMAND_CATALOG.find((c) => c.id === qCmd) : null;
  activeCmdId = initialMatch ? initialMatch.id : "parse";

  if (pgTerm) pgTerm.setOs("linux");
  window.__SPEC2AGENT_SELECT_CMD__ = (cmdId) => {
    const match = COMMAND_CATALOG.find((c) => c.id === cmdId);
    runCommand(match ? match.id : activeCmdId, { syncUrl: false });
  };
  renderCmdList();
  runCommand(activeCmdId, { syncUrl: false });
});
