import React, { useEffect, useMemo, useState } from "react";
import CAPTURED_RAW from "./data/captured-cli-outputs.json";
import { CMD_DESCRIPTIONS, MCP_TOOLS, OsKind, README_EN_URL, README_ZH_URL } from "./data/site-data";
import { Footer, Header, Toast, useLang } from "./components/Layout";

interface CapturedCommand {
  args?: string;
  exitCode?: number;
  textLines?: string[];
  jsonText?: string;
  ndjsonLines?: string[];
}

const CAPTURED_MAP = CAPTURED_RAW as Record<string, CapturedCommand>;
const COMMAND_IDS = Object.keys(CAPTURED_MAP);

type OutputFormat = "text" | "json" | "ndjson";
type SidebarMode = "cli" | "mcp";

export const AppPlayground: React.FC = () => {
  const [lang, setLang] = useLang();
  const [os, setOs] = useState<OsKind>("linux");
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>("cli");
  const [search, setSearch] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [format, setFormat] = useState<OutputFormat>("text");
  const [dryRun, setDryRun] = useState(false);
  const [useWorkdir, setUseWorkdir] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const [activeCmd, setActiveCmd] = useState<string>(() => {
    const qp = new URLSearchParams(window.location.search).get("cmd");
    if (qp && CAPTURED_MAP[qp]) return qp;
    return COMMAND_IDS.includes("parse") ? "parse" : COMMAND_IDS[0];
  });

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2000);
  };

  useEffect(() => {
    document.body.setAttribute("data-os", os);
  }, [os]);

  const filteredCmds = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return COMMAND_IDS;
    return COMMAND_IDS.filter((id) => {
      const desc = CMD_DESCRIPTIONS[id]?.[lang] || "";
      return id.toLowerCase().includes(q) || desc.toLowerCase().includes(q);
    });
  }, [search, lang]);

  const entry = CAPTURED_MAP[activeCmd] || {};
  const exitCode = entry.exitCode ?? 0;

  const builtCommandLine = useMemo(() => {
    const parts = [`spec2agent ${activeCmd}`];
    if (entry.args) parts.push(entry.args);
    if (useWorkdir) parts.push("--workdir ./workspace");
    if (dryRun) parts.push("--dry-run");
    if (format === "json") parts.push("--json");
    if (format === "ndjson") parts.push("--ndjson");
    return parts.join(" ");
  }, [activeCmd, entry.args, format, dryRun, useWorkdir]);

  const formattedOutput = useMemo(() => {
    if (format === "json") return entry.jsonText || JSON.stringify({ ok: exitCode === 0, command: activeCmd }, null, 2);
    if (format === "ndjson") {
      return (entry.ndjsonLines || []).join("\n") || JSON.stringify({ type: "result", command: activeCmd, exitCode });
    }
    return (entry.textLines || []).join("\n") || "(no stdout)";
  }, [activeCmd, entry, exitCode, format]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualInput.trim().replace(/^spec2agent\s+/i, "");
    if (!cleaned) return;
    const match =
      COMMAND_IDS.find((id) => id === cleaned) ||
      COMMAND_IDS.find((id) => cleaned.startsWith(id)) ||
      COMMAND_IDS.find((id) => id.includes(cleaned));
    if (match) {
      setActiveCmd(match);
      setSidebarMode("cli");
      setManualInput("");
      notify(lang === "zh" ? `已执行 spec2agent ${match}` : `Ran spec2agent ${match}`);
    } else {
      notify(lang === "zh" ? `未找到命令: ${cleaned}` : `Unknown command: ${cleaned}`);
    }
  };

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(builtCommandLine);
    } catch {
      // ignore
    }
    notify(lang === "zh" ? "已复制命令" : "Command copied");
  };

  const docsUrl = lang === "zh" ? README_ZH_URL : README_EN_URL;

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-slate-100">
      <a
        href="#view-playground"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-accent-amber focus:px-3 py-2 focus:text-xs focus:font-semibold focus:text-canvas"
      >
        {lang === "zh" ? "跳转到主内容" : "Skip to main content"}
      </a>

      <Header activePage="playground" lang={lang} onLangChange={setLang} onNotify={notify} />

      <main id="view-playground" className="flex-1">
        {/* Top Header Band */}
        <section className="border-b border-hairline bg-panel">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-end justify-between gap-4 px-5 py-6 sm:px-8">
            <div className="max-w-3xl">
              <div className="font-mono text-[11px] uppercase tracking-widest text-accent-amber">
                SPEC2AGENT · INTERACTIVE WORKBENCH
              </div>
              <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
                {lang === "zh"
                  ? `在线探索全部 ${COMMAND_IDS.length} 条捕获命令与 13 个 MCP 工具。`
                  : `Explore ${COMMAND_IDS.length} captured CLI commands & 13 MCP tools.`}
              </h1>
              <p className="mt-2 text-sm text-slate-400">
                {lang === "zh"
                  ? "切换 Linux / macOS / Windows 终端外壳、组合 text / --json / --ndjson 与全局标志，查看来自真实 bin/spec2agent 的输出。"
                  : "Switch OS shells, toggle text / --json / --ndjson formats and global flags, and inspect real captured bin/spec2agent outputs."}
              </p>
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-surface p-1">
              {(["linux", "macos", "windows"] as OsKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  data-pg-os={kind}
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
          </div>
        </section>

        {/* Desktop 3-Pane Workbench */}
        <section className="mx-auto max-w-[1440px] px-5 py-6 sm:px-8">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Pane 1: Command List / MCP Tools */}
            <aside className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-hairline bg-surface lg:col-span-3">
              <div className="border-b border-hairline p-3">
                <div className="mb-2.5 grid grid-cols-2 gap-1 rounded-lg border border-hairline bg-canvas p-1 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSidebarMode("cli")}
                    className={`rounded-md py-1 transition ${
                      sidebarMode === "cli"
                        ? "bg-elevated font-semibold text-white"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    CLI ({COMMAND_IDS.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSidebarMode("mcp")}
                    className={`rounded-md py-1 transition ${
                      sidebarMode === "mcp"
                        ? "bg-elevated font-semibold text-accent-cyan"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    MCP ({MCP_TOOLS.length})
                  </button>
                </div>

                {sidebarMode === "cli" && (
                  <input
                    id="pgCmdSearch"
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search spec2agent commands"
                    placeholder={lang === "zh" ? "过滤命令或关键词..." : "Filter commands..."}
                    className="w-full rounded-md border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-white placeholder-slate-500 focus:border-accent-amber"
                  />
                )}
              </div>

              <div id="pgCmdList" className="subtle-scroll flex-1 overflow-y-auto p-2">
                {sidebarMode === "cli"
                  ? filteredCmds.map((id) => {
                      const active = id === activeCmd;
                      const code = CAPTURED_MAP[id]?.exitCode ?? 0;
                      return (
                        <button
                          key={id}
                          type="button"
                          data-cmd-id={id}
                          onClick={() => setActiveCmd(id)}
                          className={`mb-1 flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition ${
                            active
                              ? "border border-accent-amber/40 bg-elevated text-white"
                              : "border border-transparent text-slate-300 hover:bg-white/[0.04]"
                          }`}
                        >
                          <span className="font-mono text-xs font-medium">{id}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                              code === 0
                                ? "bg-accent-emerald/15 text-accent-emerald"
                                : "bg-accent-rose/15 text-accent-rose"
                            }`}
                          >
                            {code}
                          </span>
                        </button>
                      );
                    })
                  : MCP_TOOLS.map((tool) => {
                      const canJump = Boolean(CAPTURED_MAP[tool.cli]);
                      return (
                        <button
                          key={tool.name}
                          type="button"
                          onClick={() => {
                            if (canJump) {
                              setActiveCmd(tool.cli);
                              setSidebarMode("cli");
                            } else {
                              notify(
                                lang === "zh"
                                  ? `${tool.name} 为本地环境诊断工具`
                                  : `${tool.name} runs local diagnostics`
                              );
                            }
                          }}
                          className="mb-1 flex w-full items-center justify-between rounded-lg border border-transparent px-3 py-2 text-left text-slate-300 transition hover:bg-white/[0.04]"
                        >
                          <span className="truncate font-mono text-[11px]">{tool.name}</span>
                          <span className="shrink-0 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent-cyan">
                            {tool.group}
                          </span>
                        </button>
                      );
                    })}
              </div>
            </aside>

            {/* Pane 2: Terminal Viewer + Manual Input */}
            <div className="flex h-[620px] flex-col gap-3 lg:col-span-6">
              <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-hairline bg-surface shadow-blueprint">
                <div className="term-chrome-bar chrome-linux items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-2 font-mono text-[11px] text-slate-300">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-sm bg-accent-emerald" />
                    <span>bash — ~/workspace/spec2agent</span>
                  </div>
                  <span id="pgTermStatus" className="text-accent-emerald">
                    READY · EXIT {exitCode}
                  </span>
                </div>
                <div className="term-chrome-bar chrome-macos items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-2 font-mono text-[11px] text-slate-300">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f56]" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#ffbd2e]" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#27c93f]" />
                    <span className="ml-2">iTerm2 · -zsh</span>
                  </div>
                  <span className="text-accent-emerald">EXIT {exitCode}</span>
                </div>
                <div className="term-chrome-bar chrome-windows items-center justify-between border-b border-hairline bg-elevated/80 px-4 py-1.5 font-mono text-[11px] text-slate-300">
                  <span className="rounded border border-hairline bg-canvas px-2.5 py-0.5 text-white">
                    PowerShell 7.5
                  </span>
                  <span className="text-accent-emerald">EXIT {exitCode}</span>
                </div>

                {/* Command Bar */}
                <div className="flex items-center justify-between gap-2 border-b border-hairline bg-panel px-4 py-2.5 font-mono text-xs">
                  <code className="min-w-0 truncate text-accent-amber">
                    {os === "windows" ? "PS> " : "$ "}
                    {builtCommandLine}
                  </code>
                  <button
                    type="button"
                    onClick={copyCommand}
                    className="shrink-0 rounded border border-hairline bg-elevated px-2 py-0.5 text-[11px] text-slate-200 hover:border-accent-amber/60"
                  >
                    {lang === "zh" ? "复制" : "Copy"}
                  </button>
                </div>

                {/* Output Body */}
                <pre className="subtle-scroll min-h-0 flex-1 overflow-auto bg-canvas p-4 font-mono text-[12.5px] leading-6 text-slate-200">
                  <code>{formattedOutput}</code>
                </pre>

                <div className="flex items-center justify-between border-t border-hairline bg-panel px-4 py-1.5 font-mono text-[10px] text-slate-500">
                  <span className="truncate">
                    {lang === "zh" ? "真实捕获来源: bin/spec2agent" : "Captured from real bin/spec2agent"}
                  </span>
                  <span className={exitCode === 0 ? "text-accent-emerald" : "text-accent-rose"}>
                    exit {exitCode}
                  </span>
                </div>
              </div>

              <form
                id="pgManualForm"
                onSubmit={handleManualSubmit}
                className="flex items-center gap-2 rounded-xl border border-hairline bg-surface p-2"
              >
                <span className="pl-2 font-mono text-xs text-accent-amber">$ spec2agent</span>
                <input
                  id="pgManualInput"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  aria-label="Type a spec2agent subcommand to run"
                  placeholder={lang === "zh" ? "例如：lint、read-code、kb query" : "e.g. lint, read-code, kb query"}
                  className="min-w-0 flex-1 bg-transparent font-mono text-xs text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-md bg-accent-amber px-3.5 py-1.5 font-mono text-xs font-semibold text-canvas transition hover:bg-accent-amber-hover"
                >
                  {lang === "zh" ? "运行" : "Run"}
                </button>
              </form>
            </div>

            {/* Pane 3: Flags & Command Metadata */}
            <aside className="flex h-[620px] flex-col overflow-hidden rounded-xl border border-hairline bg-surface p-4 lg:col-span-3">
              <div className="flex items-center justify-between border-b border-hairline pb-3">
                <span className="font-mono text-[11px] uppercase tracking-wider text-slate-500">
                  {lang === "zh" ? "命令参数与格式" : "Command Flags"}
                </span>
                <span
                  id="pgActiveExitBadge"
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                    exitCode === 0
                      ? "border-accent-emerald/30 text-accent-emerald"
                      : "border-accent-rose/30 text-accent-rose"
                  }`}
                >
                  exit {exitCode}
                </span>
              </div>

              <div className="mt-3">
                <div id="pgActiveCmdTitle" className="font-mono text-sm font-semibold text-white">
                  spec2agent {activeCmd}
                </div>
                <p id="pgActiveCmdDesc" className="mt-1.5 text-xs leading-5 text-slate-400">
                  {CMD_DESCRIPTIONS[activeCmd]?.[lang] || ""}
                </p>
              </div>

              <div className="mt-5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  {lang === "zh" ? "输出格式" : "Output Format"}
                </div>
                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  {(["text", "json", "ndjson"] as OutputFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-value={fmt}
                      aria-pressed={format === fmt}
                      onClick={() => setFormat(fmt)}
                      className={`rounded-md border py-1.5 font-mono text-[11px] transition ${
                        format === fmt
                          ? "border-accent-amber/60 bg-accent-amber/15 text-accent-amber"
                          : "border-hairline bg-canvas text-slate-400 hover:text-white"
                      }`}
                    >
                      {fmt === "text" ? "text" : `--${fmt}`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  {lang === "zh" ? "全局标志" : "Global Flags"}
                </div>
                <div className="mt-2 flex flex-col gap-1.5">
                  <button
                    type="button"
                    id="pgDryRunBtn"
                    aria-pressed={dryRun}
                    onClick={() => setDryRun((v) => !v)}
                    className={`rounded-md border px-3 py-1.5 text-left font-mono text-[11px] transition ${
                      dryRun
                        ? "border-accent-cyan/60 bg-accent-cyan/15 text-accent-cyan"
                        : "border-hairline bg-canvas text-slate-400 hover:text-white"
                    }`}
                  >
                    --dry-run
                  </button>
                  <button
                    type="button"
                    id="pgWorkdirBtn"
                    aria-pressed={useWorkdir}
                    onClick={() => setUseWorkdir((v) => !v)}
                    className={`rounded-md border px-3 py-1.5 text-left font-mono text-[11px] transition ${
                      useWorkdir
                        ? "border-accent-cyan/60 bg-accent-cyan/15 text-accent-cyan"
                        : "border-hairline bg-canvas text-slate-400 hover:text-white"
                    }`}
                  >
                    --workdir ./workspace
                  </button>
                </div>
              </div>

              <div className="mt-5 flex-1 overflow-y-auto">
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
                  {lang === "zh" ? "默认参数" : "Default Arguments"}
                </div>
                <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-hairline bg-canvas p-2.5 font-mono text-[11px] text-slate-300">
                  {entry.args || (lang === "zh" ? "（无需必填参数）" : "(no required flags)")}
                </pre>
              </div>

              <a
                href={docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 block rounded-lg border border-hairline bg-elevated px-3 py-2 text-center font-mono text-[11px] text-slate-200 transition hover:border-accent-amber/50 hover:text-accent-amber"
              >
                {lang === "zh" ? "在 GitHub 查看完整文档 ↗" : "Open full README on GitHub ↗"}
              </a>
            </aside>
          </div>
        </section>
      </main>

      <Footer lang={lang} />
      <Toast message={toast} />
    </div>
  );
};
