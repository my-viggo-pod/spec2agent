import type { SkillTemplateContext, SkillTemplateStrategy } from "./types.js";

function yamlSingleQuote(value: string): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return `'${singleLine.replace(/'/g, "''")}'`;
}

/**
 * 默认 Anthropic SKILL.md 开放标准模板策略（纯本地生成被分析项目 API 技能定义，零 LLM/网络依赖）
 */
export class AnthropicSkillTemplateStrategy implements SkillTemplateStrategy {
  public readonly id = "anthropic-skill-md";

  public renderSkillMarkdown(ctx: SkillTemplateContext): string {
    const lines: string[] = [
      "---",
      `name: ${yamlSingleQuote(ctx.slug)}`,
      `description: ${yamlSingleQuote(
        `${ctx.title} (v${ctx.version}) — ${ctx.description || "API Skill generated from OpenAPI 3.0.3 specification"}`.slice(
          0,
          280,
        ),
      )}`,
      "---",
      "",
      `# ${ctx.title}`,
      "",
      `- **Target API Version**: \`${ctx.version}\``,
      `- **Default Base URL**: \`${ctx.baseUrl}\``,
      `- **Exposed Operations**: ${ctx.tools.length}`,
      "",
      "## When to Use",
      "",
      `Use this skill when interacting with the **${ctx.title}** HTTP API endpoints documented below (or invoking the paired MCP tools in \`mcp-server.json\`).`,
      "",
      "## Endpoint & Tool Index",
      "",
      "| Tool Name | Method | Path | Summary | Source Ref |",
      "| :--- | :--- | :--- | :--- | :--- |",
    ];

    for (const tool of ctx.tools) {
      const safeDesc = tool.description.replace(/\|/g, "\\|").replace(/\s+/g, " ");
      lines.push(
        `| \`${tool.name}\` | \`${tool.method}\` | \`${tool.path}\` | ${safeDesc} | \`${tool.sourceRef ?? "-"}\` |`,
      );
    }

    lines.push("", "## Operation Details", "");

    for (const tool of ctx.tools) {
      lines.push(`### \`${tool.name}\` (\`${tool.method} ${tool.path}\`)`, "");
      lines.push(tool.description, "");
      if (tool.sourceRef) {
        lines.push(`- **Source Reference**: \`${tool.sourceRef}\``);
      }
      if (tool.callers && tool.callers.length > 0) {
        lines.push(`- **Callers**: ${tool.callers.join(", ")}`);
      }
      if (tool.callees && tool.callees.length > 0) {
        lines.push(`- **Callees**: ${tool.callees.join(", ")}`);
      }

      if (tool.parameters.length > 0) {
        lines.push(
          "",
          "| Parameter | Location | Required | Schema | Description |",
          "| :--- | :--- | :--- | :--- | :--- |",
        );
        for (const param of tool.parameters) {
          const schemaSummary = JSON.stringify(param.schema).replace(/\|/g, "\\|");
          const paramDesc = (param.description ?? "-").replace(/\|/g, "\\|");
          lines.push(
            `| \`${param.name}\` | \`${param.location}\` | ${param.required ? "yes" : "no"} | \`${schemaSummary}\` | ${paramDesc} |`,
          );
        }
      }

      lines.push(
        "",
        "```json",
        JSON.stringify(
          {
            tool: tool.name,
            arguments: Object.fromEntries(
              tool.parameters.map((p) => [
                p.name,
                p.schema.type === "number" || p.schema.type === "integer"
                  ? 1
                  : p.schema.type === "boolean"
                    ? true
                    : p.schema.type === "object"
                      ? {}
                      : `<${p.name}>`,
              ]),
            ),
          },
          null,
          2,
        ),
        "```",
        "",
      );
    }

    return `${lines.join("\n").trimEnd()}\n`;
  }
}
