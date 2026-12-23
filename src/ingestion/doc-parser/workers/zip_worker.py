#!/usr/bin/env python3
"""ZIP 安全解压 Worker：stdin JSON {zipPath, destDir} -> stdout JSON {entries:[relPath]}。
限制：<=200 条目、总解压 <=64MiB；拒绝 zip-slip / 绝对路径 / 符号链接（退出码 5）。"""
import json
import os
import sys
import zipfile

MAX_ENTRIES = 200
MAX_TOTAL = 64 * 1024 * 1024
CHUNK_SIZE = 65536


def main() -> int:
    req = json.loads(sys.stdin.read() or "{}")
    zip_path, dest = req["zipPath"], os.path.realpath(req["destDir"])
    max_entries = int(req.get("maxEntries", MAX_ENTRIES))
    max_total = int(req.get("maxTotalBytes", MAX_TOTAL))
    os.makedirs(dest, exist_ok=True)
    out = []
    total = 0
    try:
        zf = zipfile.ZipFile(zip_path)
    except zipfile.BadZipFile as exc:
        sys.stderr.write(f"invalid zip archive: {exc}\n")
        return 6
    with zf:
        infos = zf.infolist()
        if len(infos) > max_entries:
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
            if total + max(0, info.file_size) > max_total:
                sys.stderr.write("archive exceeds size limit\n")
                return 6
            os.makedirs(os.path.dirname(target), exist_ok=True)
            # 流式解压并按实际解压字节计数，防御伪造 file_size 头的 Zip Bomb
            with zf.open(info) as src, open(target, "wb") as dst:
                while True:
                    chunk = src.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_total:
                        dst.close()
                        try:
                            os.remove(target)
                        except OSError:
                            pass
                        sys.stderr.write("archive exceeds size limit\n")
                        return 6
                    dst.write(chunk)
            out.append(os.path.relpath(target, dest))
    sys.stdout.write(json.dumps({"entries": sorted(out), "totalBytes": total}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
