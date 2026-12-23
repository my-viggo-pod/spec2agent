import { createHash } from "node:crypto";

const SERVICE_PREFIX_ABBREVS: Readonly<Record<string, string>> = {
  workflow_service_: "wf_svc_",
  event_source_service_: "evt_src_svc_",
  event_service_: "evt_svc_",
  sensor_service_: "sns_svc_",
  artifact_service_: "art_svc_",
  info_service_: "info_svc_",
  cluster_workflow_template_service_: "clust_wf_tpl_svc_",
  workflow_template_service_: "wf_tpl_svc_",
  cron_workflow_service_: "cron_wf_svc_",
};

const WORD_ABBREVS: Readonly<Record<string, string>> = {
  service: "svc",
  account: "acct",
  permissions: "perms",
  configuration: "cfg",
  template: "tpl",
  templates: "tpls",
  namespace: "ns",
  workflow: "wf",
  workflows: "wfs",
  archived: "arch",
  cluster: "clust",
  selector: "sel",
  metadata: "meta",
  artifact: "art",
  artifacts: "arts",
  retrieve: "get",
  terminate: "term",
  resubmit: "resub",
  suspend: "susp",
  resume: "res",
  delete: "del",
  create: "new",
  update: "upd",
  list: "ls",
};

const METHOD_PREFIX_MAP: Readonly<Record<string, string>> = {
  GET: "get",
  POST: "post",
  PUT: "put",
  PATCH: "patch",
  DELETE: "del",
  HEAD: "head",
  OPTIONS: "opts",
  TRACE: "trc",
};

/**
 * 将驼峰或斜杠命名转为小写蛇形命名（移植自 openapi-mcp-codegen-v2）
 */
export function camelToSnake(input: string): string {
  const sanitized = input.replace(/[^A-Za-z0-9]+/g, "_");
  if (sanitized.length === 0) return "op";
  if (sanitized === sanitized.toUpperCase() && /[A-Z]/.test(sanitized)) {
    return sanitized.toLowerCase().replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "op";
  }
  const s1 = sanitized.replace(/(.)([A-Z][a-z]+)/g, "$1_$2");
  const s2 = s1.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  return s2.replace(/_+/g, "_").replace(/^_+|_+$/g, "") || "op";
}

export function slugifyApiName(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "target-api";
}

/**
 * 工具名规范化与去重器：强制 snake_case、缩写、HTTP 方法前缀、<=64 字符硬上限及碰撞去重
 */
export function normalizeToolName(params: {
  readonly rawName: string;
  readonly httpMethod: string;
  readonly usedNames: Set<string>;
  readonly maxLength?: number;
  readonly targetLength?: number;
}): string {
  const maxLength = params.maxLength ?? 64;
  const targetLength = params.targetLength ?? 36;
  let abbreviated = camelToSnake(params.rawName);

  for (const [fullPat, shortPat] of Object.entries(SERVICE_PREFIX_ABBREVS)) {
    if (abbreviated.startsWith(fullPat)) {
      abbreviated = `${shortPat}${abbreviated.slice(fullPat.length)}`;
      break;
    }
  }

  const tokens = abbreviated.split("_").filter(Boolean);
  abbreviated = tokens
    .map((tok) => WORD_ABBREVS[tok] ?? tok)
    .filter((tok) => !["all", "by", "with", "and", "from", "using"].includes(tok))
    .join("_") || "op";

  if (abbreviated.length > targetLength) {
    const parts = abbreviated.split("_").filter(Boolean);
    if (parts.length > 4) {
      abbreviated = [parts[0]!, parts[1]!, parts[parts.length - 1]!].join("_");
    } else if (parts.length > 3) {
      abbreviated = [parts[0]!, parts[1]!, parts[parts.length - 1]!].join("_");
    }
  }

  const methodUpper = params.httpMethod.toUpperCase();
  const prefix = METHOD_PREFIX_MAP[methodUpper] ?? methodUpper.toLowerCase().slice(0, 3);
  const startsWithMethodVerb = [
    "get_",
    "post_",
    "put_",
    "patch_",
    "del_",
    "delete_",
    "head_",
    "opts_",
    "trc_",
  ].some((v) => abbreviated.startsWith(v));

  let candidate = abbreviated;
  if (!startsWithMethodVerb || params.usedNames.has(candidate)) {
    const maxBody = Math.max(4, maxLength - prefix.length - 1);
    const trimmedBody = candidate.slice(0, maxBody).replace(/_+$/g, "");
    candidate = `${prefix}_${trimmedBody || "op"}`;
  }

  if (candidate.length > maxLength) {
    candidate = candidate.slice(0, maxLength).replace(/_+$/g, "");
  }

  if (params.usedNames.has(candidate)) {
    const shortHash = createHash("sha256")
      .update(`${methodUpper}:${params.rawName}:${params.usedNames.size}`)
      .digest("hex")
      .slice(0, 6);
    let seq = 2;
    let dedup = `${candidate.slice(0, Math.max(1, maxLength - 7))}_${shortHash}`;
    while (params.usedNames.has(dedup)) {
      const suffix = `_${seq}`;
      dedup = `${candidate.slice(0, Math.max(1, maxLength - suffix.length))}${suffix}`;
      seq += 1;
    }
    candidate = dedup;
  }

  params.usedNames.add(candidate);
  return candidate;
}
