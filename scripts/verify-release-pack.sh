#!/usr/bin/env bash
# 离线验证 npm pack 产物完整性与解包后 bin/spec2agent 端到端核心链路冒烟
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/spec2agent-release-smoke.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[1/4] Packing tarball into temporary directory..."
TGZ_NAME="$(cd "$REPO_ROOT" && npm pack --silent --pack-destination "$TMP_DIR" | tail -n 1)"
TGZ_PATH="$TMP_DIR/$TGZ_NAME"
test -f "$TGZ_PATH"

echo "[2/4] Verifying tarball contents..."
TAR_LIST="$TMP_DIR/tar-list.txt"
tar -tzf "$TGZ_PATH" > "$TAR_LIST"
grep -q '^package/bin/spec2agent$' "$TAR_LIST"
grep -q '^package/dist/cli/main.js$' "$TAR_LIST"
grep -q '^package/dist/index.js$' "$TAR_LIST"
grep -q '^package/src/ingestion/code-intel/workers/python_ast_worker.py$' "$TAR_LIST"
grep -q '^package/src/ingestion/doc-parser/workers/zip_worker.py$' "$TAR_LIST"
grep -q '^package/README.md$' "$TAR_LIST"
if grep -q '^package/tests/' "$TAR_LIST"; then
  echo "ERROR: tests/ must not be included in release tarball" >&2
  exit 1
fi

echo "[3/4] Unpacking tarball and verifying bin/spec2agent executable..."
UNPACK_DIR="$TMP_DIR/unpacked"
mkdir -p "$UNPACK_DIR"
tar -xzf "$TGZ_PATH" -C "$UNPACK_DIR"
PKG_DIR="$UNPACK_DIR/package"
ln -s "$REPO_ROOT/node_modules" "$PKG_DIR/node_modules"
BIN="$PKG_DIR/bin/spec2agent"
test -x "$BIN"

echo "[4/4] Running offline CLI binary smoke suite..."
WORK="$TMP_DIR/work"
mkdir -p "$WORK"

cat > "$WORK/api.md" <<'EOF'
# Billing API

## Create Invoice
POST /v1/invoices creates a billing invoice.
EOF

cat > "$WORK/petstore.json" <<'EOF'
{
  "openapi": "3.0.3",
  "info": { "title": "Smoke Petstore", "version": "1.0.0" },
  "paths": {
    "/v1/pets": {
      "get": {
        "operationId": "listPets",
        "summary": "List pets",
        "responses": {
          "200": {
            "description": "ok",
            "content": {
              "application/json": {
                "schema": {
                  "type": "object",
                  "properties": {
                    "customerEmail": { "type": "string" },
                    "status": { "type": "string" }
                  }
                }
              }
            }
          }
        }
      }
    }
  },
  "provenance": {
    "artifactId": "smoke-petstore",
    "sourcePath": "petstore.json",
    "contentHash": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "producer": "release-smoke",
    "producedAt": "2026-12-18T00:00:00Z",
    "pageOrLineRef": "L1"
  }
}
EOF

cat > "$WORK/sample.ts" <<'EOF'
export interface Pet { id: string; name: string; }
export function getPet(id: string): Pet { return { id, name: "Rex" }; }
EOF

cat > "$WORK/sample.py" <<'EOF'
def list_orders(limit: int = 10) -> list[dict]:
    return []
EOF

# 1. exit-codes
"$BIN" exit-codes --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok || !Array.isArray(d.data) || d.data.length < 10) process.exit(1);'
# 2. parse
"$BIN" --workdir "$WORK" parse --input "$WORK/api.md" --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok || d.data.format !== "markdown") process.exit(1);'
# 3. read-code (TS + Python worker packaged check)
"$BIN" --workdir "$WORK" read-code --entry "$WORK/sample.ts" --lang ts --no-call-graph --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
"$BIN" --workdir "$WORK" read-code --entry "$WORK/sample.py" --lang python --no-call-graph --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
# 4. export-rag (O3 module + local-onnx)
"$BIN" --workdir "$WORK" export-rag --input "$WORK/api.md" --output "$WORK/rag" --chunker module --embedding-engine local-onnx --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok || d.data.degraded !== null) process.exit(1);'
# 5. ingest + kb query (O3 bm25-memory)
"$BIN" --workdir "$WORK" ingest --source "$WORK/api.md" --domain api --db "$WORK/kb.sqlite" --embedding-engine local-onnx --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
"$BIN" --workdir "$WORK" kb query --q "billing invoice" --domain api --db "$WORK/kb.sqlite" --retrieval bm25-memory --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok || d.data.hits.length < 1) process.exit(1);'
# 6. package --clients all + parity
"$BIN" --workdir "$WORK" package --input "$WORK/petstore.json" --clients all --output "$WORK/pkg" --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok || !d.data.parity?.ok) process.exit(1);'
# 7. preview + gen-mock (semantic) + gen-eval
"$BIN" --workdir "$WORK" preview --input "$WORK/petstore.json" --output "$WORK/preview" --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
"$BIN" --workdir "$WORK" gen-mock --input "$WORK/petstore.json" --strategy semantic --output "$WORK/mocks" --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
"$BIN" --workdir "$WORK" gen-eval --input "$WORK/petstore.json" --output "$WORK/eval" --target mock --json | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); if (!d.ok) process.exit(1);'
# 8. mcp HTTP auth guard (must reject missing token with exit code 8)
set +e
"$BIN" --workdir "$WORK" mcp --transport http --json >/dev/null 2>&1
MCP_EXIT=$?
set -e
if [ "$MCP_EXIT" -ne 8 ]; then
  echo "ERROR: Expected exit code 8 for mcp --transport http without auth token, got $MCP_EXIT" >&2
  exit 1
fi

echo "PASS: Release tarball ($TGZ_NAME) and unpacked CLI binary smoke verified cleanly."
