#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, "..", "..");

function loadEnvFile(filename) {
  if (!fs.existsSync(filename)) return;

  for (const rawLine of fs.readFileSync(filename, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const separator = line.indexOf("=");
    if (separator < 1) continue;

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(PROJECT_ROOT, ".env"));

const API_ROOT = "https://api.cron-job.org";

const tools = [
  {
    name: "list_cron_jobs",
    description: "List all cron jobs in the connected cron-job.org account.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_cron_job",
    description: "Get full details for one cron-job.org job.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "integer", minimum: 1 } },
      required: ["jobId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_cron_job_history",
    description: "Get execution history and upcoming predictions for one job.",
    inputSchema: {
      type: "object",
      properties: { jobId: { type: "integer", minimum: 1 } },
      required: ["jobId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "create_cron_job",
    description: "Create a cron-job.org job. The job object follows the cron-job.org DetailedJob schema.",
    inputSchema: {
      type: "object",
      properties: { job: { type: "object", minProperties: 1 } },
      required: ["job"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "update_cron_job",
    description: "Update selected fields of an existing cron-job.org job.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "integer", minimum: 1 },
        job: { type: "object", minProperties: 1 },
      },
      required: ["jobId", "job"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
];

function apiKey() {
  const value = process.env.CRON_JOB_API_KEY?.trim();
  if (!value) throw new Error("Missing CRON_JOB_API_KEY in the project .env file or process environment.");
  return value;
}

async function apiRequest(method, apiPath, body) {
  const response = await fetch(`${API_ROOT}${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { responseText: text };
    }
  }

  if (!response.ok) {
    throw new Error(`cron-job.org API returned HTTP ${response.status}: ${JSON.stringify(data)}`);
  }
  return data;
}

async function callTool(name, args = {}) {
  switch (name) {
    case "list_cron_jobs":
      return apiRequest("GET", "/jobs");
    case "get_cron_job":
      return apiRequest("GET", `/jobs/${args.jobId}`);
    case "get_cron_job_history":
      return apiRequest("GET", `/jobs/${args.jobId}/history`);
    case "create_cron_job":
      return apiRequest("PUT", "/jobs", { job: args.job });
    case "update_cron_job":
      return apiRequest("PATCH", `/jobs/${args.jobId}`, { job: args.job });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(message) {
  if (!("id" in message)) return;

  try {
    let result;
    switch (message.method) {
      case "initialize":
        result = {
          protocolVersion: message.params?.protocolVersion || "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "cron-job-org", version: "1.0.0" },
        };
        break;
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools };
        break;
      case "tools/call": {
        const output = await callTool(message.params?.name, message.params?.arguments);
        result = {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
        break;
      }
      default:
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
        return;
    }
    send({ jsonrpc: "2.0", id: message.id, result });
  } catch (error) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      },
    });
  }
}

const input = readline.createInterface({ input: process.stdin, terminal: false });
input.on("line", (line) => {
  try {
    void handle(JSON.parse(line));
  } catch {
    // Ignore malformed input and keep the MCP process alive.
  }
});
