#!/usr/bin/env bash
set -euo pipefail

# 按需创建本地隔离 PaddleOCR Python 虚拟环境（默认位于 .tools/paddleocr-venv）
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENV_DIR="${REPO_ROOT}/.tools/paddleocr-venv"

if command -v uv >/dev/null 2>&1; then
  uv venv "${VENV_DIR}" --python 3.12
  uv pip install --python "${VENV_DIR}/bin/python" paddleocr pypdfium2 pillow
else
  python3 -m venv "${VENV_DIR}"
  "${VENV_DIR}/bin/pip" install --upgrade pip
  "${VENV_DIR}/bin/pip" install paddleocr pypdfium2 pillow
fi

echo "PaddleOCR venv ready at ${VENV_DIR}"
