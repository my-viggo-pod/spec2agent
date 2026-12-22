#!/usr/bin/env python3
"""Python AST 隔离提取 Worker（仅使用标准库 ast / pathlib / json）。
stdin:  {"entryPath": "<abs_path>"}
stdout: AstExtractionResult 兼容 JSON（含 .pyi 覆盖优先、类型注解 Schema、FastAPI/Flask 路由线索）
"""
import ast
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

IGNORED_DIRS = {
    "node_modules", ".git", "dist", "build", "__pycache__",
    ".venv", "venv", ".mypy_cache", ".pytest_cache", ".tox",
}
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "trace"}


def _is_safe_regular_file(candidate: Path, real_root: str) -> bool:
    # 拒绝符号链接与越出根目录的真实路径，阻断 --workdir 越界读取
    if candidate.is_symlink() or not candidate.is_file():
        return False
    real_candidate = os.path.realpath(str(candidate))
    return real_candidate == real_root or real_candidate.startswith(real_root + os.sep)


def collect_python_files(entry_path: Path) -> Tuple[Path, List[Path]]:
    if entry_path.is_file():
        real_parent = os.path.realpath(str(entry_path.parent))
        files = [entry_path] if entry_path.suffix in {".py", ".pyi"} else []
        # 检查是否存在同名伴生 .pyi 或 .py（跳过符号链接）
        if entry_path.suffix == ".py":
            stub = entry_path.with_suffix(".pyi")
            if _is_safe_regular_file(stub, real_parent):
                files.append(stub)
        elif entry_path.suffix == ".pyi":
            impl = entry_path.with_suffix(".py")
            if _is_safe_regular_file(impl, real_parent):
                files.append(impl)
        return entry_path.parent, sorted(set(files))

    real_root = os.path.realpath(str(entry_path))
    found: List[Path] = []
    for root, dirs, filenames in os.walk(entry_path, followlinks=False):
        dirs[:] = [
            d
            for d in dirs
            if d not in IGNORED_DIRS
            and not d.startswith(".")
            and not os.path.islink(os.path.join(root, d))
        ]
        for fname in filenames:
            if fname.endswith((".py", ".pyi")):
                fpath = Path(root) / fname
                if _is_safe_regular_file(fpath, real_root):
                    found.append(fpath)
    return entry_path, sorted(found)


def unparse_annotation(node: Optional[ast.AST]) -> str:
    if node is None:
        return "Any"
    try:
        return ast.unparse(node)
    except Exception:
        return "Any"


def annotation_to_schema(node: Optional[ast.AST]) -> Dict[str, Any]:
    if node is None:
        return {"type": "object"}
    if isinstance(node, ast.Name):
        mapping = {
            "str": {"type": "string"},
            "int": {"type": "integer"},
            "float": {"type": "number"},
            "bool": {"type": "boolean"},
            "bytes": {"type": "string", "format": "byte"},
            "None": {"type": "null"},
            "dict": {"type": "object"},
            "list": {"type": "array", "items": {}},
            "Any": {"type": "object"},
        }
        return mapping.get(node.id, {"$ref": f"#/components/schemas/{node.id}"})
    if isinstance(node, ast.Constant) and node.value is None:
        return {"type": "null"}
    if isinstance(node, ast.Subscript):
        base = unparse_annotation(node.value)
        base_short = base.split(".")[-1]
        if base_short in {"list", "List", "Sequence", "Iterable", "set", "Set"}:
            return {"type": "array", "items": annotation_to_schema(node.slice)}
        if base_short in {"dict", "Dict", "Mapping"}:
            return {"type": "object"}
        if base_short == "Optional":
            inner = annotation_to_schema(node.slice)
            return {**inner, "nullable": True}
        if base_short == "Union":
            elts = node.slice.elts if isinstance(node.slice, ast.Tuple) else [node.slice]
            non_null = [e for e in elts if not (isinstance(e, ast.Constant) and e.value is None) and unparse_annotation(e) != "None"]
            if len(non_null) == 1:
                inner = annotation_to_schema(non_null[0])
                if len(elts) > 1:
                    inner["nullable"] = True
                return inner
            return {"oneOf": [annotation_to_schema(e) for e in non_null]}
        if base_short == "Literal":
            elts = node.slice.elts if isinstance(node.slice, ast.Tuple) else [node.slice]
            vals = [e.value for e in elts if isinstance(e, ast.Constant)]
            if vals:
                return {"enum": vals}
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        left_s = unparse_annotation(node.left)
        right_s = unparse_annotation(node.right)
        if right_s == "None":
            return {**annotation_to_schema(node.left), "nullable": True}
        if left_s == "None":
            return {**annotation_to_schema(node.right), "nullable": True}
        return {"oneOf": [annotation_to_schema(node.left), annotation_to_schema(node.right)]}
    if isinstance(node, ast.Attribute):
        return {"$ref": f"#/components/schemas/{node.attr}"}
    return {"type": "object"}


def parse_docstring(doc: Optional[str]) -> Dict[str, Any]:
    if not doc:
        return {}
    lines = [ln.strip() for ln in doc.strip().splitlines()]
    summary = lines[0] if lines else ""
    info: Dict[str, Any] = {"description": doc.strip()}
    if summary:
        info["summary"] = summary
    return info


def extract_routes_from_decorators(
    decorators: List[ast.expr],
    handler_name: str,
    qualified_name: str,
    file_path: str,
    line: int,
) -> List[Dict[str, Any]]:
    routes: List[Dict[str, Any]] = []
    for dec in decorators:
        if not isinstance(dec, ast.Call):
            continue
        func = dec.func
        attr = func.attr if isinstance(func, ast.Attribute) else (func.id if isinstance(func, ast.Name) else "")
        attr_lower = attr.lower()

        path_str: Optional[str] = None
        if dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
            path_str = dec.args[0].value
        else:
            for kw in dec.keywords:
                if kw.arg in {"path", "rule"} and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                    path_str = kw.value.value
                    break
        if not path_str:
            continue
        if not path_str.startswith("/"):
            path_str = "/" + path_str

        if attr_lower in HTTP_METHODS:
            routes.append({
                "method": attr_lower.upper(),
                "path": path_str,
                "handlerName": handler_name,
                "handlerQualifiedName": qualified_name,
                "filePath": file_path,
                "line": line,
            })
        elif attr_lower in {"route", "api_route"}:
            methods: List[str] = ["GET"]
            for kw in dec.keywords:
                if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple, ast.Set)):
                    extracted = [
                        e.value.upper()
                        for e in kw.value.elts
                        if isinstance(e, ast.Constant) and isinstance(e.value, str) and e.value.lower() in HTTP_METHODS
                    ]
                    if extracted:
                        methods = extracted
            for m in methods:
                routes.append({
                    "method": m,
                    "path": path_str,
                    "handlerName": handler_name,
                    "handlerQualifiedName": qualified_name,
                    "filePath": file_path,
                    "line": line,
                })
    return routes


def extract_func_symbol(
    node: ast.AST,
    module_name: str,
    file_path: str,
    rel_file: str,
    is_pyi: bool,
    class_name: Optional[str] = None,
) -> Dict[str, Any]:
    assert isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    args = node.args
    all_args = list(args.posonlyargs) + list(args.args)
    defaults = args.defaults or []
    num_required = len(all_args) - len(defaults)
    params: List[Dict[str, Any]] = []

    for idx, arg in enumerate(all_args):
        if class_name and idx == 0 and arg.arg in {"self", "cls"}:
            continue
        optional = idx >= num_required
        type_text = unparse_annotation(arg.annotation)
        params.append({
            "name": arg.arg,
            "optional": optional,
            "typeText": type_text,
            "schema": annotation_to_schema(arg.annotation),
        })

    for idx, arg in enumerate(args.kwonlyargs):
        optional = idx < len(args.kw_defaults) and args.kw_defaults[idx] is not None
        params.append({
            "name": arg.arg,
            "optional": optional,
            "typeText": unparse_annotation(arg.annotation),
            "schema": annotation_to_schema(arg.annotation),
        })

    ret_text = unparse_annotation(node.returns)
    ret_schema = annotation_to_schema(node.returns)
    param_sig = ", ".join(f"{p['name']}: {p['typeText']}" for p in params)
    prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
    sig = f"{prefix} {node.name}({param_sig}) -> {ret_text}"
    qn = f"{module_name}.{class_name}.{node.name}" if class_name else f"{module_name}.{node.name}"

    return {
        "id": qn,
        "name": node.name,
        "qualifiedName": qn,
        "kind": "method" if class_name else "function",
        "filePath": file_path,
        "relativeFile": rel_file,
        "line": int(node.lineno),
        "fromDts": is_pyi,
        "signature": sig,
        "parameters": params,
        "returnTypeText": ret_text,
        "returnSchema": ret_schema,
        "tsdoc": parse_docstring(ast.get_docstring(node)),
    }


def extract_class_schema(
    node: ast.ClassDef,
    module_name: str,
    file_path: str,
    rel_file: str,
    is_pyi: bool,
) -> Optional[Dict[str, Any]]:
    props: Dict[str, Any] = {}
    required: List[str] = []
    for stmt in node.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            fname = stmt.target.id
            if fname.startswith("_"):
                continue
            props[fname] = annotation_to_schema(stmt.annotation)
            if stmt.value is None:
                required.append(fname)
    if not props:
        return None
    qn = f"{module_name}.{node.name}"
    schema: Dict[str, Any] = {"type": "object", "properties": props}
    if required:
        schema["required"] = required
    return {
        "id": qn,
        "name": node.name,
        "qualifiedName": qn,
        "kind": "interface",
        "filePath": file_path,
        "relativeFile": rel_file,
        "line": int(node.lineno),
        "fromDts": is_pyi,
        "signature": f"class {node.name}",
        "parameters": [],
        "returnTypeText": node.name,
        "returnSchema": schema,
        "tsdoc": parse_docstring(ast.get_docstring(node)),
        "properties": props,
        "requiredProperties": required,
    }


def main() -> int:
    try:
        req = json.loads(sys.stdin.read() or "{}")
        entry = Path(req["entryPath"]).resolve()
    except Exception as exc:
        sys.stderr.write(f"invalid request: {exc}\n")
        return 2

    if not entry.exists():
        sys.stderr.write(f"entry does not exist: {entry}\n")
        return 2

    root_dir, files = collect_python_files(entry)
    # .pyi 排在前面，实现 .pyi 签名优先覆盖同名 .py 符号
    files.sort(key=lambda p: (0 if p.suffix == ".pyi" else 1, str(p)))

    symbols_by_key: Dict[str, Dict[str, Any]] = {}
    static_routes: List[Dict[str, Any]] = []

    for fpath in files:
        is_pyi = fpath.suffix == ".pyi"
        rel = str(fpath.relative_to(root_dir)) if fpath != root_dir else fpath.name
        stem_rel = str(Path(rel).with_suffix("")).replace(os.sep, ".")
        try:
            source = fpath.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=str(fpath))
        except SyntaxError as exc:
            sys.stderr.write(f"syntax error in {fpath}: {exc}\n")
            return 3

        for stmt in tree.body:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if stmt.name.startswith("_"):
                    continue
                sym = extract_func_symbol(stmt, stem_rel, str(fpath), rel, is_pyi)
                key = f"{stem_rel}::{stmt.name}"
                existing = symbols_by_key.get(key)
                if not (existing and existing.get("fromDts") and not is_pyi):
                    symbols_by_key[key] = sym
                if not is_pyi:
                    static_routes.extend(
                        extract_routes_from_decorators(
                            stmt.decorator_list, stmt.name, sym["qualifiedName"], str(fpath), int(stmt.lineno)
                        )
                    )
            elif isinstance(stmt, ast.ClassDef):
                if stmt.name.startswith("_"):
                    continue
                cls_sym = extract_class_schema(stmt, stem_rel, str(fpath), rel, is_pyi)
                if cls_sym:
                    key = f"{stem_rel}::class::{stmt.name}"
                    existing = symbols_by_key.get(key)
                    if not (existing and existing.get("fromDts") and not is_pyi):
                        symbols_by_key[key] = cls_sym
                for m in stmt.body:
                    if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and not m.name.startswith("_"):
                        msym = extract_func_symbol(m, stem_rel, str(fpath), rel, is_pyi, class_name=stmt.name)
                        mkey = f"{stem_rel}::{stmt.name}.{m.name}"
                        existing = symbols_by_key.get(mkey)
                        if not (existing and existing.get("fromDts") and not is_pyi):
                            symbols_by_key[mkey] = msym
                        if not is_pyi:
                            static_routes.extend(
                                extract_routes_from_decorators(
                                    m.decorator_list, m.name, msym["qualifiedName"], str(fpath), int(m.lineno)
                                )
                            )

    result = {
        "entryPath": str(entry),
        "rootDir": str(root_dir),
        "lang": "python",
        "filesScanned": [str(p) for p in files],
        "symbols": list(symbols_by_key.values()),
        "staticRoutes": static_routes,
    }
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
