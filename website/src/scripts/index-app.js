import "../styles/compiled.css";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import HERO_OUTPUTS from "../data/hero-outputs.json";
import { initI18n, getLang, showToast } from "./i18n.js";
import { createTerminalController, ANSI } from "./terminal.js";
import { initLazyCinema } from "./cinema.js";

gsap.registerPlugin(ScrollTrigger);

// Expose for E2E verification of real captured outputs hydration
window.REAL_CAPTURED_OUTPUTS = HERO_OUTPUTS;

document.addEventListener("DOMContentLoaded", () => {
  initI18n();

  // Copy install command button
  const copyBtn = document.getElementById("copyHeroCmdBtn");
  const INSTALL_CMD = "git clone https://github.com/my-viggo-pod/api-forge.git && cd api-forge && npm ci && npm run build";
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(INSTALL_CMD);
      } catch {}
      showToast(getLang() === "zh" ? "已复制安装命令" : "Install command copied");
    });
  }

  // Hero multi-OS xterm terminal
  const heroTerm = createTerminalController("heroXtermMount", {
    fontSize: 12.5,
    statusId: "heroTermStatus"
  });

  const HERO_SCENES = {
    cli: {
      cmd: "api-forge ingest " + (HERO_OUTPUTS.ingest?.args || "--source payments-openapi.yaml --domain api"),
      stages: ["parse", "chunk", "index(sqlite-fts5)"],
      lines: (HERO_OUTPUTS.ingest?.textLines || []).map((l) => ANSI.green + l + ANSI.reset),
      exitCode: HERO_OUTPUTS.ingest?.exitCode ?? 0
    },
    cicd: {
      cmd: "api-forge gen-eval " + (HERO_OUTPUTS["gen-eval"]?.args || "--input payments-openapi.yaml --output ./out/eval"),
      stages: ["load_spec", "mock_gen", "generate(pytest)"],
      lines: (HERO_OUTPUTS["gen-eval"]?.textLines || []).map((l) => ANSI.cyan + l + ANSI.reset),
      exitCode: HERO_OUTPUTS["gen-eval"]?.exitCode ?? 0
    },
    harness: {
      cmd: "api-forge mcp " + (HERO_OUTPUTS.mcp?.args || "--transport stdio --tool-mode individual --dry-run"),
      stages: ["mcp_v2", "register_11_tools"],
      lines: (HERO_OUTPUTS.mcp?.textLines || []).map((l) => ANSI.purple + l + ANSI.reset),
      exitCode: HERO_OUTPUTS.mcp?.exitCode ?? 0
    },
    rag: {
      cmd: "api-forge kb query " + (HERO_OUTPUTS["kb query"]?.args || '--q "refund idempotency" --domain api'),
      stages: ["fts5_bm25", "rrf_rank", "attach_citations"],
      lines: (HERO_OUTPUTS["kb query"]?.textLines || []).map((l) => ANSI.soft + l + ANSI.reset),
      exitCode: HERO_OUTPUTS["kb query"]?.exitCode ?? 0
    }
  };

  let activeScene = "cli";
  function runHeroScene(key) {
    activeScene = key;
    const sc = HERO_SCENES[key] || HERO_SCENES.cli;
    if (heroTerm) {
      heroTerm.runAnimated(heroTerm.formatPaths(sc.cmd), sc.stages, sc.lines, sc.exitCode);
    }
  }

  document.querySelectorAll("[data-hero-os]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const os = btn.getAttribute("data-hero-os");
      document.querySelectorAll("[data-hero-os]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      if (heroTerm) heroTerm.setOs(os);
      runHeroScene(activeScene);
    });
  });

  document.querySelectorAll("[data-hero-scene]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sc = btn.getAttribute("data-hero-scene");
      document.querySelectorAll("[data-hero-scene]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      runHeroScene(sc);
    });
  });

  if (heroTerm) {
    heroTerm.setOs("linux");
    runHeroScene("cli");
  }

  // Lazy-loaded 3D Cinema
  initLazyCinema();

  // Subtle metric count-up on scroll (respects prefers-reduced-motion)
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduceMotion) {
    document.querySelectorAll(".metric-num[data-target]").forEach((el) => {
      const target = parseInt(el.getAttribute("data-target") || "0", 10);
      if (target <= 0) return;
      const obj = { val: 0 };
      gsap.to(obj, {
        val: target,
        duration: 0.9,
        ease: "power2.out",
        scrollTrigger: { trigger: "#metrics-band", start: "top 88%", once: true },
        onUpdate: () => {
          el.textContent = String(Math.round(obj.val));
        }
      });
    });
  }
});
