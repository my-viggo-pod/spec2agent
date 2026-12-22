#!/usr/bin/env bash
set -euo pipefail

# 编译本地 Go AST 提取器二进制至 .tools/bin/go-ast-extractor（纯标准库，零外部依赖）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUT_BIN="${REPO_ROOT}/.tools/bin/go-ast-extractor"
SRC_GO="${REPO_ROOT}/src/ingestion/code-intel/workers/go_ast_extractor.go"

mkdir -p "$(dirname "${OUT_BIN}")"
go build -o "${OUT_BIN}" "${SRC_GO}"
echo "Built Go AST extractor at ${OUT_BIN}"
