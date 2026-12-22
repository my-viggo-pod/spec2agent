# Spec2Agent Quickstart (4-Scenario Demo)

Self-contained demo workspace using a 3-endpoint Items API (`openapi.yaml` + `routes.ts`).
Run all commands from the repository root after `npm install && npm run build`.

## Scenario 1: Terminal CLI (`parse` + `read-code` + `preview`)

### Linux / macOS (bash)

```bash
node ./bin/spec2agent parse --input examples/quickstart/openapi.yaml --emit ir --output examples/quickstart/out/parse
node ./bin/spec2agent read-code --entry examples/quickstart/routes.ts --lang ts --emit all --with-mindmap --out-dir examples/quickstart/out/code
node ./bin/spec2agent preview --input examples/quickstart/openapi.yaml --mindmap examples/quickstart/out/code/mindmap.json --renderer scalar --lang en --output examples/quickstart/out/preview
```

### Windows (PowerShell)

```powershell
node .\bin\spec2agent parse --input examples\quickstart\openapi.yaml --emit ir --output examples\quickstart\out\parse
node .\bin\spec2agent read-code --entry examples\quickstart\routes.ts --lang ts --emit all --with-mindmap --out-dir examples\quickstart\out\code
node .\bin\spec2agent preview --input examples\quickstart\openapi.yaml --mindmap examples\quickstart\out\code\mindmap.json --renderer scalar --lang en --output examples\quickstart\out\preview
```

## Scenario 2: CI/CD Gate (`lint` + `gen-eval --run-smoke --ndjson`)

### Linux / macOS (bash)

```bash
node ./bin/spec2agent lint --input examples/quickstart/openapi.yaml --engine auto --strict
node ./bin/spec2agent gen-eval --input examples/quickstart/openapi.yaml --output examples/quickstart/out/eval --target mock --run-smoke --gate-mode smoke --ndjson
```

### Windows (PowerShell)

```powershell
node .\bin\spec2agent lint --input examples\quickstart\openapi.yaml --engine auto --strict
node .\bin\spec2agent gen-eval --input examples\quickstart\openapi.yaml --output examples\quickstart\out\eval --target mock --run-smoke --gate-mode smoke --ndjson
```

## Scenario 3: Harness MCP (`mcp --transport stdio --tool-mode dynamic`)

```bash
node ./bin/spec2agent mcp --transport stdio --tool-mode dynamic
```

Example MCP client snippet:

```json
{
  "mcpServers": {
    "spec2agent": {
      "command": "node",
      "args": ["./bin/spec2agent", "mcp", "--transport", "stdio", "--tool-mode", "dynamic"]
    }
  }
}
```

## Scenario 4: Dify External KB (`ingest` + `kb serve-dify` + `POST /retrieval`)

### Linux / macOS (bash)

```bash
node ./bin/spec2agent ingest --source examples/quickstart/openapi.yaml --domain quickstart --db examples/quickstart/out/kb.sqlite
SPEC2AGENT_DIFY_KB_TOKEN="dev-secret-token" node ./bin/spec2agent kb serve-dify --host 127.0.0.1 --port 3810 --db examples/quickstart/out/kb.sqlite

curl -sS -X POST http://127.0.0.1:3810/retrieval \
  -H "Authorization: Bearer dev-secret-token" \
  -H "Content-Type: application/json" \
  -d '{"knowledge_id":"quickstart","query":"create item","retrieval_setting":{"top_k":3,"score_threshold":0}}'
```

### Windows (PowerShell)

```powershell
node .\bin\spec2agent ingest --source examples\quickstart\openapi.yaml --domain quickstart --db examples\quickstart\out\kb.sqlite
$env:SPEC2AGENT_DIFY_KB_TOKEN = "dev-secret-token"
node .\bin\spec2agent kb serve-dify --host 127.0.0.1 --port 3810 --db examples\quickstart\out\kb.sqlite

Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3810/retrieval" `
  -Headers @{ Authorization = "Bearer dev-secret-token" } `
  -ContentType "application/json" `
  -Body '{"knowledge_id":"quickstart","query":"create item","retrieval_setting":{"top_k":3,"score_threshold":0}}' | ConvertTo-Json -Depth 6
```
