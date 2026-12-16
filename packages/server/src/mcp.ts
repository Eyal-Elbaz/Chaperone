import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  redactValue,
  type MaskingOptions,
  type RiskClass,
  type ToolMeta,
  type ToolResultData,
} from "@chaperone/shared";
import type { AuditLog } from "./audit";
import { Bridge, BridgeError } from "./bridge";

const reasonSchema = z
  .string()
  .min(3)
  .max(500)
  .describe("Short explanation of why the agent needs this action. Shown in approvals and written to the audit log.");

const tabSchema = z.number().int().positive().optional().describe("Attached tab id. Defaults to the only attached tab.");
const refSchema = z.string().min(1).describe("Stable element reference from the latest snapshot, e.g. e12.");

export interface ToolDefinition {
  name: string;
  description: string;
  risk: RiskClass;
  inputSchema: Record<string, z.ZodType>;
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_attached_tabs",
    description: "List the tabs the user has explicitly attached to the agent. Only attached tabs can be operated.",
    risk: "read",
    inputSchema: { reason: reasonSchema },
  },
  {
    name: "snapshot",
    description:
      "Return a compact accessibility-style text snapshot of an attached tab with stable refs (e1, e2, ...) that other tools accept. Secrets are masked.",
    risk: "read",
    inputSchema: { reason: reasonSchema, tab: tabSchema },
  },
  {
    name: "click",
    description: "Click an element identified by a ref from the latest snapshot.",
    risk: "interact",
    inputSchema: { reason: reasonSchema, ref: refSchema, tab: tabSchema },
  },
  {
    name: "type",
    description: "Type text into an editable field identified by a ref. Set submit to press Enter afterwards.",
    risk: "write",
    inputSchema: {
      reason: reasonSchema,
      ref: refSchema,
      text: z.string().max(10_000),
      submit: z.boolean().optional(),
      tab: tabSchema,
    },
  },
  {
    name: "press_key",
    description: "Press a single key (Enter, Tab, Escape, ArrowDown, ...) on the focused element of an attached tab.",
    risk: "write",
    inputSchema: { reason: reasonSchema, key: z.string().min(1).max(40), tab: tabSchema },
  },
  {
    name: "scroll",
    description: "Scroll the page. Positive deltaY scrolls down, negative scrolls up.",
    risk: "interact",
    inputSchema: {
      reason: reasonSchema,
      deltaY: z.number().int().min(-20_000).max(20_000),
      tab: tabSchema,
    },
  },
  {
    name: "navigate",
    description: "Navigate an attached tab to a URL. Cross-origin navigation requires approval.",
    risk: "navigation",
    inputSchema: { reason: reasonSchema, url: z.string().url(), tab: tabSchema },
  },
  {
    name: "wait_for",
    description: "Wait until an element matching ref or text appears in an attached tab.",
    risk: "read",
    inputSchema: {
      reason: reasonSchema,
      ref: refSchema.optional(),
      text: z.string().min(1).max(500).optional(),
      timeoutMs: z.number().int().min(100).max(30_000).optional(),
      tab: tabSchema,
    },
  },
  {
    name: "detach",
    description: "Detach a tab from the agent. The tab stays open; the agent simply loses access.",
    risk: "read",
    inputSchema: { reason: reasonSchema, tab: tabSchema },
  },
];

export interface McpDeps {
  bridge: Bridge;
  audit: AuditLog;
  masking: MaskingOptions;
  logger?: (line: string) => void;
}

function textResult(payload: string, isError = false) {
  return { content: [{ type: "text" as const, text: payload }], isError };
}

export function buildMcpServer({ bridge, audit, masking, logger = () => {} }: McpDeps): McpServer {
  const server = new McpServer({ name: "chaperone", version: "0.1.0" });

  for (const tool of TOOL_DEFINITIONS) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputSchema },
      async (args: Record<string, unknown>) => {
        const redactedArgs = redactValue(args, masking);
        try {
          const outcome = await bridge.callTool(tool.name, args);
          if (!outcome.ok) {
            if (outcome.error.code === "policy-denied") {
              audit.append({
                time: new Date().toISOString(),
                tool: tool.name,
                origin: null,
                risk: tool.risk,
                decision: "deny",
                approver: "policy",
                args: redactedArgs,
              });
            }
            return textResult(`Error (${outcome.error.code}): ${outcome.error.message}`, true);
          }
          const data = outcome.data as ToolResultData;
          const meta: ToolMeta = data.meta;
          audit.append({
            time: new Date().toISOString(),
            tool: tool.name,
            origin: meta.origin,
            risk: meta.risk,
            decision: meta.decision,
            approver: meta.approver,
            args: redactedArgs,
          });
          const body = typeof data.result === "string" ? data.result : JSON.stringify(data.result, null, 2);
          return textResult(body);
        } catch (error) {
          if (error instanceof BridgeError) {
            return textResult(`Error (${error.code}): ${error.message}`, true);
          }
          const message = error instanceof Error ? error.message : String(error);
          logger(`tool ${tool.name} failed: ${message}`);
          return textResult(`Error (internal): ${message}`, true);
        }
      },
    );
  }

  return server;
}
