import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

export const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[38;5;244m",
  white: "\x1b[38;5;255m",
  soft: "\x1b[38;5;250m",
  purple: "\x1b[38;5;183m",
  green: "\x1b[38;5;114m",
  amber: "\x1b[38;5;221m",
  red: "\x1b[38;5;203m",
  cyan: "\x1b[38;5;117m"
};

export function createTerminalController(mountId, opts = {}) {
  const mount = document.getElementById(mountId);
  if (!mount) return null;

  let term = null;
  let fitAddon = null;
  let fallbackPre = null;

  try {
    term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: opts.fontSize || 12.5,
      lineHeight: 1.5,
      cursorBlink: true,
      cursorStyle: "bar",
      convertEol: true,
      theme: {
        background: "#070709",
        foreground: "#d6d7dc",
        cursor: "#bc9bff",
        selectionBackground: "rgba(188,155,255,0.28)"
      }
    });
    fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(mount);
    try { fitAddon.fit(); } catch {}
    window.addEventListener("resize", () => {
      try { fitAddon.fit(); } catch {}
    });
  } catch {
    // Graceful static <pre> fallback if xterm fails
    fallbackPre = document.createElement("pre");
    fallbackPre.className = "h-full w-full overflow-auto p-4 font-mono-code text-xs text-[var(--ink-body)]";
    mount.appendChild(fallbackPre);
  }

  let runToken = 0;

  const ctrl = {
    os: "linux",
    format: "text",
    dryRun: false,
    workdir: false,
    setOs(os) {
      ctrl.os = os;
      document.body.setAttribute("data-os", os);
      if (term) {
        const bg = os === "macos" ? "#0e0e11" : (os === "windows" ? "#0a0a0c" : "#070709");
        term.options.theme = { ...term.options.theme, background: bg };
      }
    },
    promptStr() {
      if (ctrl.os === "windows") return ANSI.cyan + "PS C:\\work\\spec2agent> " + ANSI.reset;
      if (ctrl.os === "macos") return ANSI.purple + "spec2agent" + ANSI.dim + " % " + ANSI.reset;
      return ANSI.green + "dev@local" + ANSI.dim + ":~/spec2agent$ " + ANSI.reset;
    },
    formatPaths(s) {
      if (ctrl.os !== "windows") return s;
      return s.replace(/\.\/([a-zA-Z0-9_.\-/]+)/g, (_, p) => ".\\" + p.replace(/\//g, "\\"));
    },
    clear() {
      if (term) term.clear();
      if (fallbackPre) fallbackPre.textContent = "";
    },
    writeln(line) {
      if (term) {
        term.writeln(line);
      } else if (fallbackPre) {
        fallbackPre.textContent += line.replace(/\x1b\[[0-9;]*m/g, "") + "\n";
        fallbackPre.scrollTop = fallbackPre.scrollHeight;
      }
    },
    write(str) {
      if (term) {
        term.write(str);
      } else if (fallbackPre) {
        fallbackPre.textContent += str.replace(/\x1b\[[0-9;]*m/g, "");
      }
    },
    async runAnimated(fullCmd, stages, outLines, exitCode) {
      const token = ++runToken;
      const t0 = performance.now();
      ctrl.clear();
      ctrl.write(ctrl.promptStr());

      // Fast type-in
      const step = Math.max(2, Math.ceil(fullCmd.length / 18));
      for (let i = 0; i < fullCmd.length; i += step) {
        if (token !== runToken) return;
        ctrl.write(ANSI.white + fullCmd.slice(i, i + step) + ANSI.reset);
        await new Promise((r) => setTimeout(r, 12));
      }
      ctrl.writeln("");

      for (const st of stages) {
        if (token !== runToken) return;
        ctrl.writeln(ANSI.dim + "  [" + st + "]" + ANSI.reset);
        if (opts.stderrId) {
          const eEl = document.getElementById(opts.stderrId);
          if (eEl) eEl.textContent = "stage -> " + st;
        }
        await new Promise((r) => setTimeout(r, 45));
      }

      for (const line of outLines) {
        if (token !== runToken) return;
        ctrl.writeln(line);
        await new Promise((r) => setTimeout(r, 18));
      }

      if (token !== runToken) return;
      const ms = Math.max(12, Math.round(performance.now() - t0));
      const col = exitCode === 0 ? ANSI.green : (exitCode === 6 ? ANSI.amber : ANSI.red);
      ctrl.writeln("");
      ctrl.writeln(col + "✓ exit " + exitCode + ANSI.reset + ANSI.dim + " · " + ms + "ms · " + ctrl.os + ANSI.reset);

      if (opts.statusId) {
        const sEl = document.getElementById(opts.statusId);
        if (sEl) sEl.textContent = "EXIT " + exitCode + " · 2.5x";
      }
      if (opts.wireBadgeId) {
        const wEl = document.getElementById(opts.wireBadgeId);
        if (wEl) wEl.textContent = "exit " + exitCode + " (" + ms + "ms)";
      }
      if (opts.stderrId) {
        const eEl = document.getElementById(opts.stderrId);
        if (eEl) eEl.textContent = "done -> exit=" + exitCode + " (" + ms + "ms)";
      }
    }
  };

  return ctrl;
}
