#!/usr/bin/env python3
"""MarkItDown 隔离 Worker：stdin JSON {input} -> stdout JSON {engine, markdown, title}。
安全约束：不启用插件、不传 llm_client / docintel_endpoint（禁止云 OCR 与 LLM 外呼）。"""
import json
import sys


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
        target = req["input"]
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(f"invalid request: {exc}\n")
        return 2
    try:
        from markitdown import MarkItDown
    except ImportError as exc:
        sys.stderr.write(f"markitdown runtime missing: {exc}\n")
        return 3
    try:
        md = MarkItDown(enable_plugins=False)
        result = md.convert(target)
    except Exception as exc:  # noqa: BLE001
        sys.stderr.write(f"markitdown conversion failed: {exc}\n")
        return 4
    sys.stdout.write(
        json.dumps(
            {
                "engine": "markitdown",
                "markdown": result.markdown,
                "title": getattr(result, "title", None),
            },
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
