#!/usr/bin/env python3
"""ZIP 安全解压 Worker：stdin JSON {zipPath, destDir} -> stdout JSON {entries:[relPath]}。
限制：<=200 条目、总解压 <=64MiB；拒绝 zip-slip / 绝对路径 / 符号链接（退出码 5）。"""
import json
import os
import sys
import zipfile

MAX_ENTRIES = 200
MAX_TOTAL = 64 * 1024 * 1024


def main() -> int:
    req = json.loads(sys.stdin.read() or "{}")
    zip_path, dest = req["zipPath"], os.path.realpath(req["destDir"])
    os.makedirs(dest, exist_ok=True)
    out = []
    total = 0
    with zipfile.ZipFile(zip_path) as zf:
        infos = zf.infolist()
        if len(infos) > MAX_ENTRIES:
            sys.stderr.write(f"too many entries: {len(infos)}\n")
            return 6
        for info in infos:
            name = info.filename
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                sys.stderr.write(f"symlink entry rejected: {name}\n")
                return 5
            target = os.path.realpath(os.path.join(dest, name))
            if name.startswith("/") or ".." in name.replace("\\", "/").split("/") or not (
                target == dest or target.startswith(dest + os.sep)
            ):
                sys.stderr.write(f"path traversal entry rejected: {name}\n")
                return 5
            if info.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            total += info.file_size
            if total > MAX_TOTAL:
                sys.stderr.write("archive exceeds size limit\n")
                return 6
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as dst:
                dst.write(src.read())
            out.append(os.path.relpath(target, dest))
    sys.stdout.write(json.dumps({"entries": sorted(out)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
