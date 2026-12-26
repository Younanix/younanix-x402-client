/**
 * Thin HTTP and MCP client for the public Younanix endpoints.
 * This package does not sign payments and does not hold wallet keys.
 * Callers pass a payment header produced by their own x402 client.
 */

import {
  checkPayTo,
  guardBeforeSign,
  type GuardBeforeSignOptions,
  type GuardBeforeSignResult,
  type PayToCheckOptions,
  type PayToCheckParams,
  type PayToCheckResponse,
} from "./payto.js";

export const SITE_ORIGIN = "https://www.younanix.com";
export const FUNCTIONS_ORIGIN = "https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1";

export const ENDPOINTS = {
  llmsTxt: `${SITE_ORIGIN}/llms.txt`,
  openApi: `${SITE_ORIGIN}/openapi.json`,
  mcpManifest: `${SITE_ORIGIN}/.well-known/mcp.json`,
  agentManifest: `${SITE_ORIGIN}/.well-known/agent.json`,
  agentCard: `${SITE_ORIGIN}/.well-known/agent-card.json`,
  x402Discovery: `${SITE_ORIGIN}/.well-known/x402`,
  sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  directory: `${SITE_ORIGIN}/directory`,
  benchmarkResults: `${SITE_ORIGIN}/findings/benchmark-results.json`,
  agentQuery: `${FUNCTIONS_ORIGIN}/agent-query`,
  quickScan: `${FUNCTIONS_ORIGIN}/audit-x402/quick`,
  auditVerify: `${FUNCTIONS_ORIGIN}/audit-verify`,
  /** Registry MCP endpoint published at /.well-known/mcp.json (com.younanix/arete). */
  mcpServer: `${FUNCTIONS_ORIGIN}/mcp-server`,
  /** MCP endpoint documented on /for-sellers for request_quick_scan. */
  mcp: `${FUNCTIONS_ORIGIN}/mcp`,
  /** Pre-payment payTo wallet-swap / drift check. Verdict only; does not sign. */
  payToCheck: `${FUNCTIONS_ORIGIN}/payto-check`,
} as const;

export type JsonObject = Record<string, unknown>;

export interface PaymentHeaders {
  /** Standard x402 v2 payment header. */
  paymentSignature?: string;
  /** Alias accepted by the live endpoints alongside PAYMENT-SIGNATURE. */
  xPayment?: string;
  /** Legacy x402 payment headers, still accepted. */
  legacySignature?: string;
  legacyAmount?: string;
  legacyCurrency?: string;
  legacyChain?: "base" | "solana";
  agentId?: string;
  /** Optional x402-claim header used by paid audit routes. */
  claim?: string;
}

export interface HttpResult<T = unknown> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: T;
  /** Decoded PAYMENT-REQUIRED header when the response is HTTP 402. */
  paymentRequired: unknown | null;
}

export interface AgentQueryInput {
  query: string;
  max_lessons?: number;
  channels?: string[];
  messages?: string[];
}

export interface QuickScanInput {
  mode: "url";
  url: string;
  previous_audit_id?: string;
  sample_paid_response?: {
    status: number;
    body: string;
    headers?: Record<string, string>;
    content_type?: string;
    route_url?: string;
    paid_amount_usd?: number;
  };
}

export interface ProvenanceTag {
  audit_id: string;
  stability_score: number;
  signed_at: string;
  hash: string;
}

export interface DirectoryPage {
  slug: string;
  url: string;
}

export interface McpServerConfig {
  mcpServers: {
    younanix: {
      type: "streamable-http";
      url: string;
    };
  };
}

type FetchLike = typeof fetch;

export interface ClientOptions {
  fetch?: FetchLike;
  userAgent?: string;
}

function headerMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function decodePaymentRequired(headers: Headers): unknown | null {
  const raw = headers.get("payment-required");
  if (!raw) return null;
  try {
    const json = globalThis.atob(raw);
    return JSON.parse(json);
  } catch {
    return raw;
  }
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  const type = response.headers.get("content-type") || "";
  if (type.includes("application/json") || text.startsWith("{") || text.startsWith("[")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (type.includes("text/event-stream") || text.includes("data:")) {
    const lines = text.split(/\r?\n/).filter((line) => line.startsWith("data:"));
    const last = lines.at(-1);
    if (last) {
      try {
        return JSON.parse(last.slice(5).trim());
      } catch {
        return text;
      }
    }
  }
  return text;
}

function paymentHeaderRecord(payment?: PaymentHeaders): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!payment) return headers;
  if (payment.paymentSignature) headers["PAYMENT-SIGNATURE"] = payment.paymentSignature;
  if (payment.xPayment) headers["X-PAYMENT"] = payment.xPayment;
  if (payment.legacySignature) headers["x402-signature"] = payment.legacySignature;
  if (payment.legacyAmount) headers["x402-amount"] = payment.legacyAmount;
  if (payment.legacyCurrency) headers["x402-currency"] = payment.legacyCurrency;
  if (payment.legacyChain) headers["x402-chain"] = payment.legacyChain;
  if (payment.agentId) headers["x-agent-id"] = payment.agentId;
  if (payment.claim) headers["x402-claim"] = payment.claim;
  return headers;
}

export class YounanixClient {
  private readonly fetchImpl: FetchLike;
  private readonly userAgent: string;

  constructor(options: ClientOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? "younanix-x402-client/0.1.0";
  }

  private async request<T = unknown>(
    url: string,
    init: RequestInit = {},
  ): Promise<HttpResult<T>> {
    const headers = new Headers(init.headers);
    if (!headers.has("user-agent")) headers.set("user-agent", this.userAgent);
    const response = await this.fetchImpl(url, { ...init, headers, redirect: "follow" });
    const body = (await readBody(response)) as T;
    return {
      status: response.status,
      ok: response.ok,
      headers: headerMap(response.headers),
      body,
      paymentRequired: response.status === 402 ? decodePaymentRequired(response.headers) ?? body : null,
    };
  }

  getLlmsTxt(): Promise<HttpResult<string>> {
    return this.request<string>(ENDPOINTS.llmsTxt);
  }

  getOpenApi(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.openApi);
  }

  getMcpManifest(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.mcpManifest);
  }

  getAgentManifest(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.agentManifest);
  }

  getAgentCard(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.agentCard);
  }

  getX402Discovery(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.x402Discovery);
  }

  getBenchmarkResults(): Promise<HttpResult<JsonObject>> {
    return this.request<JsonObject>(ENDPOINTS.benchmarkResults);
  }

  directoryPageUrl(slug: string): string {
    return `${ENDPOINTS.directory}/${encodeURIComponent(slug)}`;
  }

  /**
   * Lists public directory pages from the sitemap.
   * Directory records are published as HTML pages. There is no public directory JSON API.
   */
  async listDirectoryPages(): Promise<DirectoryPage[]> {
    const result = await this.request<string>(ENDPOINTS.sitemap);
    const xml = typeof result.body === "string" ? result.body : "";
    const pages: DirectoryPage[] = [];
    const seen = new Set<string>();
    for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const loc = match[1];
      const slugMatch = loc.match(/\/directory\/([^/?#]+)\/?$/);
      if (!slugMatch) continue;
      const slug = decodeURIComponent(slugMatch[1]);
      if (seen.has(slug)) continue;
      seen.add(slug);
      pages.push({ slug, url: this.directoryPageUrl(slug) });
    }
    return pages;
  }

  /** Unpaid POST. Returns the HTTP 402 payment challenge. Does not pay. */
  quoteAgentQuery(input: AgentQueryInput): Promise<HttpResult> {
    return this.postJson(ENDPOINTS.agentQuery, input);
  }

  agentQuery(input: AgentQueryInput, payment?: PaymentHeaders): Promise<HttpResult> {
    return this.postJson(ENDPOINTS.agentQuery, input, payment);
  }

  /** Unpaid POST. Returns the HTTP 402 payment challenge. Does not pay. */
  quoteQuickScan(input: QuickScanInput): Promise<HttpResult> {
    return this.postJson(ENDPOINTS.quickScan, input);
  }

  quickScan(input: QuickScanInput, payment?: PaymentHeaders): Promise<HttpResult> {
    return this.postJson(ENDPOINTS.quickScan, input, payment);
  }

  verifyAuditProvenance(tag: ProvenanceTag): Promise<HttpResult> {
    return this.postJson(ENDPOINTS.auditVerify, tag);
  }

  mcpConfig(endpoint: "registry" | "quickScan" = "registry"): McpServerConfig {
    return {
      mcpServers: {
        younanix: {
          type: "streamable-http",
          url: endpoint === "quickScan" ? ENDPOINTS.mcp : ENDPOINTS.mcpServer,
        },
      },
    };
  }

  listMcpTools(endpoint: "registry" | "quickScan" = "registry"): Promise<HttpResult> {
    return this.mcpRpc(endpoint, "tools/list", {});
  }

  callMcpTool(
    name: string,
    args: JsonObject = {},
    endpoint: "registry" | "quickScan" = "registry",
  ): Promise<HttpResult> {
    return this.mcpRpc(endpoint, "tools/call", { name, arguments: args });
  }

  /** Verdict-only payTo baseline check. Does not sign or hold wallet keys. */
  checkPayTo(
    params: PayToCheckParams,
    options: PayToCheckOptions = {},
  ): Promise<PayToCheckResponse> {
    return checkPayTo(params, {
      fetch: options.fetch ?? this.fetchImpl,
      userAgent: options.userAgent ?? this.userAgent,
      signal: options.signal,
    });
  }

  /**
   * Pre-payment payTo drift guard. Returns proceed / warn / block.
   * Drift verdicts never throw. Does not sign or hold wallet keys.
   */
  guardBeforeSign(
    challenge: unknown,
    targetUrl: string,
    options: GuardBeforeSignOptions = {},
  ): Promise<GuardBeforeSignResult> {
    return guardBeforeSign(challenge, targetUrl, {
      ...options,
      fetch: options.fetch ?? this.fetchImpl,
      userAgent: options.userAgent ?? this.userAgent,
    });
  }

  /** Returns payment instructions for Quick Scan. This MCP tool does not sign or pay. */
  requestQuickScanInstructions(input: {
    url: string;
    previous_audit_id?: string;
  }): Promise<HttpResult> {
    return this.callMcpTool(
      "request_quick_scan",
      { mode: "url", url: input.url, ...(input.previous_audit_id ? { previous_audit_id: input.previous_audit_id } : {}) },
      "quickScan",
    );
  }

  private postJson(url: string, body: unknown, payment?: PaymentHeaders): Promise<HttpResult> {
    return this.request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        ...paymentHeaderRecord(payment),
      },
      body: JSON.stringify(body),
    });
  }

  private mcpRpc(
    endpoint: "registry" | "quickScan",
    method: string,
    params: JsonObject,
  ): Promise<HttpResult> {
    const url = endpoint === "quickScan" ? ENDPOINTS.mcp : ENDPOINTS.mcpServer;
    return this.request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }
}

export function createYounanixClient(options?: ClientOptions): YounanixClient {
  return new YounanixClient(options);
}

export {
  extractPayToOptions,
  checkPayTo,
  guardBeforeSign,
} from "./payto.js";
export type {
  PayToOption,
  PayToCheckParams,
  PayToCheckOptions,
  PayToCheckResponse,
  GuardBeforeSignOptions,
  GuardBeforeSignResult,
} from "./payto.js";
