import { describe, expect, it } from "vitest";
import { AnthropicSkillTemplateStrategy } from "../../../src/assets/packager/anthropic-skill-template.js";
import { yamlSingleQuote } from "../../../src/assets/packager/yaml-utils.js";

describe("assets/packager/anthropic-skill-template", () => {
  it("escapes single quotes and collapses whitespace in yamlSingleQuote", () => {
    expect(yamlSingleQuote("  Acme's\n  Billing   API  ")).toBe("'Acme''s Billing API'");
  });

  it("renders YAML frontmatter with single-quote escaping, index table, and typed JSON examples", () => {
    const strategy = new AnthropicSkillTemplateStrategy();
    expect(strategy.id).toBe("anthropic-skill-md");

    const md = strategy.renderSkillMarkdown({
      slug: "billing-api",
      title: "Acme's Billing API",
      version: "2.1.0",
      description: "Handles invoices\nand refunds",
      baseUrl: "http://127.0.0.1:3000",
      apiSpec: {
        openapi: "3.0.3",
        info: { title: "Acme's Billing API", version: "2.1.0" },
        paths: {},
      },
      tools: [
        {
          name: "create_invoice",
          method: "POST",
          path: "/v1/invoices",
          description: "Create | update invoice",
          sourceRef: "src/billing.ts:42",
          callers: ["checkoutHandler"],
          callees: ["db.insertInvoice"],
          parameters: [
            {
              name: "amount",
              location: "body",
              required: true,
              schema: { type: "number" },
              description: "Amount | cents",
            },
            {
              name: "dryRun",
              location: "query",
              required: false,
              schema: { type: "boolean" },
            },
            {
              name: "meta",
              location: "body",
              required: false,
              schema: { type: "object" },
            },
            {
              name: "currency",
              location: "body",
              required: true,
              schema: { type: "string" },
            },
          ],
          inputSchema: {
            type: "object",
            properties: {},
            required: [],
            additionalProperties: false,
          },
        },
      ],
    });

    expect(md).toContain("name: 'billing-api'");
    expect(md).toContain("Acme''s Billing API (v2.1.0)");
    expect(md).toContain("Create \\| update invoice");
    expect(md).toContain("Amount \\| cents");
    expect(md).toContain("- **Callers**: checkoutHandler");
    expect(md).toContain("- **Callees**: db.insertInvoice");
    expect(md).toContain('"amount": 1');
    expect(md).toContain('"dryRun": true');
    expect(md).toContain('"meta": {}');
    expect(md).toContain('"currency": "<currency>"');
  });
});
