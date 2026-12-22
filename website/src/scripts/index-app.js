import "../styles/compiled.css";
import HERO_OUTPUTS from "../data/hero-outputs.json";
import CAPTURED_OUTPUTS from "../data/captured-cli-outputs.json";
import SITE_TRUTH from "../data/site-truth.json";
import { initI18n, getLang, showToast } from "./i18n.js";
import { createTerminalController, ANSI } from "./terminal.js";

// Expose for E2E verification of real captured outputs hydration
window.REAL_CAPTURED_OUTPUTS = HERO_OUTPUTS;
window.SITE_TRUTH = SITE_TRUTH;

document.addEventListener("DOMContentLoaded", () => {

  // Hydrate input format list and Tier-1 client chips directly from repository-scanned SITE_TRUTH
  function hydrateInputsFromTruth() {
    const listEl = document.getElementById("inputsList");
    if (listEl && Array.isArray(SITE_TRUTH.inputGroups)) {
      const items = listEl.querySelectorAll(":scope > li");
      SITE_TRUTH.inputGroups.forEach((group, idx) => {
        const li = items[idx];
        if (!li) return;
        const cols = li.querySelectorAll(":scope > div");
        const tokensCol = cols[1];
        const outCol = cols[2];
        if (tokensCol && Array.isArray(group.tokens)) {
          tokensCol.innerHTML = group.tokens
            .map((tok, tIdx) => {
              const isMuted = tok.startsWith("+");
              const cls = isMuted
                ? "rounded border border-white/[0.1] bg-black/50 px-2 py-0.5 text-[var(--text-muted)]"
                : "rounded border border-white/[0.1] bg-black/50 px-2 py-0.5 text-[var(--ink-body)]";
              return `<span class="${cls}">${tok}</span>`;
            })
            .join("");
        }
        if (outCol && group.output) {
          outCol.textContent = group.output;
        }
      });
    }

    const clientsEl = document.getElementById("tier1ClientsList");
    if (clientsEl && Array.isArray(SITE_TRUTH.tier1Clients)) {
      clientsEl.innerHTML = SITE_TRUTH.tier1Clients
        .map((name) => `<span class="rounded-lg border border-white/[0.09] bg-white/[0.03] px-3 py-1.5">${name}</span>`)
        .join("");
    }
  }
  hydrateInputsFromTruth();

  initI18n();

  // Copy install command button
  const copyBtn = document.getElementById("copyHeroCmdBtn");
  const INSTALL_CMD = "git clone https://github.com/my-viggo-pod/spec2agent.git && cd spec2agent && npm ci && npm run build";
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
    fontSize: 13.5,
    statusId: "heroTermStatus"
  });

  const HERO_SCENES = {
    cli: {
      cmd: "spec2agent ingest " + (HERO_OUTPUTS.ingest?.args || "--source payments-openapi.yaml --domain api"),
      stages: ["parse", "chunk", "index(sqlite-fts5)"],
      lines: (HERO_OUTPUTS.ingest?.textLines || []).map((l) => ANSI.green + l + ANSI.reset),
      exitCode: HERO_OUTPUTS.ingest?.exitCode ?? 0
    },
    cicd: {
      cmd: "spec2agent gen-eval " + (HERO_OUTPUTS["gen-eval"]?.args || "--input payments-openapi.yaml --output ./out/eval"),
      stages: ["load_spec", "mock_gen", "generate(pytest)"],
      lines: (HERO_OUTPUTS["gen-eval"]?.textLines || []).map((l) => ANSI.cyan + l + ANSI.reset),
      exitCode: HERO_OUTPUTS["gen-eval"]?.exitCode ?? 0
    },
    harness: {
      cmd: "spec2agent mcp " + (HERO_OUTPUTS.mcp?.args || "--transport stdio --tool-mode individual --dry-run"),
      stages: ["mcp_v2", `register_${SITE_TRUTH.counts.mcpTools}_tools`],
      lines: (HERO_OUTPUTS.mcp?.textLines || []).map((l) => ANSI.purple + l + ANSI.reset),
      exitCode: HERO_OUTPUTS.mcp?.exitCode ?? 0
    },
    rag: {
      cmd: "spec2agent kb query " + (HERO_OUTPUTS["kb query"]?.args || '--q "refund idempotency" --domain api'),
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


  // Real captured IR outputs showcase (sourced directly from captured-cli-outputs.json)
  const irCodeEl = document.getElementById("irOutputCode");
  const irSourceEl = document.getElementById("irOutputSource");
  const irCopyBtn = document.getElementById("copyIrJsonBtn");
  const irTabs = document.querySelectorAll("[data-ir-tab]");
  if (irCodeEl && irSourceEl && irTabs.length > 0) {
    const parseData = JSON.parse(CAPTURED_OUTPUTS.parse.jsonText).data;
    const readCodeData = JSON.parse(CAPTURED_OUTPUTS["read-code"].jsonText).data;
    const ragData = JSON.parse(CAPTURED_OUTPUTS["export-rag"].jsonText).data;

    const IR_VIEWS = {
      apispec: {
        source: "captured-cli-outputs.json · parse.data.apiSpec",
        payload: {
          openapi: parseData.apiSpec.openapi,
          info: {
            title: parseData.apiSpec.info.title,
            version: parseData.apiSpec.info.version,
            "x-provenance": parseData.apiSpec.info["x-provenance"]
          },
          servers: parseData.apiSpec.servers,
          paths: {
            "/v2/payments": parseData.apiSpec.paths["/v2/payments"]
          }
        }
      },
      document: {
        source: "captured-cli-outputs.json · parse.data.document",
        payload: {
          docId: parseData.document.docId,
          sourceFormat: parseData.document.sourceFormat,
          classification: parseData.document.classification,
          sections: parseData.document.sections.slice(0, 1).map((s) => ({
            id: s.id,
            title: s.title,
            level: s.level,
            pageOrLineRef: s.pageOrLineRef
          })),
          extractedEndpoints: parseData.document.extractedEndpoints,
          provenance: parseData.document.provenance
        }
      },
      callgraph: {
        source: "captured-cli-outputs.json · read-code.data.callGraph",
        payload: {
          totalNodes: readCodeData.callGraph.nodes.length,
          totalEdges: readCodeData.callGraph.edges.length,
          nodes: readCodeData.callGraph.nodes.slice(0, 3),
          edges: readCodeData.callGraph.edges.slice(0, 3),
          provenance: readCodeData.callGraph.provenance
        }
      },
      metadata: {
        source: "captured-cli-outputs.json · parse.provenance + export-rag.diagnostics",
        payload: {
          provenance: parseData.document.provenance,
          exportRagDiagnostics: ragData.diagnostics,
          degraded: ragData.degraded
        }
      }
    };

    let currentJson = "";
    function selectIrTab(key) {
      const view = IR_VIEWS[key] || IR_VIEWS.apispec;
      currentJson = JSON.stringify(view.payload, null, 2);
      irCodeEl.textContent = currentJson;
      irSourceEl.textContent = view.source;
      irTabs.forEach((btn) => {
        const active = btn.getAttribute("data-ir-tab") === key;
        btn.setAttribute("aria-selected", String(active));
        btn.classList.toggle("border-[var(--accent-purple)]", active);
        btn.classList.toggle("bg-[var(--accent-purple)]/10", active);
        btn.classList.toggle("border-white/[0.08]", !active);
        btn.classList.toggle("bg-[var(--surface-1)]/60", !active);
      });
    }

    irTabs.forEach((btn) => {
      btn.addEventListener("click", () => selectIrTab(btn.getAttribute("data-ir-tab")));
    });

    if (irCopyBtn) {
      irCopyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(currentJson);
        } catch {}
        showToast(getLang() === "zh" ? "已复制真实 JSON 产物" : "Captured JSON copied");
      });
    }

    selectIrTab("apispec");
  }

});
