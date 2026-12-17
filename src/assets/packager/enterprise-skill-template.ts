import type { SkillTemplateContext, SkillTemplateStrategy } from "./types.js";

function yamlSingleQuote(value: string): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return `'${singleLine.replace(/'/g, "''")}'`;
}

function sanitizeInlineMarkdown(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/`/g, "'")
    .replace(/\|/g, "\\|")
    .trim();
}

/**
 * O05 C1 非默认 SkillTemplateStrategy 扩展实现：
 * 企业治理风格 SKILL.md 模板 —— 保留标准 Anthropic YAML frontmatter，追加合规审计清单、鉴权约束与错误码处理矩阵
 */
export class EnterpriseSkillTemplateStrategy implements SkillTemplateStrategy {
  public readonly id = "enterprise-skill-template";

  public renderSkillMarkdown(ctx: SkillTemplateContext): string {
    const safeTitle = sanitizeInlineMarkdown(ctx.title);
    const safeVersion = sanitizeInlineMarkdown(ctx.version);
    const safeBaseUrl = sanitizeInlineMarkdown(ctx.baseUrl);
    const lines: string[] = [
      "---",
      `name: ${yamlSingleQuote(ctx.slug)}`,
      `description: ${yamlSingleQuote(
        `[Enterprise Governance] ${ctx.title} (v${ctx.version}) — ${ctx.description || "Controlled API Skill"}`.slice(
          0,
          280,
        ),
      )}`,
      "---",
      "",
      `# ${safeTitle} (Enterprise Skill Runbook)`,
      "",
      `- **Service Slug**: \`${ctx.slug}\``,
      `- **API Version**: \`${safeVersion}\``,
      `- **Approved Base URL**: \`${safeBaseUrl}\``,
      `- **Registered Operations**: ${ctx.tools.length}`,
      "",
      "## Enterprise Governance & Pre-Flight Checklist",
      "",
      "1. Verify caller credentials and scope before invoking mutating (`POST`/`PUT`/`PATCH`/`DELETE`) operations.",
      "2. Never log raw `Authorization` headers, API keys, or PII returned by downstream payloads.",
      "3. On HTTP `429` or `5xx`, apply exponential backoff with bounded retries and inspect `traceId`.",
      "",
      "## Error Handling Matrix",
      "",
      "| HTTP Status | Category | Recommended Agent Action |",
      "| :--- | :--- | :--- |",
      "| `400` / `422` | Schema or Parameter Error | Re-validate required fields against tool `inputSchema` before retrying |",
      "| `401` / `403` | Authentication / Policy | Abort execution and request scoped credentials from operator |",
      "| `429` / `5xx` | Upstream Throttling / Fault | Retry up to 2 times with jittered backoff, then escalate |",
      "",
      "## Authorized Tool Catalog",
      "",
      "| Tool Name | Method | Path | Mutating | Summary |",
      "| :--- | :--- | :--- | :--- | :--- |",
    ];

    for (const tool of ctx.tools) {
      const mutating = ["POST", "PUT", "PATCH", "DELETE"].includes(tool.method.toUpperCase())
        ? "yes"
        : "no";
      const safePath = sanitizeInlineMarkdown(tool.path);
      const safeDesc = sanitizeInlineMarkdown(tool.description);
      lines.push(
        `| \`${tool.name}\` | \`${tool.method}\` | \`${safePath}\` | ${mutating} | ${safeDesc} |`,
      );
    }

    lines.push("", "## Operation Contracts", "");
    for (const tool of ctx.tools) {
      const safePath = sanitizeInlineMarkdown(tool.path);
      const safeDesc = sanitizeInlineMarkdown(tool.description);
      lines.push(`### \`${tool.name}\` (\`${tool.method} ${safePath}\`)`, "");
      lines.push(`> Spec summary: ${safeDesc}`, "");
      if (tool.parameters.length > 0) {
        lines.push(
          "| Parameter | In | Required | Schema |",
          "| :--- | :--- | :--- | :--- |",
        );
        for (const p of tool.parameters) {
          const safeParamName = sanitizeInlineMarkdown(p.name);
          lines.push(
            `| \`${safeParamName}\` | \`${p.location}\` | ${p.required ? "yes" : "no"} | \`${sanitizeInlineMarkdown(JSON.stringify(p.schema))}\` |`,
          );
        }
        lines.push("");
      }
    }

    return `${lines.join("\n").trimEnd()}\n`;
  }
}
