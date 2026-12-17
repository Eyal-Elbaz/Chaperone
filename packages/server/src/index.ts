import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_POLICY, parsePolicy } from "@chaperone/shared";
import { AuditLog } from "./audit";
import { Bridge } from "./bridge";
import { loadConfig, loadOrCreateToken } from "./config";
import { createLlmClassifierFromEnv } from "./llm-classifier";
import { buildMcpServer } from "./mcp";
import { installProcessSafety } from "./process-safety";

function log(line: string): void {
  process.stderr.write(`[chaperone] ${line}\n`);
}

async function main(): Promise<void> {
  installProcessSafety(log);
  const config = loadConfig();
  const token = loadOrCreateToken(config.tokenFile);

  let policy = DEFAULT_POLICY;
  if (existsSync(config.policyFile)) {
    policy = parsePolicy(JSON.parse(readFileSync(config.policyFile, "utf8")));
    log(`loaded policy from ${config.policyFile}`);
  }

  const audit = new AuditLog(config.auditFile);
  const llmClassifier = createLlmClassifierFromEnv(process.env, log);
  if (llmClassifier) log("local LLM classification fallback enabled");
  const bridge = new Bridge({ port: config.port, token, logger: log, llmClassifier });

  bridge.on("connected", () => log("extension authenticated"));
  bridge.on("disconnected", () => log("extension disconnected"));
  bridge.on("tabs", (tabs) => log(`${tabs.length} attached tab(s)`));
  bridge.on("approvalRequest", (request) =>
    log(`approval requested: ${request.risk} ${request.action} on ${request.origin} (shown in the extension UI)`),
  );

  try {
    const port = await bridge.start();
    log(`websocket bridge listening on ws://127.0.0.1:${port}`);
  } catch (error) {
    log(`bridge failed to start: ${error instanceof Error ? error.message : String(error)}`);
  }

  const mcp = buildMcpServer({ bridge, audit, masking: policy.masking, logger: log });
  await mcp.connect(new StdioServerTransport());
  log("MCP server ready on stdio");

  const shutdown = async () => {
    log("shutting down");
    await bridge.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
  process.stdin.on("close", () => void shutdown());
}

void main().catch((error) => {
  log(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exit(1);
});
