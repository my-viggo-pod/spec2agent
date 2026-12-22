import React, { useEffect, useState } from "react";
import HERO_OUTPUTS from "./data/hero-outputs.json";
import {
  CAPABILITY_CARDS,
  CLIENT_PLATFORMS,
  FAQ_ITEMS,
  INSTALL_CMD,
  MCP_TOOLS,
  PIPELINE_STAGES,
  RELEASES_URL,
  TRUST_PILLARS,
  OsKind,
  StageKey,
} from "./data/site-data";
import { Footer, Header, Toast, useLang } from "./components/Layout";

// Expose real captured CLI outputs for provenance inspection & E2E verification
(window as unknown as Record<string, unknown>).REAL_CAPTURED_OUTPUTS = HERO_OUTPUTS;

export const AppIndex: React.FC = () => {
  const [lang, setLang] = useLang();
  const [os, setOs] = useState<OsKind>("linux");
  const [activeKey, setActiveKey] = useState<StageKey>("ingest");
  const [toast, setToast] = useState<string | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2200);
  };

  useEffect(() => {
    document.body.setAttribute("data-os", os);
  }, [os]);

  const stage = PIPELINE_STAGES.find((s) => s.key === activeKey) ?? PIPELINE_STAGES[0];
  const pageSuffix = lang === "zh" ? "?lang=zh" : "";

  const copyInstall = async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_CMD);
    } catch {
      // ignore clipboard refusal
    }
    notify(lang === "zh" ? "已复制安装命令" : "Install command copied");
  };

  const heroOutputEntry =
    HERO_OUTPUTS[stage.sceneKey === "cli" ? "ingest" : stage.sceneKey === "rag" ? "kb query" : stage.sceneKey === "cicd" ? "gen-eval" : "mcp"];

  return (
    <div className="min-h-screen bg-canvas text-slate-100">
      <a
        href="#view-index"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-accent-amber focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-canvas"
      >
        {lang === "zh" ? "跳转到主内容" : "Skip to main content"}
      </a>

      <Header activePage="index" lang={lang} onLangChange={setLang} onNotify={notify} />

      <main id="view-index">
        {/* SCREEN 1: Desktop-first 12-col Compiler Workbench Hero */}
        <section
          aria-labelledby="hero-heading"
          className="relative overflow-hidden border-b border-hairline bg-canvas"
        >
          <div aria-hidden="true" className="blueprint-grid pointer-events-none absolute inset-0" />
          <div aria-hidden="true" className="blueprint-radial pointer-events-none absolute inset-0" />

          <div className="relative mx-auto max-w-[1360px] px-5 py-14 sm:px-8 lg:py-20">
            <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-12">
              {/* Left 5 cols: Identity, Value Prop, Install & 4-stage pipeline selector */}
              <div className="lg:col-span-5">
                <div className="inline-flex items-center gap-2 rounded border border-accent-amber/35 bg-accent-amber/10 px-2.5 py-1 font-mono text-[11px] font-medium text-accent-amber">
                  <span>SPEC2AGENT COMPILER</span>
                  <span className="text-white/25">·</span>
                  <span>NODE &gt;= 22.13</span>
                </div>

                <h1
                  id="hero-heading"
                  className="mt-5 text-4xl font-semibold tracking-tight text-white xl:text-[2.95rem] xl:leading-[1.12]"
                >
                  {lang === "zh" ? (
                    <>
                      将接口文档与源码，
                      <br />
                      本地编译为 <span className="text-accent-amber">Agent 资产</span>。
                    </>
                  ) : (
                    <>
                      Turn API specs &amp; code into{" "}
                      <span className="text-accent-amber">local Agent tools</span>.
                    </>
                  )}
                </h1>

                <p className="mt-5 text-[15px] leading-7 text-slate-400 sm:text-base">
                  {lang === "zh"
                    ? "零云端、零 Docker。一条 CLI 流水线打通 14+ 格式文档解析、AST 代码融合、SQLite FTS5 可溯源知识库、离线交互文档与 MCP v2 工具封装。"
                    : "Zero cloud, zero Docker. One local CLI pipeline compiles OpenAPI specs, docs, and source code into citation-backed SQLite FTS5 RAG, offline docs, and MCP v2 servers."}
                </p>

                {/* Primary CTAs */}
                <div className="mt-7 flex flex-wrap items-center gap-3">
                  <a
                    href={RELEASES_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-accent-amber px-5 text-sm font-semibold text-canvas transition hover:bg-accent-amber-hover"
                  >
                    <span>{lang === "zh" ? "下载 Release" : "Download Release"}</span>
                    <span aria-hidden="true">↗</span>
                  </a>
                  <a
                    href={`./playground.html${pageSuffix}`}
                    data-internal-page="./playground.html"
                    className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-hairline-strong bg-elevated/80 px-4 text-sm font-medium text-white transition hover:border-accent-amber/60 hover:bg-elevated"
                  >
                    <span>{lang === "zh" ? "打开 CLI 工作台 →" : "Open CLI Playground →"}</span>
                  </a>
                </div>

                {/* Copyable Install Command */}
                <div className="mt-5 flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface px-3.5 py-2.5 font-mono text-xs text-slate-300">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="select-none font-semibold text-accent-amber">$</span>
                    <code className="truncate">{INSTALL_CMD}</code>
                  </div>
                  <button
                    type="button"
                    id="copyHeroCmdBtn"
                    onClick={copyInstall}
                    className="shrink-0 rounded border border-hairline bg-elevated px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-accent-amber/60 hover:text-white"
                  >
                    {lang === "zh" ? "复制" : "Copy"}
                  </button>
                </div>

                {/* 4-Stage Pipeline Selector Tabs */}
                <div className="mt-7 space-y-2" role="tablist" aria-label="Compiler pipeline stages">
                  {PIPELINE_STAGES.map((item) => {
                    const isActive = item.key === activeKey;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        data-hero-scene={item.sceneKey}
                        onClick={() => setActiveKey(item.key)}
                        className={`flex w-full items-center justify-between rounded-lg border px-4 py-2.5 text-left transition ${
                          isActive
                            ? "border-accent-amber/65 bg-elevated text-white shadow-sm"
                            : "border-hairline bg-surface/60 text-slate-400 hover:border-white/20 hover:text-slate-200"
                        }`}
                      >
                        <span className="flex items-center gap-3">
                          <span
                            className={`font-mono text-xs ${
                              isActive ? "text-accent-amber" : "text-slate-500"
                            }`}
                          >
                            {item.index}
                          </span>
                          <span className="text-sm font-medium">{item.label[lang]}</span>
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {isActive ? "ACTIVE" : "→"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right 7 cols: Live Compiler Inspector Workbench */}
              <div className="lg:col-span-7">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface p-1">
                    {(["linux", "macos", "windows"] as OsKind[]).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        data-hero-os={kind}
                        aria-pressed={os === kind}
                        onClick={() => setOs(kind)}
                        className={`os-pill rounded-md px-3 py-1 font-mono text-xs transition ${
                          os === kind ? "active" : "text-slate-400 hover:text-white"
                        }`}
                      >
                        {kind === "linux" ? "Linux" : kind === "macos" ? "macOS" : "Windows"}
                      </button>
                    ))}
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    18 CLI commands · 13 MCP v2 tools · 6 Tier-1 clients
                  </span>
                </div>

                <div className="overflow-hidden rounded-xl border border-hairline bg-surface shadow-blueprint">
                  {/* OS-specific title chrome */}
                  <div className="term-chrome-bar chrome-linux items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-2.5 font-mono text-xs text-slate-300">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-sm bg-accent-emerald" />
                      <span>bash — ~/workspace/spec2agent</span>
                    </div>
                    <span id="heroTermStatus" className="text-[11px] text-accent-emerald">
                      READY · STAGE {stage.index}/04
                    </span>
                  </div>
                  <div className="term-chrome-bar chrome-macos items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-2.5 font-mono text-xs text-slate-300">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f56]" />
                      <span className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e]" />
                      <span className="h-2.5 w-2.5 rounded-full bg-[#27c93f]" />
                      <span className="ml-2">iTerm2 · -zsh</span>
                    </div>
                    <span className="text-[11px] text-accent-emerald">STAGE {stage.index}/04</span>
                  </div>
                  <div className="term-chrome-bar chrome-windows items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-2 font-mono text-xs text-slate-300">
                    <div className="flex items-center gap-2">
                      <span className="rounded border border-hairline bg-canvas px-2.5 py-0.5 text-white">
                        PowerShell 7.5
                      </span>
                    </div>
                    <span className="text-[11px] text-accent-emerald">STAGE {stage.index}/04</span>
                  </div>

                  {/* Pipeline dataflow header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-panel px-5 py-2.5 font-mono text-[11px]">
                    <div className="flex items-center gap-2 text-slate-300">
                      <span className="text-slate-400">{stage.inputLabel}</span>
                      <span className="text-slate-600">→</span>
                      <span className="text-accent-cyan">{stage.irBadge}</span>
                    </div>
                    <span className="text-accent-emerald">OFFLINE · EXIT 0</span>
                  </div>

                  {/* Command & summary */}
                  <div className="border-b border-hairline bg-canvas/70 px-5 py-4">
                    <div className="break-all font-mono text-xs text-accent-amber">
                      {os === "windows" ? "PS> " : "$ "}
                      {stage.command}
                    </div>
                    <p className="mt-2 text-sm text-slate-400">{stage.summary[lang]}</p>
                  </div>

                  {/* Artifact preview */}
                  <div className="p-5">
                    <div className="mb-2 flex items-center justify-between font-mono text-[11px] text-slate-500">
                      <span>ARTIFACT · {stage.outputTitle}</span>
                      <span className="text-accent-cyan">CANONICAL IR</span>
                    </div>
                    <pre className="subtle-scroll overflow-x-auto rounded-lg border border-hairline bg-canvas p-4 font-mono text-[13px] leading-6 text-slate-200">
                      <code>{stage.outputCode}</code>
                    </pre>

                    {/* Real captured bin/spec2agent trace line */}
                    {heroOutputEntry?.textLines?.[0] && (
                      <div className="mt-3 rounded-lg border border-accent-emerald/25 bg-accent-emerald/[0.06] px-3.5 py-2 font-mono text-[11px] text-emerald-300">
                        <span className="mr-2 text-accent-emerald">REAL BIN TRACE:</span>
                        <span className="break-all">{heroOutputEntry.textLines[0]}</span>
                      </div>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      {stage.metrics[lang].map((m) => (
                        <span
                          key={m}
                          className="rounded border border-hairline bg-elevated px-2.5 py-1 font-mono text-[11px] text-slate-300"
                        >
                          {m}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SCREEN 2: 6 Core Capability Modules */}
        <section
          id="capabilities-section"
          aria-labelledby="caps-heading"
          className="border-b border-hairline bg-panel"
        >
          <div className="mx-auto max-w-[1360px] px-5 py-20 sm:px-8">
            <div className="max-w-3xl">
              <div className="font-mono text-xs uppercase tracking-widest text-accent-amber">
                {lang === "zh" ? "核心编译模块" : "CORE CAPABILITIES"}
              </div>
              <h2
                id="caps-heading"
                className="mt-2.5 text-3xl font-semibold tracking-tight text-white sm:text-4xl"
              >
                {lang === "zh"
                  ? "一套本地工具链，覆盖 API 智能全流程。"
                  : "Six workflows in one local-first toolchain."}
              </h2>
              <p className="mt-3.5 text-base leading-relaxed text-slate-400">
                {lang === "zh"
                  ? "点击任意命令标签即可带着真实捕获输出直达 CLI 工作台体验。"
                  : "Click any command badge to jump straight into the interactive CLI Playground with real captured outputs."}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-5 lg:grid-cols-12">
              {CAPABILITY_CARDS.map((card) => (
                <article
                  key={card.id}
                  className={`flex flex-col justify-between rounded-xl border p-7 transition ${
                    card.featured
                      ? "border-accent-amber/25 bg-surface hover:border-accent-amber/50 lg:col-span-7"
                      : "border-hairline bg-surface/70 hover:border-hairline-strong lg:col-span-5"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="text-accent-amber">{card.tag}</span>
                      <span className="rounded border border-hairline bg-canvas px-2 py-0.5 text-slate-400">
                        {card.highlight[lang]}
                      </span>
                    </div>
                    <h3 className="mt-4 text-xl font-semibold text-white">{card.title[lang]}</h3>
                    <p className="mt-2.5 text-sm leading-6 text-slate-400">{card.desc[lang]}</p>
                  </div>

                  <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-hairline pt-4 font-mono text-xs">
                    {card.commands.map((cmd) => (
                      <a
                        key={cmd}
                        href={`./playground.html?cmd=${encodeURIComponent(cmd)}${lang === "zh" ? "&lang=zh" : ""}`}
                        data-cmd-deeplink={cmd}
                        className="inline-flex items-center gap-1 rounded border border-hairline bg-canvas px-2.5 py-1 text-slate-200 transition hover:border-accent-amber/60 hover:text-accent-amber"
                      >
                        <span>{cmd}</span>
                        <span aria-hidden="true">↗</span>
                      </a>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* SCREEN 3: 13 Built-in MCP v2 Tools & 6 Tier-1 Client Manifests */}
        <section
          id="mcp-section"
          aria-labelledby="mcp-heading"
          className="border-b border-hairline bg-canvas"
        >
          <div className="mx-auto max-w-[1360px] px-5 py-20 sm:px-8">
            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <div className="font-mono text-xs uppercase tracking-widest text-accent-cyan">
                  MCP SDK V2 · AGENT ECOSYSTEM
                </div>
                <h2
                  id="mcp-heading"
                  className="mt-2.5 text-3xl font-semibold tracking-tight text-white"
                >
                  {lang === "zh"
                    ? "13 个内置 MCP 工具与 6 大主流客户端清单。"
                    : "13 built-in MCP tools and 6 Tier-1 client manifests."}
                </h2>
                <p className="mt-4 text-sm leading-7 text-slate-400">
                  {lang === "zh"
                    ? "通过 --tool-mode dynamic 可将 13 个工具收敛为 search_tools + execute_tool，大幅节省 Agent 上下文窗口；同时区分 spec-only 与 external-ts 两种目标 MCP 封装模式。"
                    : "Pass --tool-mode dynamic to collapse 13 tools into search_tools + execute_tool and conserve agent context. Packaging distinguishes spec-only and external-ts server modes cleanly."}
                </p>

                <div className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {CLIENT_PLATFORMS.map((c) => (
                    <div
                      key={c.name}
                      className="rounded-lg border border-hairline bg-surface px-3 py-2.5"
                    >
                      <div className="text-sm font-medium text-white">{c.name}</div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                        {c.file}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-7">
                <div className="overflow-hidden rounded-xl border border-hairline bg-surface">
                  <div className="flex items-center justify-between border-b border-hairline bg-elevated/70 px-4 py-2.5 font-mono text-[11px] text-slate-400">
                    <span>SELF-MCP TOOL REGISTRY</span>
                    <span className="text-accent-emerald">stdio / http / sse</span>
                  </div>
                  <div className="grid grid-cols-1 divide-y divide-hairline sm:grid-cols-2 sm:divide-y-0">
                    {MCP_TOOLS.map((tool) => (
                      <div
                        key={tool.name}
                        className="flex items-center justify-between border-b border-hairline px-4 py-2.5 text-xs sm:odd:border-r"
                      >
                        <code className="font-mono text-slate-200">{tool.name}</code>
                        <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent-cyan">
                          {tool.group}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SCREEN 4: Local-First Architecture */}
        <section
          id="architecture-section"
          aria-labelledby="trust-heading"
          className="border-b border-hairline bg-panel"
        >
          <div className="mx-auto max-w-[1360px] px-5 py-20 sm:px-8">
            <div className="max-w-3xl">
              <div className="font-mono text-xs uppercase tracking-widest text-accent-emerald">
                {lang === "zh" ? "架构与安全边界" : "ARCHITECTURE & SECURITY"}
              </div>
              <h2
                id="trust-heading"
                className="mt-2.5 text-3xl font-semibold tracking-tight text-white"
              >
                {lang === "zh" ? "从底层坚持本地优先与开放标准。" : "Local-first by construction."}
              </h2>
            </div>

            <div className="mt-10 grid grid-cols-1 gap-5 md:grid-cols-2">
              {TRUST_PILLARS.map((p) => (
                <div key={p.num} className="rounded-xl border border-hairline bg-surface p-7">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="text-accent-emerald">{p.num}</span>
                    <span className="text-slate-500">{p.highlight[lang]}</span>
                  </div>
                  <h3 className="mt-3 text-lg font-semibold text-white">{p.title[lang]}</h3>
                  <p className="mt-2 text-sm leading-6 text-slate-400">{p.desc[lang]}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SCREEN 5: FAQ & Final CTA */}
        <section id="faq-section" aria-labelledby="faq-heading" className="bg-canvas">
          <div className="mx-auto max-w-4xl px-5 py-20 sm:px-8">
            <h2 id="faq-heading" className="text-center text-3xl font-semibold tracking-tight text-white">
              {lang === "zh" ? "常见问题" : "Frequently asked questions."}
            </h2>

            <div className="mt-10 divide-y divide-hairline border-y border-hairline">
              {FAQ_ITEMS.map((item, idx) => (
                <details key={idx} className="faq-item py-5" open={idx === 0}>
                  <summary className="flex items-center justify-between gap-4 text-base font-medium text-white">
                    <span>{item.q[lang]}</span>
                    <span className="faq-plus shrink-0 font-mono text-lg text-slate-500" aria-hidden="true">
                      +
                    </span>
                  </summary>
                  <p className="mt-3 pr-8 text-sm leading-7 text-slate-400">{item.a[lang]}</p>
                </details>
              ))}
            </div>

            <div className="mt-16 rounded-2xl border border-accent-amber/30 bg-surface p-10 text-center shadow-blueprint">
              <h2 className="text-2xl font-semibold text-white sm:text-3xl">
                {lang === "zh"
                  ? "构建属于你的本地 API-to-Agent 编译器。"
                  : "Build your local API-to-Agent compiler."}
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-slate-400">
                {lang === "zh"
                  ? "下载最新版本，或在 CLI 工作台中交互体验真实命令输出。"
                  : "Download the latest GitHub release or explore all captured CLI commands interactively."}
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center rounded-lg bg-accent-amber px-6 text-sm font-semibold text-canvas hover:bg-accent-amber-hover"
                >
                  {lang === "zh" ? "前往 Releases 下载 ↗" : "Download Releases ↗"}
                </a>
                <a
                  href={`./playground.html${pageSuffix}`}
                  data-internal-page="./playground.html"
                  className="inline-flex h-10 items-center rounded-lg border border-hairline-strong bg-elevated px-5 text-sm font-medium text-white hover:border-accent-amber/60"
                >
                  {lang === "zh" ? "进入 CLI 工作台 →" : "Open CLI Playground →"}
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <Footer lang={lang} />
      <Toast message={toast} />
    </div>
  );
};
