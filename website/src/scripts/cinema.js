import { getLang, onLangChange } from "./i18n.js";

const SCENES = [
  {
    en: "01 Parse & Index",
    zh: "01 解析与入库",
    cards: [
      { title: "01 · Multi-Format Parse", status: "PARSE", accent: "#bc9bff", lines: ["OpenAPI / PDF / Office / URLs", "Canonical DocumentIR + Markdown", "Zero cloud OCR required"] },
      { title: "02 · Codebase AST Fusion", status: "READ-CODE", accent: "#e4d8ff", lines: ["TS / JS / Python / Go routes", "CallGraphIR + mindmap.json", "Doc vs. code drift detection"] },
      { title: "03 · SQLite FTS5 Index", status: "INGEST", accent: "#6ee7b7", lines: ["Domain-isolated local KB", "Weighted RRF + BM25 fallback", "Mandatory source citations"] }
    ]
  },
  {
    en: "02 Lint & Mock",
    zh: "02 校验与 Mock",
    cards: [
      { title: "01 · Offline OpenAPI Lint", status: "LINT", accent: "#bc9bff", lines: ["@redocly/cli or offline builtin", "Schema & operationId checks", "Zero external network calls"] },
      { title: "02 · Semantic Mock Server", status: "GEN-MOCK", accent: "#e4d8ff", lines: ["Deterministic 200 / 4xx / 5xx", "Schema-driven realistic payloads", "Local Prism or builtin server"] },
      { title: "03 · Contract Pytest Suite", status: "GEN-EVAL", accent: "#6ee7b7", lines: ["Auto-generated pytest cases", "Mock or live target execution", "Offline Scalar preview.html"] }
    ]
  },
  {
    en: "03 Agent MCP Tools",
    zh: "03 Agent MCP 工具",
    cards: [
      { title: "01 · SKILL.md Packaging", status: "PACKAGE", accent: "#bc9bff", lines: ["Anthropic SKILL.md manifest", "Executable mcp-server.json", "Claude · Cursor · Codex · Dify"] },
      { title: "02 · Native 11-Tool MCP", status: "MCP v2", accent: "#e4d8ff", lines: ["stdio default · HTTP/SSE optional", "Individual or dynamic tool mode", "Loopback 127.0.0.1 + Bearer"] },
      { title: "03 · Ready for AI Editors", status: "CONNECTED", accent: "#6ee7b7", lines: ["Drop-in MCP server config", "Grounded tool schemas", "Zero manual prompt glue"] }
    ]
  },
  {
    en: "04 Dify RAG API",
    zh: "04 Dify RAG 接口",
    cards: [
      { title: "01 · Adaptive Chunking", status: "EXPORT-RAG", accent: "#bc9bff", lines: ["Endpoint & model-aware splits", "ChromaDB + JSONL bundles", "Parent-child retrieval hints"] },
      { title: "02 · Loopback Retrieval", status: "SERVE-DIFY", accent: "#e4d8ff", lines: ["POST /retrieval on 127.0.0.1", "Bearer auth enforced locally", "Drop-in Dify External KB"] },
      { title: "03 · Recall Benchmarking", status: "RECALL-TEST", accent: "#6ee7b7", lines: ["HitRate · MRR · NDCG@10", "OHR-Bench cascade attribution", "100% reproducible locally"] }
    ]
  }
];

function drawCardCanvas(card) {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 380;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#0a0a0e";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = "rgba(255,255,255,0.14)";
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, c.width - 20, c.height - 20);
  ctx.fillStyle = card.accent;
  ctx.fillRect(10, 10, c.width - 20, 6);
  ctx.font = "600 18px ui-monospace, Menlo, Consolas, monospace";
  ctx.fillStyle = card.accent;
  ctx.fillText(card.status, 36, 62);
  ctx.font = "600 30px -apple-system, BlinkMacSystemFont, Inter, sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.fillText(card.title, 36, 114);
  ctx.strokeStyle = "rgba(255,255,255,0.08)";
  ctx.beginPath();
  ctx.moveTo(36, 144);
  ctx.lineTo(c.width - 36, 144);
  ctx.stroke();
  ctx.font = "400 22px ui-monospace, Menlo, Consolas, monospace";
  ctx.fillStyle = "#d6d7dc";
  card.lines.forEach((line, i) => {
    ctx.fillText("› " + line, 36, 198 + i * 52);
  });
  return c;
}

export function initLazyCinema() {
  const section = document.getElementById("cinema-section");
  const canvas = document.getElementById("threeCinemaCanvas");
  const playBtn = document.getElementById("cinemaPlayBtn");
  const overlay = document.getElementById("cinemaPlayOverlay");
  const overlayLabel = document.getElementById("cinemaOverlayLabel");
  const progressBar = document.getElementById("cinemaProgressBar");
  const sceneBtns = [...document.querySelectorAll("[data-cinema-scene]")];
  if (!section || !canvas) return;

  let activeIdx = 0;
  let threeReady = false;
  let loadingPromise = null;
  let engine = null;

  function syncLabels() {
    const lang = getLang();
    if (overlayLabel) {
      overlayLabel.textContent = lang === "zh" ? SCENES[activeIdx].zh : SCENES[activeIdx].en;
    }
  }
  onLangChange(syncLabels);
  syncLabels();

  async function ensureThree() {
    if (threeReady) return engine;
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      try {
        const THREE = await import("three");
        const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setClearColor(0x040406, 1);

        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x040406, 0.045);

        const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 100);
        camera.position.set(-7.2, 2.2, 11.5);

        const grid = new THREE.GridHelper(48, 36, 0x262632, 0x121218);
        grid.position.y = -2.4;
        scene.add(grid);

        const group = new THREE.Group();
        scene.add(group);

        let playing = false;
        let progress = 0;
        let rafId = 0;

        function resize() {
          const rect = canvas.parentElement.getBoundingClientRect();
          const w = Math.max(300, rect.width);
          const h = Math.max(180, rect.height);
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
        }

        function buildSceneCards(idx) {
          while (group.children.length) {
            const obj = group.children.pop();
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) {
              if (obj.material.map) obj.material.map.dispose();
              obj.material.dispose();
            }
          }
          const cards = SCENES[idx].cards;
          cards.forEach((card, i) => {
            const tex = new THREE.CanvasTexture(drawCardCanvas(card));
            tex.anisotropy = 4;
            const geo = new THREE.PlaneGeometry(5.2, 3.1);
            const mat = new THREE.MeshBasicMaterial({ map: tex });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.position.set((i - 1) * 6.0, 0.2, -i * 1.4);
            mesh.rotation.y = (1 - i) * 0.14;
            group.add(mesh);
          });
          progress = 0;
          if (progressBar) progressBar.style.width = "0%";
          camera.position.set(-6.4, 1.4, 10.6);
          camera.lookAt(-3.2, 0.1, 0);
          renderer.render(scene, camera);
        }

        function step() {
          if (!playing) return;
          progress = Math.min(1, progress + 0.0055);
          if (progressBar) progressBar.style.width = (progress * 100).toFixed(1) + "%";
          const ease = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
          camera.position.x = -6.4 + ease * 12.8;
          camera.position.y = 1.4 - Math.sin(ease * Math.PI) * 0.45;
          camera.position.z = 10.6 - Math.sin(ease * Math.PI) * 1.8;
          camera.lookAt(-3.2 + ease * 6.4, 0.1, -ease * 2.2);
          renderer.render(scene, camera);
          if (progress < 1) {
            rafId = requestAnimationFrame(step);
          } else {
            playing = false;
            if (overlay) overlay.classList.remove("is-hidden");
          }
        }

        resize();
        window.addEventListener("resize", resize);
        buildSceneCards(activeIdx);

        engine = {
          select(idx) {
            playing = false;
            cancelAnimationFrame(rafId);
            activeIdx = idx;
            syncLabels();
            buildSceneCards(idx);
            if (overlay) overlay.classList.remove("is-hidden");
          },
          play() {
            playing = true;
            progress = 0;
            if (overlay) overlay.classList.add("is-hidden");
            cancelAnimationFrame(rafId);
            rafId = requestAnimationFrame(step);
          }
        };
        threeReady = true;
        return engine;
      } catch {
        // Headless/No-WebGL graceful fallback: leave static overlay cleanly usable
        return null;
      }
    })();
    return loadingPromise;
  }

  // Lazy-load Three.js only when user scrolls within 300px of #cinema-section
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          ensureThree();
        }
      },
      { rootMargin: "300px 0px" }
    );
    io.observe(section);
  }

  sceneBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = parseInt(btn.getAttribute("data-cinema-scene") || "0", 10);
      activeIdx = idx;
      sceneBtns.forEach((b) => b.classList.toggle("active", b === btn));
      syncLabels();
      const eng = await ensureThree();
      if (eng) eng.select(idx);
    });
  });

  if (playBtn) {
    playBtn.addEventListener("click", async () => {
      const eng = await ensureThree();
      if (eng) eng.play();
    });
  }
}
