#!/usr/bin/env bash
set -euo pipefail

# 按需创建隔离 MarkItDown 虚拟环境（.tools/venv-markitdown），仅安装 outlook 可选依赖，不含云端 OCR / 音频转录
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VENV_DIR="${REPO_ROOT}/.tools/venv-markitdown"
SRC="${MARKITDOWN_SRC:-/root/codespace/source-code/document-parsing/markitdown/packages/markitdown}"
SPEC="markitdown[outlook]"
[ -d "${SRC}" ] && SPEC="${SRC}[outlook]"
INDEX_ARGS=()
[ -n "${PIP_INDEX_URL:-}" ] && INDEX_ARGS=(--index-url "${PIP_INDEX_URL}")

if command -v uv >/dev/null 2>&1; then
  uv venv "${VENV_DIR}" --python 3.12
  uv pip install --python "${VENV_DIR}/bin/python" "${INDEX_ARGS[@]}" "${SPEC}"
else
  python3 -m venv "${VENV_DIR}"
  "${VENV_DIR}/bin/pip" install "${INDEX_ARGS[@]}" "${SPEC}"
fi
echo "MarkItDown venv ready at ${VENV_DIR}"
