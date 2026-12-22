import React, { useEffect, useRef, useState } from "react";
import {
  Lang,
  OsKind,
  PLATFORM_COMMANDS,
  README_EN_URL,
  README_ZH_URL,
  RELEASES_URL,
  REPO_URL,
} from "../data/site-data";

export function useLang(): [Lang, (next: Lang) => void] {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const qp = params.get("lang");
      if (qp === "zh" || qp === "en") return qp;
    } catch {
      // ignore sandboxed origin access
    }
    try {
      const saved = window.localStorage.getItem("spec2agent_lang");
      if (saved === "zh" || saved === "en") return saved;
    } catch {
      // ignore storage restrictions
    }
    return "en";
  });

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
      document.body.setAttribute("data-lang", next);
    } catch {
      // ignore
    }
    try {
      window.localStorage.setItem("spec2agent_lang", next);
    } catch {
      // ignore
    }
    try {
      if (window.location.protocol === "http:" || window.location.protocol === "https:") {
        const url = new URL(window.location.href);
        url.searchParams.set("lang", next);
        window.history.replaceState({}, "", url.toString());
      }
    } catch {
      // ignore SecurityError in about:srcdoc / file:// previews
    }
  };

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    document.body.setAttribute("data-lang", lang);
  }, [lang]);

  return [lang, setLang];
}

export const Toast: React.FC<{ message: string | null }> = ({ message }) => (
  <div
    id="toastEl"
    role="status"
    aria-live="polite"
    className={`fixed bottom-6 right-6 z-[120] rounded-lg border border-accent-amber/40 bg-elevated px-4 py-2.5 font-mono text-xs text-slate-100 shadow-2xl transition-all duration-200 ${
      message ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"
    }`}
  >
    {message || ""}
  </div>
);

interface HeaderProps {
  activePage: "index" | "playground";
  lang: Lang;
  onLangChange: (next: Lang) => void;
  onNotify: (msg: string) => void;
}

export const Header: React.FC<HeaderProps> = ({ activePage, lang, onLangChange, onNotify }) => {
  const [langOpen, setLangOpen] = useState(false);
  const [dlOpen, setDlOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setLangOpen(false);
        setDlOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLangOpen(false);
        setDlOpen(false);
      }
    };
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const docsUrl = lang === "zh" ? README_ZH_URL : README_EN_URL;
  const pageSuffix = lang === "zh" ? "?lang=zh" : "";

  const copyPlatform = async (os: OsKind) => {
    try {
      await navigator.clipboard.writeText(PLATFORM_COMMANDS[os]);
    } catch {
      // ignore clipboard refusal in headless contexts
    }
    setDlOpen(false);
    const label = os === "macos" ? "macOS" : os === "linux" ? "Linux" : "Windows";
    onNotify(lang === "zh" ? `已复制 ${label} 安装命令` : `Copied ${label} install command`);
  };

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-50 h-14 w-full border-b border-hairline bg-canvas/90 backdrop-blur-md"
    >
      <div className="mx-auto flex h-14 max-w-[1360px] items-center justify-between gap-4 px-5 sm:px-8">
        <div className="flex items-center gap-6">
          <a
            href={`./index.html${pageSuffix}`}
            data-internal-page="./index.html"
            className="flex items-center gap-2.5 whitespace-nowrap text-white transition-opacity hover:opacity-85"
          >
            <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-accent-amber/50 bg-accent-amber/15 font-mono text-[10px] font-bold text-accent-amber">
              S2
            </span>
            <span className="font-mono text-[15px] font-semibold tracking-tight">Spec2Agent</span>
            <span className="hidden rounded border border-hairline px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-400 sm:inline-block">
              v0.1.0
            </span>
          </a>

          <nav aria-label="Primary navigation" className="hidden items-center gap-5 md:flex">
            <a
              href={`./index.html${pageSuffix}`}
              data-internal-page="./index.html"
              className={`whitespace-nowrap text-sm font-medium transition-colors ${
                activePage === "index" ? "text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {lang === "zh" ? "总览" : "Overview"}
            </a>
            <a
              href={`./playground.html${pageSuffix}`}
              data-internal-page="./playground.html"
              className={`whitespace-nowrap text-sm font-medium transition-colors ${
                activePage === "playground" ? "text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {lang === "zh" ? "CLI 工作台" : "Playground"}
            </a>
            <a
              href={docsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="whitespace-nowrap text-sm font-medium text-slate-400 transition-colors hover:text-white"
            >
              {lang === "zh" ? "文档" : "Docs"}
            </a>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="whitespace-nowrap text-sm font-medium text-slate-400 transition-colors hover:text-white"
            >
              {lang === "zh" ? "版本发布" : "Releases"}
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Spec2Agent GitHub repository"
              className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium text-slate-400 transition-colors hover:text-white"
            >
              <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true">
                <path
                  d="M7.5 0.25C3.5 0.25 0.25 3.5 0.25 7.5C0.25 10.7 2.33 13.42 5.21 14.38C5.57 14.45 5.7 14.22 5.7 14.03C5.7 13.86 5.7 13.4 5.69 12.8C3.68 13.24 3.25 11.83 3.25 11.83C2.92 10.99 2.45 10.76 2.45 10.76C1.79 10.31 2.5 10.32 2.5 10.32C3.22 10.38 3.61 11.07 3.61 11.07C4.25 12.18 5.3 11.86 5.72 11.67C5.78 11.21 5.97 10.89 6.18 10.7C4.57 10.52 2.87 9.9 2.87 7.12C2.87 6.33 3.16 5.68 3.62 5.18C3.55 4.99 3.3 4.26 3.69 3.26C3.69 3.26 4.3 3.06 5.69 4C6.26 3.84 6.88 3.76 7.5 3.76C8.12 3.76 8.74 3.84 9.32 4C10.7 3.06 11.31 3.26 11.31 3.26C11.7 4.26 11.45 4.99 11.38 5.18C11.84 5.68 12.12 6.33 12.12 7.12C12.12 9.91 10.43 10.52 8.81 10.7C9.07 10.92 9.31 11.36 9.31 12.04C9.31 13.01 9.3 13.79 9.3 14.03C9.3 14.22 9.43 14.45 9.8 14.38C12.67 13.42 14.75 10.7 14.75 7.5C14.75 3.5 11.5 0.25 7.5 0.25Z"
                  fill="currentColor"
                />
              </svg>
              <span>GitHub</span>
            </a>
          </nav>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Language Dropdown */}
          <div className="relative">
            <button
              type="button"
              id="langMenuBtn"
              aria-haspopup="menu"
              aria-expanded={langOpen}
              aria-controls="langMenuPanel"
              aria-label="Change language"
              onClick={() => {
                setLangOpen((v) => !v);
                setDlOpen(false);
              }}
              className="flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm text-slate-300 transition-colors hover:bg-white/[0.06] hover:text-white"
            >
              <span id="langCurrentLabel">{lang === "zh" ? "中文" : "EN"}</span>
              <span className="font-mono text-[10px] text-slate-500">▾</span>
            </button>

            <div
              id="langMenuPanel"
              role="menu"
              aria-labelledby="langMenuBtn"
              hidden={!langOpen}
              className="absolute right-0 top-full mt-2 w-36 rounded-lg border border-hairline-strong bg-elevated p-1 shadow-2xl"
            >
              <button
                type="button"
                role="menuitemradio"
                data-lang-option="en"
                aria-checked={lang === "en"}
                onClick={() => {
                  onLangChange("en");
                  setLangOpen(false);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm text-slate-200 hover:bg-white/[0.08]"
              >
                <span>English</span>
                {lang === "en" && <span className="font-mono text-xs text-accent-amber">✓</span>}
              </button>
              <button
                type="button"
                role="menuitemradio"
                data-lang-option="zh"
                aria-checked={lang === "zh"}
                onClick={() => {
                  onLangChange("zh");
                  setLangOpen(false);
                }}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-sm text-slate-200 hover:bg-white/[0.08]"
              >
                <span>简体中文</span>
                {lang === "zh" && <span className="font-mono text-xs text-accent-amber">✓</span>}
              </button>
            </div>
          </div>

          {/* Split Download Button */}
          <div className="relative">
            <div className="inline-flex items-center">
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center whitespace-nowrap rounded-l-md bg-accent-amber px-3 text-xs font-semibold text-canvas transition-colors hover:bg-accent-amber-hover"
              >
                {lang === "zh" ? "下载" : "Download"}
              </a>
              <button
                type="button"
                id="downloadMenuBtn"
                aria-haspopup="menu"
                aria-expanded={dlOpen}
                aria-controls="downloadMenuPanel"
                aria-label="Download for other platforms"
                onClick={() => {
                  setDlOpen((v) => !v);
                  setLangOpen(false);
                }}
                className="inline-flex h-8 items-center rounded-r-md border-l border-canvas/20 bg-accent-amber px-2 text-xs font-semibold text-canvas transition-colors hover:bg-accent-amber-hover"
              >
                ▾
              </button>
            </div>

            <div
              id="downloadMenuPanel"
              role="menu"
              aria-labelledby="downloadMenuBtn"
              hidden={!dlOpen}
              className="absolute right-0 top-full mt-2 w-64 rounded-xl border border-hairline-strong bg-elevated p-1.5 shadow-2xl"
            >
              <div className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-wider text-slate-500">
                {lang === "zh" ? "复制安装命令" : "Copy Install Command"}
              </div>
              <button
                type="button"
                role="menuitem"
                data-copy-platform="macos"
                onClick={() => copyPlatform("macos")}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm text-slate-200 hover:bg-white/[0.08]"
              >
                <span>macOS (Apple Silicon / Intel)</span>
                <span className="font-mono text-xs text-slate-500">⌘</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-copy-platform="linux"
                onClick={() => copyPlatform("linux")}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm text-slate-200 hover:bg-white/[0.08]"
              >
                <span>Linux (x64 / arm64)</span>
                <span className="font-mono text-xs text-slate-500">$</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-copy-platform="windows"
                onClick={() => copyPlatform("windows")}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm text-slate-200 hover:bg-white/[0.08]"
              >
                <span>Windows (PowerShell 7+)</span>
                <span className="font-mono text-xs text-slate-500">PS</span>
              </button>
              <div className="my-1 border-t border-hairline" />
              <a
                role="menuitem"
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="block rounded-md px-2.5 py-1.5 text-sm text-slate-300 hover:bg-white/[0.08] hover:text-white"
              >
                {lang === "zh" ? "查看 GitHub 全部版本 ↗" : "All Releases on GitHub ↗"}
              </a>
              <a
                role="menuitem"
                href={`./playground.html${pageSuffix}`}
                data-internal-page="./playground.html"
                className="block rounded-md px-2.5 py-1.5 text-sm text-accent-amber hover:bg-white/[0.08]"
              >
                {lang === "zh" ? "进入 CLI 工作台 →" : "Open CLI Playground →"}
              </a>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};

export const Footer: React.FC<{ lang: Lang; activePage?: "index" | "playground" }> = ({
  lang,
  activePage = "index",
}) => {
  const docsUrl = lang === "zh" ? README_ZH_URL : README_EN_URL;
  const pageSuffix = lang === "zh" ? "?lang=zh" : "";
  const homeAnchorPrefix = activePage === "index" ? "" : `./index.html${pageSuffix}`;

  return (
    <footer className="border-t border-hairline bg-panel">
      <div className="mx-auto max-w-[1360px] px-5 py-14 sm:px-8">
        <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
          <div className="md:col-span-5">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-5 w-5 items-center justify-center rounded border border-accent-amber/50 bg-accent-amber/15 font-mono text-[10px] font-bold text-accent-amber">
                S2
              </span>
              <span className="font-mono text-sm font-semibold text-white">Spec2Agent</span>
            </div>
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-slate-400">
              {lang === "zh"
                ? "本地优先的 API-to-Agent 编译器。零云端、零 Docker，将 OpenAPI 规范与源码编译为 SQLite FTS5 RAG、离线交互文档与 MCP v2 工具。"
                : "Local-first API-to-Agent compiler. Turn OpenAPI specs and source code into SQLite FTS5 RAG, offline docs, and MCP v2 tools with zero cloud."}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-8 md:col-span-7">
            <div>
              <h3 className="font-mono text-xs uppercase tracking-wider text-slate-500">
                {lang === "zh" ? "产品" : "Product"}
              </h3>
              <ul className="mt-3 space-y-2 text-sm text-slate-400">
                <li>
                  <a href={`./index.html${pageSuffix}`} className="hover:text-white">
                    {lang === "zh" ? "首页" : "Overview"}
                  </a>
                </li>
                <li>
                  <a href={`${homeAnchorPrefix}#capabilities-section`} className="hover:text-white">
                    {lang === "zh" ? "核心能力" : "Capabilities"}
                  </a>
                </li>
                <li>
                  <a href={`./playground.html${pageSuffix}`} className="hover:text-white">
                    {lang === "zh" ? "CLI 工作台" : "Playground"}
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="font-mono text-xs uppercase tracking-wider text-slate-500">
                {lang === "zh" ? "开发者" : "Developers"}
              </h3>
              <ul className="mt-3 space-y-2 text-sm text-slate-400">
                <li>
                  <a href={docsUrl} target="_blank" rel="noopener noreferrer" className="hover:text-white">
                    {lang === "zh" ? "完整文档 ↗" : "Documentation ↗"}
                  </a>
                </li>
                <li>
                  <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer" className="hover:text-white">
                    {lang === "zh" ? "版本发布 ↗" : "Releases ↗"}
                  </a>
                </li>
                <li>
                  <a href={`${homeAnchorPrefix}#mcp-section`} className="hover:text-white">
                    {lang === "zh" ? "MCP 工具 (13)" : "MCP Tools (13)"}
                  </a>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="font-mono text-xs uppercase tracking-wider text-slate-500">
                {lang === "zh" ? "开源" : "Open Source"}
              </h3>
              <ul className="mt-3 space-y-2 text-sm text-slate-400">
                <li>
                  <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="hover:text-white">
                    GitHub ↗
                  </a>
                </li>
                <li>
                  <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer" className="hover:text-white">
                    Issues ↗
                  </a>
                </li>
                <li>
                  <a href={`${REPO_URL}/pulls`} target="_blank" rel="noopener noreferrer" className="hover:text-white">
                    Pull Requests ↗
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-6 font-mono text-xs text-slate-500">
          <span>© 2026 Spec2Agent · Local-First Open-Source Toolchain · Node.js &gt;= 22.13</span>
          <span>SQLite FTS5 · OpenAPI 3.0.3 · MCP SDK v2</span>
        </div>
      </div>
    </footer>
  );
};
