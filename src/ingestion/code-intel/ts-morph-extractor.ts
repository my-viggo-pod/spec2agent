import fs from "node:fs";
import path from "node:path";
import {
  Node,
  Project,
  SyntaxKind,
  type JSDoc,
  type ParameterDeclaration,
  type SourceFile,
  type Type,
} from "ts-morph";
import { WireError } from "../../core/exit-codes.js";
import type {
  AstExtractionResult,
  AstParameter,
  AstSymbol,
  AstTsDocInfo,
  CodeIntelLang,
  GraphRouteBinding,
} from "./types.js";

const VALID_TS_JS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);

/**
 * 将 TypeScript Compiler Type 映射为标准 OpenAPI 3.0 JSON Schema（含深度与循环守卫）
 */
export function tsTypeToJsonSchema(
  type: Type,
  seen = new Set<string>(),
  depth = 0,
): Record<string, unknown> {
  if (depth > 5) {
    return { type: "object" };
  }

  const text = type.getText().trim();
  if (type.isString() || type.isStringLiteral()) {
    return type.isStringLiteral()
      ? { type: "string", enum: [String(type.getLiteralValue())] }
      : { type: "string" };
  }
  if (type.isNumber() || type.isNumberLiteral()) {
    return type.isNumberLiteral()
      ? { type: "number", enum: [Number(type.getLiteralValue())] }
      : { type: "number" };
  }
  if (type.isBoolean() || type.isBooleanLiteral()) {
    return { type: "boolean" };
  }
  if (type.isUndefined() || type.isNull() || type.isVoid() || text === "never") {
    return { nullable: true };
  }
  if (type.isAny() || type.isUnknown()) {
    return {};
  }

  // 解包 Promise<T>
  if (text.startsWith("Promise<") && type.getTypeArguments().length === 1) {
    return tsTypeToJsonSchema(type.getTypeArguments()[0]!, seen, depth + 1);
  }

  if (type.isArray()) {
    const elemType = type.getArrayElementType();
    return {
      type: "array",
      items: elemType ? tsTypeToJsonSchema(elemType, seen, depth + 1) : {},
    };
  }

  if (type.isUnion()) {
    const parts = type
      .getUnionTypes()
      .filter((u) => !u.isUndefined() && !u.isNull());
    const hasNull = type.getUnionTypes().some((u) => u.isNull());
    if (parts.length === 1) {
      const inner = tsTypeToJsonSchema(parts[0]!, seen, depth + 1);
      return hasNull ? { ...inner, nullable: true } : inner;
    }
    if (parts.length > 1) {
      return {
        oneOf: parts.slice(0, 8).map((p) => tsTypeToJsonSchema(p, seen, depth + 1)),
        ...(hasNull ? { nullable: true } : {}),
      };
    }
  }

  const sym = type.getSymbol();
  const symName = sym?.getName();
  if (symName && symName !== "__type" && symName !== "__object" && depth > 0) {
    if (seen.has(symName)) {
      return { $ref: `#/components/schemas/${symName}` };
    }
  }

  if (type.isObject() && !type.isArray()) {
    const props = type.getProperties();
    if (props.length > 0 && props.length <= 40) {
      const nextSeen = new Set(seen);
      if (symName) nextSeen.add(symName);
      const properties: Record<string, Record<string, unknown>> = {};
      const required: string[] = [];

      for (const prop of props) {
        const decl = prop.getValueDeclaration() ?? prop.getDeclarations()[0];
        const propType = decl ? prop.getTypeAtLocation(decl) : undefined;
        properties[prop.getName()] = propType
          ? tsTypeToJsonSchema(propType, nextSeen, depth + 1)
          : {};
        if (!prop.isOptional()) {
          required.push(prop.getName());
        }
      }
      return {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {}),
      };
    }
    return { type: "object", additionalProperties: true };
  }

  return { type: "string", description: text.slice(0, 120) };
}

function extractTsDoc(jsDocs: readonly JSDoc[]): AstTsDocInfo {
  if (jsDocs.length === 0) {
    return {};
  }
  const primary = jsDocs[jsDocs.length - 1]!;
  const description = primary.getDescription().trim();
  const params: Record<string, string> = {};
  const examples: string[] = [];
  let returns: string | undefined;
  let deprecated: boolean | string | undefined;

  for (const doc of jsDocs) {
    for (const tag of doc.getTags()) {
      const tagName = tag.getTagName().toLowerCase();
      const commentText = tag.getCommentText()?.trim() ?? "";
      if (tagName === "param") {
        const paramName = (tag as { getName?: () => string }).getName?.();
        if (paramName) {
          params[paramName] = commentText;
        }
      } else if (tagName === "returns" || tagName === "return") {
        if (commentText.length > 0) returns = commentText;
      } else if (tagName === "example") {
        if (commentText.length > 0) examples.push(commentText);
      } else if (tagName === "deprecated") {
        deprecated = commentText.length > 0 ? commentText : true;
      }
    }
  }

  const firstSentence = description.split(/\r?\n/)[0]?.trim();
  return {
    ...(firstSentence ? { summary: firstSentence } : {}),
    ...(description ? { description } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(returns !== undefined ? { returns } : {}),
    ...(examples.length > 0 ? { examples } : {}),
    ...(deprecated !== undefined ? { deprecated } : {}),
  };
}

function extractParameters(
  params: readonly ParameterDeclaration[],
  tsdoc: AstTsDocInfo,
): AstParameter[] {
  return params.map((param) => {
    const paramName = param.getName();
    const paramType = param.getType();
    return {
      name: paramName,
      optional: param.isOptional() || param.hasInitializer(),
      typeText: paramType.getText(),
      schema: tsTypeToJsonSchema(paramType),
      ...(tsdoc.params?.[paramName] ? { description: tsdoc.params[paramName] } : {}),
    };
  });
}

function isWithinRealRoot(realRoot: string, candidatePath: string): boolean {
  try {
    const lstat = fs.lstatSync(candidatePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return false;
    const realCandidate = fs.realpathSync(candidatePath);
    const rel = path.relative(realRoot, realCandidate);
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

function collectTargetFiles(entryPath: string, lang: CodeIntelLang): {
  rootDir: string;
  files: string[];
} {
  const stat = fs.statSync(entryPath);
  if (stat.isFile()) {
    const dir = path.dirname(entryPath);
    const realDir = fs.realpathSync(dir);
    const base = path.basename(entryPath).replace(/\.(d\.ts|tsx?|jsx?|mts|cts|mjs|cjs)$/i, "");
    const dtsSibling = path.join(dir, `${base}.d.ts`);
    if (
      !entryPath.endsWith(".d.ts") &&
      fs.existsSync(dtsSibling) &&
      isWithinRealRoot(realDir, dtsSibling)
    ) {
      // .d.ts 与源码并存且位于同一工作边界内时同载，供 .d.ts 优先签名并保留源码静态路由
      return { rootDir: dir, files: [dtsSibling, entryPath] };
    }
    return { rootDir: dir, files: [entryPath] };
  }

  const realRoot = fs.realpathSync(entryPath);
  const collected: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "build" ||
        entry.name.startsWith(".")
      ) {
        continue;
      }
      // 严禁跟随工作区内的符号链接，防止读取 --workdir 之外的宿主机源码
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile() || !isWithinRealRoot(realRoot, full)) {
        continue;
      }
      if (full.endsWith(".d.ts")) {
        if (lang !== "js") collected.push(full);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!VALID_TS_JS_EXTS.has(ext)) continue;
      if (lang === "ts" && /\.(js|jsx|mjs|cjs)$/i.test(ext)) continue;
      if (lang === "js" && /\.(ts|tsx|mts|cts)$/i.test(ext)) continue;
      collected.push(full);
    }
  };
  walk(entryPath);
  return { rootDir: entryPath, files: collected.sort() };
}

function normalizeStemKey(filePath: string): string {
  return filePath.replace(/\.(d\.ts|tsx?|jsx?|mts|cts|mjs|cjs)$/i, "");
}

function extractStaticRoutes(sourceFile: SourceFile): GraphRouteBinding[] {
  const routes: GraphRouteBinding[] = [];
  const seen = new Set<string>();

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expr = call.getExpression();
    if (!Node.isPropertyAccessExpression(expr)) continue;
    const methodName = expr.getName().toLowerCase();
    if (!HTTP_METHODS.has(methodName)) continue;

    const args = call.getArguments();
    if (args.length < 2) continue;
    const firstArg = args[0]!;
    if (!Node.isStringLiteral(firstArg) && !Node.isNoSubstitutionTemplateLiteral(firstArg)) {
      continue;
    }
    const routePath = firstArg.getLiteralValue();
    if (!routePath.startsWith("/")) continue;

    let handlerName: string | undefined;
    const lastArg = args[args.length - 1]!;
    if (Node.isIdentifier(lastArg)) {
      handlerName = lastArg.getText();
    } else if (Node.isPropertyAccessExpression(lastArg)) {
      handlerName = lastArg.getName();
    }

    const methodUpper = methodName.toUpperCase() as GraphRouteBinding["method"];
    const dedupKey = `${methodUpper} ${routePath} ${handlerName ?? ""}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    routes.push({
      method: methodUpper,
      path: routePath,
      ...(handlerName ? { handlerName } : {}),
      filePath: sourceFile.getFilePath(),
      line: call.getStartLineNumber(),
    });
  }

  return routes;
}

/**
 * 第一层 AST 提取器（基于 ts-morph，遵循 .d.ts 声明文件优先原则，零网络/LLM 依赖）
 */
export function extractTsJsAst(
  entryPath: string,
  lang: CodeIntelLang = "auto",
): AstExtractionResult {
  if (!fs.existsSync(entryPath)) {
    throw new WireError("INVALID_INPUT", `Entry path does not exist: '${entryPath}'`);
  }

  const { rootDir, files } = collectTargetFiles(entryPath, lang);
  if (files.length === 0) {
    throw new WireError(
      "INVALID_INPUT",
      `No TypeScript or JavaScript files found under '${entryPath}'`,
    );
  }

  const project = new Project({
    compilerOptions: {
      allowJs: true,
      checkJs: false,
      declaration: true,
      skipLibCheck: true,
    },
    useInMemoryFileSystem: false,
  });

  for (const file of files) {
    project.addSourceFileAtPath(file);
  }

  // 识别存在 .d.ts 伴生声明的 stem 键，实现 .d.ts 签名优先覆盖源码同名符号
  const dtsStems = new Set<string>(
    files.filter((f) => f.endsWith(".d.ts")).map(normalizeStemKey),
  );

  const symbolByKey = new Map<string, AstSymbol>();
  const staticRoutes: GraphRouteBinding[] = [];

  const sortedFiles = [...project.getSourceFiles()].sort((a, b) => {
    const aDts = a.getFilePath().endsWith(".d.ts") ? 0 : 1;
    const bDts = b.getFilePath().endsWith(".d.ts") ? 0 : 1;
    return aDts - bDts || a.getFilePath().localeCompare(b.getFilePath());
  });

  for (const sf of sortedFiles) {
    const filePath = sf.getFilePath();
    const isDts = filePath.endsWith(".d.ts");
    const stem = normalizeStemKey(filePath);
    const relativeFile = path.relative(rootDir, filePath) || path.basename(filePath);

    if (!isDts) {
      staticRoutes.push(...extractStaticRoutes(sf));
    }

    const upsertSymbol = (key: string, sym: AstSymbol) => {
      const existing = symbolByKey.get(key);
      if (existing && existing.fromDts && !sym.fromDts) {
        return;
      }
      symbolByKey.set(key, sym);
    };

    // 导出函数与顶层函数声明
    for (const fn of sf.getFunctions()) {
      const fnName = fn.getName();
      if (!fnName) continue;
      if (!fn.isExported() && dtsStems.has(stem) && !isDts) continue;
      const tsdoc = extractTsDoc(fn.getJsDocs());
      const parameters = extractParameters(fn.getParameters(), tsdoc);
      const returnType = fn.getReturnType();
      const returnTypeText = returnType.getText();
      const qn = `${stem}:${fnName}`;
      upsertSymbol(qn, {
        id: `sym:${relativeFile}:${fnName}:${fn.getStartLineNumber()}`,
        name: fnName,
        qualifiedName: `${relativeFile}.${fnName}`,
        kind: "function",
        filePath,
        relativeFile,
        line: fn.getStartLineNumber(),
        fromDts: isDts,
        signature: `${fnName}(${parameters.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.typeText}`).join(", ")}): ${returnTypeText}`,
        parameters,
        returnTypeText,
        returnSchema: tsTypeToJsonSchema(returnType),
        tsdoc,
        typeParameters: fn.getTypeParameters().map((tp) => tp.getText()),
      });
    }

    // 导出类及其公开方法
    for (const cls of sf.getClasses()) {
      const clsName = cls.getName();
      if (!clsName) continue;
      for (const method of cls.getMethods()) {
        const methodName = method.getName();
        const tsdoc = extractTsDoc(method.getJsDocs());
        const parameters = extractParameters(method.getParameters(), tsdoc);
        const returnType = method.getReturnType();
        const returnTypeText = returnType.getText();
        const qn = `${stem}:${clsName}.${methodName}`;
        upsertSymbol(qn, {
          id: `sym:${relativeFile}:${clsName}.${methodName}:${method.getStartLineNumber()}`,
          name: methodName,
          qualifiedName: `${relativeFile}.${clsName}.${methodName}`,
          kind: "method",
          filePath,
          relativeFile,
          line: method.getStartLineNumber(),
          fromDts: isDts,
          signature: `${clsName}.${methodName}(${parameters.map((p) => `${p.name}${p.optional ? "?" : ""}: ${p.typeText}`).join(", ")}): ${returnTypeText}`,
          parameters,
          returnTypeText,
          returnSchema: tsTypeToJsonSchema(returnType),
          tsdoc,
        });
      }
    }

    // Interface
    for (const iface of sf.getInterfaces()) {
      const ifaceName = iface.getName();
      const tsdoc = extractTsDoc(iface.getJsDocs());
      const properties: Record<string, Record<string, unknown>> = {};
      const requiredProperties: string[] = [];
      for (const prop of iface.getProperties()) {
        const pName = prop.getName();
        properties[pName] = tsTypeToJsonSchema(prop.getType());
        if (!prop.hasQuestionToken()) {
          requiredProperties.push(pName);
        }
      }
      const qn = `${stem}:interface:${ifaceName}`;
      upsertSymbol(qn, {
        id: `sym:${relativeFile}:${ifaceName}:${iface.getStartLineNumber()}`,
        name: ifaceName,
        qualifiedName: `${relativeFile}.${ifaceName}`,
        kind: "interface",
        filePath,
        relativeFile,
        line: iface.getStartLineNumber(),
        fromDts: isDts,
        signature: `interface ${ifaceName}`,
        parameters: [],
        returnTypeText: ifaceName,
        returnSchema: { type: "object", properties, required: requiredProperties },
        tsdoc,
        properties,
        requiredProperties,
      });
    }

    // TypeAlias
    for (const typeAlias of sf.getTypeAliases()) {
      const typeName = typeAlias.getName();
      const tsdoc = extractTsDoc(typeAlias.getJsDocs());
      const targetType = typeAlias.getType();
      const qn = `${stem}:type:${typeName}`;
      upsertSymbol(qn, {
        id: `sym:${relativeFile}:${typeName}:${typeAlias.getStartLineNumber()}`,
        name: typeName,
        qualifiedName: `${relativeFile}.${typeName}`,
        kind: "type",
        filePath,
        relativeFile,
        line: typeAlias.getStartLineNumber(),
        fromDts: isDts,
        signature: `type ${typeName} = ${typeAlias.getTypeNode()?.getText() ?? targetType.getText()}`,
        parameters: [],
        returnTypeText: targetType.getText(),
        returnSchema: tsTypeToJsonSchema(targetType),
        tsdoc,
      });
    }

    // Enum
    for (const enumDecl of sf.getEnums()) {
      const enumName = enumDecl.getName();
      const tsdoc = extractTsDoc(enumDecl.getJsDocs());
      const enumValues = enumDecl
        .getMembers()
        .map((m) => m.getValue() ?? m.getName());
      const qn = `${stem}:enum:${enumName}`;
      upsertSymbol(qn, {
        id: `sym:${relativeFile}:${enumName}:${enumDecl.getStartLineNumber()}`,
        name: enumName,
        qualifiedName: `${relativeFile}.${enumName}`,
        kind: "enum",
        filePath,
        relativeFile,
        line: enumDecl.getStartLineNumber(),
        fromDts: isDts,
        signature: `enum ${enumName}`,
        parameters: [],
        returnTypeText: enumName,
        returnSchema: {
          type: enumValues.every((v) => typeof v === "number") ? "number" : "string",
          enum: enumValues,
        },
        tsdoc,
        enumValues,
      });
    }
  }

  return {
    entryPath,
    rootDir,
    lang,
    filesScanned: files,
    symbols: [...symbolByKey.values()],
    staticRoutes,
  };
}
