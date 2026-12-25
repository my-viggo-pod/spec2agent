#!/usr/bin/env python3
"""本地隔离 PaddleOCR Worker：从 stdin 读取 {pdfPath, pages}，逐页识别并返回 JSON。"""
import json
import sys


def main() -> int:
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except Exception as exc:
        sys.stderr.write(f"Invalid stdin JSON: {exc}\n")
        return 2

    pdf_path = payload.get("pdfPath")
    pages = payload.get("pages") or []
    if not pdf_path or not isinstance(pages, list):
        sys.stderr.write("Expected { pdfPath: string, pages: number[] }\n")
        return 2

    try:
        import pypdfium2 as pdfium  # type: ignore
        from paddleocr import PaddleOCR  # type: ignore
        import numpy as np  # type: ignore
    except ImportError as exc:
        sys.stderr.write(
            f"Missing local PaddleOCR runtime ({exc}). Run scripts/setup-paddleocr-venv.sh first.\n"
        )
        return 3

    ocr = PaddleOCR(use_angle_cls=True, lang="ch", show_log=False)
    doc = pdfium.PdfDocument(pdf_path)
    results = []
    try:
        for p in pages:
            page_num = int(p)
            if page_num < 1 or page_num > len(doc):
                continue
            page = doc[page_num - 1]
            bitmap = None
            try:
                bitmap = page.render(scale=2.0)
                pil_image = bitmap.to_pil()
                arr = np.array(pil_image)
                raw = ocr.ocr(arr, cls=True)
                lines = []
                confs = []
                if raw and raw[0]:
                    for item in raw[0]:
                        text, conf = item[1][0], float(item[1][1])
                        lines.append(text)
                        confs.append(conf)
                avg_conf = sum(confs) / len(confs) if confs else 0.0
                results.append(
                    {
                        "pageNumber": page_num,
                        "text": "\n".join(lines),
                        "confidence": max(0.0, min(1.0, avg_conf)),
                    }
                )
            finally:
                if bitmap is not None and hasattr(bitmap, "close"):
                    bitmap.close()
                if hasattr(page, "close"):
                    page.close()
    finally:
        if hasattr(doc, "close"):
            doc.close()

    sys.stdout.write(json.dumps({"engine": "paddleocr-pp-ocrv6", "pages": results}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
