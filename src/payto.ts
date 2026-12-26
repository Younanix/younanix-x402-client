/**
 * Pre-payment payTo wallet-swap / drift helpers.
 * These functions only read public verification data. They never hold keys or sign payments.
 */

type FetchLike = typeof fetch;

/** Public verdict-only payTo baseline check. Kept in sync with ENDPOINTS.payToCheck. */
export const PAYTO_CHECK_ENDPOINT =
  "https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/payto-check";

export interface PayToOption {
  payTo: string;
  network?: string;
  asset?: string;
  scheme?: string;
}

export interface PayToCheckParams {
  target_url: string;
  observed_pay_to: string;
  network?: string;
  asset?: string;
  method?: string;
}

export interface PayToCheckOptions {
  fetch?: FetchLike;
  userAgent?: string;
  signal?: AbortSignal;
}

export interface PayToCheckResponse {
  schema_version: number;
  target_url: string;
  canonical_network: string | null;
  match_scope: "exact_route" | "origin" | "none";
  baseline_status: "known" | "unknown" | "invalid_input";
  pay_to_drift: boolean | null;
  wallet_swap_warning: {
    level: "none" | "changed" | "unknown";
    message: string;
  };
  baseline_summary: {
    observation_count: number;
    distinct_historical_wallets_count: number;
    sources: Array<"live_pay_ledger" | "paid_quick_scan">;
    first_seen_at: string | null;
    last_seen_at: string | null;
  };
  baseline_checked_at: string;
}

export interface GuardBeforeSignOptions extends PayToCheckOptions {
  /** Prefer this network when the challenge lists more than one payTo option. */
  preferredNetwork?: string;
  /** Optional HTTP method forwarded to payto-check. */
  method?: string;
}

export interface GuardBeforeSignResult {
  decision: "block" | "warn" | "proceed";
  pay_to_check: PayToCheckResponse;
  checked_option: {
    payTo: string;
    network?: string;
    asset?: string;
  };
  reason: string;
}

const DEFAULT_USER_AGENT = "younanix-x402-client/0.1.0";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isResponse(value: unknown): value is Response {
  return typeof Response !== "undefined" && value instanceof Response;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function tryParseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function decodeBase64(raw: string): string | undefined {
  const compact = raw.trim().replace(/\s+/g, "");
  if (!compact) return undefined;
  const padded = compact.length % 4 === 0 ? compact : compact + "=".repeat(4 - (compact.length % 4));
  const normalized = padded.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return globalThis.atob(normalized);
  } catch {
    return undefined;
  }
}

function decodePaymentRequiredValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return tryParseJson(trimmed) ?? value;
  }
  const decoded = decodeBase64(trimmed);
  if (decoded == null) return value;
  return tryParseJson(decoded) ?? decoded;
}

function readPayTo(entry: Record<string, unknown>): string | undefined {
  return asNonEmptyString(entry.payTo) ?? asNonEmptyString(entry.pay_to);
}

function optionFromEntry(entry: unknown): PayToOption | null {
  if (!isRecord(entry)) return null;
  const payTo = readPayTo(entry);
  if (!payTo) return null;
  const option: PayToOption = { payTo };
  const network = asNonEmptyString(entry.network);
  const asset = asNonEmptyString(entry.asset);
  const scheme = asNonEmptyString(entry.scheme);
  if (network) option.network = network;
  if (asset) option.asset = asset;
  if (scheme) option.scheme = scheme;
  return option;
}

function collectAccepts(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return null;
  if (Array.isArray(value.accepts)) return value.accepts;
  return null;
}

function unwrapPaymentRequired(value: unknown): unknown {
  const decoded = decodePaymentRequiredValue(value);
  if (!isRecord(decoded)) return decoded;

  if (decoded.paymentRequired != null) {
    return unwrapPaymentRequired(decoded.paymentRequired);
  }
  if (decoded.payment_required != null) {
    return unwrapPaymentRequired(decoded.payment_required);
  }
  if (isRecord(decoded.body) && (Array.isArray(decoded.body.accepts) || readPayTo(decoded.body))) {
    return decoded.body;
  }
  if (typeof decoded.body === "string") {
    const body = decodePaymentRequiredValue(decoded.body);
    if (collectAccepts(body) || (isRecord(body) && readPayTo(body))) return body;
  }
  return decoded;
}

/**
 * Extracts candidate payTo options from a decoded or base64-encoded x402
 * PAYMENT-REQUIRED header or 402 JSON body. Supports `payTo` and `pay_to`.
 */
export function extractPayToOptions(paymentRequired: unknown): PayToOption[] {
  const decoded = unwrapPaymentRequired(paymentRequired);
  const accepts = collectAccepts(decoded);
  if (accepts) {
    const options: PayToOption[] = [];
    for (const entry of accepts) {
      const option = optionFromEntry(entry);
      if (option) options.push(option);
    }
    return options;
  }

  const single = optionFromEntry(decoded);
  return single ? [single] : [];
}

function normalizeNetwork(network: string): string {
  const value = network.trim().toLowerCase();
  if (
    value === "base" ||
    value === "base-mainnet" ||
    value === "base_mainnet" ||
    value === "eip155:8453"
  ) {
    return "eip155:8453";
  }
  if (value === "solana" || value.startsWith("solana:") || value.startsWith("solana-")) {
    return "solana";
  }
  return value;
}

function networksMatch(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  return normalizeNetwork(left) === normalizeNetwork(right);
}

function selectPayToOption(options: PayToOption[], preferredNetwork?: string): PayToOption {
  if (options.length === 0) {
    throw new Error("No payTo option found in the payment challenge.");
  }
  if (!preferredNetwork) return options[0];
  const match = options.find((option) => networksMatch(option.network, preferredNetwork));
  if (!match) {
    throw new Error(`No payTo option found for preferred network ${preferredNetwork}.`);
  }
  return match;
}

function isPayToCheckResponse(value: unknown): value is PayToCheckResponse {
  if (!isRecord(value)) return false;
  if (typeof value.schema_version !== "number") return false;
  if (typeof value.target_url !== "string") return false;
  if (!(value.canonical_network === null || typeof value.canonical_network === "string")) return false;
  if (value.match_scope !== "exact_route" && value.match_scope !== "origin" && value.match_scope !== "none") {
    return false;
  }
  if (
    value.baseline_status !== "known" &&
    value.baseline_status !== "unknown" &&
    value.baseline_status !== "invalid_input"
  ) {
    return false;
  }
  if (!(value.pay_to_drift === true || value.pay_to_drift === false || value.pay_to_drift === null)) {
    return false;
  }
  if (!isRecord(value.wallet_swap_warning)) return false;
  if (
    value.wallet_swap_warning.level !== "none" &&
    value.wallet_swap_warning.level !== "changed" &&
    value.wallet_swap_warning.level !== "unknown"
  ) {
    return false;
  }
  if (typeof value.wallet_swap_warning.message !== "string") return false;
  if (!isRecord(value.baseline_summary)) return false;
  if (typeof value.baseline_summary.observation_count !== "number") return false;
  if (typeof value.baseline_summary.distinct_historical_wallets_count !== "number") return false;
  if (!Array.isArray(value.baseline_summary.sources)) return false;
  if (
    !(
      value.baseline_summary.first_seen_at === null ||
      typeof value.baseline_summary.first_seen_at === "string"
    )
  ) {
    return false;
  }
  if (
    !(
      value.baseline_summary.last_seen_at === null ||
      typeof value.baseline_summary.last_seen_at === "string"
    )
  ) {
    return false;
  }
  return typeof value.baseline_checked_at === "string";
}

function requestBody(params: PayToCheckParams): Record<string, string> {
  const body: Record<string, string> = {
    target_url: params.target_url,
    observed_pay_to: params.observed_pay_to,
  };
  if (params.network) body.network = params.network;
  if (params.asset) body.asset = params.asset;
  if (params.method) body.method = params.method;
  return body;
}

/**
 * Calls the public payto-check endpoint and returns the verdict-only baseline comparison.
 * Does not sign payments or hold wallet keys.
 */
export async function checkPayTo(
  params: PayToCheckParams,
  options: PayToCheckOptions = {},
): Promise<PayToCheckResponse> {
  if (!asNonEmptyString(params.target_url) || !asNonEmptyString(params.observed_pay_to)) {
    throw new Error("checkPayTo requires target_url and observed_pay_to.");
  }

  const fetchImpl = options.fetch ?? fetch;
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json",
    "user-agent": options.userAgent ?? DEFAULT_USER_AGENT,
  });

  const response = await fetchImpl(PAYTO_CHECK_ENDPOINT, {
    method: "POST",
    headers,
    body: JSON.stringify(requestBody(params)),
    signal: options.signal,
  });

  const text = await response.text();
  const parsed = text ? tryParseJson(text) : null;
  if (!response.ok) {
    const detail =
      isRecord(parsed) && typeof parsed.message === "string"
        ? parsed.message
        : text || response.statusText;
    throw new Error(`payto-check failed with HTTP ${response.status}: ${detail}`);
  }
  if (!isPayToCheckResponse(parsed)) {
    throw new Error("payto-check returned an unexpected response shape.");
  }
  return parsed;
}

async function readResponseChallenge(response: Response): Promise<unknown> {
  const cloned = response.clone();
  const header = cloned.headers.get("payment-required");
  if (header) return header;
  const text = await cloned.text();
  if (!text) return null;
  return tryParseJson(text) ?? text;
}

async function resolveChallenge(challenge: unknown): Promise<unknown> {
  if (isResponse(challenge)) return readResponseChallenge(challenge);
  return challenge;
}

function decisionFromVerdict(verdict: PayToCheckResponse): GuardBeforeSignResult["decision"] {
  if (verdict.pay_to_drift === true) return "block";
  if (verdict.baseline_status === "unknown" || verdict.pay_to_drift === null) return "warn";
  if (verdict.baseline_status === "known" && verdict.pay_to_drift === false) return "proceed";
  return "warn";
}

function reasonFromVerdict(
  decision: GuardBeforeSignResult["decision"],
  verdict: PayToCheckResponse,
): string {
  if (verdict.wallet_swap_warning.message) return verdict.wallet_swap_warning.message;
  if (decision === "block") {
    return "payTo drift detected: the observed wallet does not match the historical baseline.";
  }
  if (decision === "warn") {
    return "No confirmed payTo baseline is available for this challenge.";
  }
  return "Observed payTo matches the known historical baseline.";
}

/**
 * Pre-payment guard. Extracts the candidate payTo, checks it against the public
 * baseline, and returns a structured decision. Drift verdicts never throw.
 */
export async function guardBeforeSign(
  challenge: unknown,
  targetUrl: string,
  options: GuardBeforeSignOptions = {},
): Promise<GuardBeforeSignResult> {
  if (!asNonEmptyString(targetUrl)) {
    throw new Error("guardBeforeSign requires a targetUrl.");
  }

  const resolved = await resolveChallenge(challenge);
  const extracted = extractPayToOptions(resolved);
  const selected = selectPayToOption(extracted, options.preferredNetwork);
  const checked_option = {
    payTo: selected.payTo,
    ...(selected.network ? { network: selected.network } : {}),
    ...(selected.asset ? { asset: selected.asset } : {}),
  };

  const pay_to_check = await checkPayTo(
    {
      target_url: targetUrl,
      observed_pay_to: selected.payTo,
      ...(selected.network ? { network: selected.network } : {}),
      ...(selected.asset ? { asset: selected.asset } : {}),
      ...(options.method ? { method: options.method } : {}),
    },
    options,
  );

  const decision = decisionFromVerdict(pay_to_check);
  return {
    decision,
    pay_to_check,
    checked_option,
    reason: reasonFromVerdict(decision, pay_to_check),
  };
}
