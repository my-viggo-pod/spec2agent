#!/usr/bin/env bash
set -euo pipefail

# 从本地归档 pdf-inspector Rust 源码编译 detect-pdf 与 pdf2md 二进制到 .tools/bin
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PDF_INSPECTOR_DIR="${PDF_INSPECTOR_DIR:-/root/codespace/source-code/document-parsing/pdf-inspector}"
TARGET_DIR="${REPO_ROOT}/.tools/pdf-inspector-target"
OUT_BIN_DIR="${REPO_ROOT}/.tools/bin"

if [[ ! -f "${PDF_INSPECTOR_DIR}/Cargo.toml" ]]; then
  echo "error: pdf-inspector source not found at ${PDF_INSPECTOR_DIR}" >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}" "${OUT_BIN_DIR}"

cargo build \
  --manifest-path "${PDF_INSPECTOR_DIR}/Cargo.toml" \
  --release \
  --bin detect-pdf \
  --bin pdf2md \
  --target-dir "${TARGET_DIR}"

cp "${TARGET_DIR}/release/detect-pdf" "${OUT_BIN_DIR}/detect-pdf"
cp "${TARGET_DIR}/release/pdf2md" "${OUT_BIN_DIR}/pdf2md"
chmod +x "${OUT_BIN_DIR}/detect-pdf" "${OUT_BIN_DIR}/pdf2md"

echo "Built detect-pdf and pdf2md in ${OUT_BIN_DIR}"
