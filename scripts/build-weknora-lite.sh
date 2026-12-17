#!/usr/bin/env bash
set -euo pipefail

# 从本地归档 WeKnora 源码编译官方 WeKnora-lite (EDITION=lite, SQLite + sqlite-vec + FTS5)
# 要求 Go >= 1.26.0（通过 GOTOOLCHAIN=auto 自动适配）及 CGO + gcc/g++ 工具链
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
WEKNORA_DIR="${WEKNORA_DIR:-/root/codespace/source-code/agent-platforms/WeKnora}"
OUT_BIN="${REPO_ROOT}/.tools/bin/WeKnora-lite"

if [[ ! -f "${WEKNORA_DIR}/go.mod" ]]; then
  echo "error: WeKnora source not found at ${WEKNORA_DIR}" >&2
  exit 1
fi

mkdir -p "$(dirname "${OUT_BIN}")"

export GOTOOLCHAIN="${GOTOOLCHAIN:-auto}"
export CGO_ENABLED=1
export CGO_CFLAGS="-Wno-deprecated-declarations"
export EDITION=lite

LDFLAGS="-w -s -X github.com/Tencent/WeKnora/internal/handler.Edition=lite -X google.golang.org/protobuf/reflect/protoregistry.conflictPolicy=warn"

(
  cd "${WEKNORA_DIR}"
  go build -tags "sqlite_fts5" -ldflags "${LDFLAGS}" -o "${OUT_BIN}" ./cmd/server
)

chmod +x "${OUT_BIN}"
echo "Built WeKnora-lite at ${OUT_BIN}"
