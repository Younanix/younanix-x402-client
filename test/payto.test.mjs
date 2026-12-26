import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ENDPOINTS,
  checkPayTo,
  createYounanixClient,
  extractPayToOptions,
  guardBeforeSign,
} from "../dist/index.js";

const TARGET_URL = "https://api.example.com/paid-route";
const EVM_PAY_TO = "0xaA63D495e25e490f169235A4BfFCb02D9728E466";
const SOL_PAY_TO = "8HpqfMcPp87kuwxc2zZHyWYt95PBVo1s1y3eEEH5r2AL";
const EVM_ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SOL_ASSET = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function verdict(overrides = {}) {
  return {
    schema_version: 1,
    target_url: TARGET_URL,
    canonical_network: "eip155:8453",
    match_scope: "exact_route",
    baseline_status: "known",
    pay_to_drift: false,
    wallet_swap_warning: {
      level: "none",
      message: "Observed payTo matches the known historical baseline.",
    },
    baseline_summary: {
      observation_count: 4,
      distinct_historical_wallets_count: 1,
      sources: ["live_pay_ledger", "paid_quick_scan"],
      first_seen_at: "2026-12-01T00:00:00Z",
      last_seen_at: "2026-12-24T00:00:00Z",
    },
    baseline_checked_at: "2026-12-26T00:00:00Z",
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function encodePaymentRequired(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

const dualAccepts = {
  x402Version: 2,
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      asset: EVM_ASSET,
      payTo: EVM_PAY_TO,
      amount: "100000",
    },
    {
      scheme: "exact",
      network: "solana:mainnet-beta",
      asset: SOL_ASSET,
      pay_to: SOL_PAY_TO,
      amount: "100000",
    },
  ],
};

describe("ENDPOINTS.payToCheck", () => {
  it("exposes the public payto-check URL", () => {
    assert.equal(
      ENDPOINTS.payToCheck,
      "https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/payto-check",
    );
  });
});

describe("extractPayToOptions", () => {
  it("reads payTo from a decoded 402 accepts array", () => {
    assert.deepEqual(extractPayToOptions(dualAccepts), [
      {
        payTo: EVM_PAY_TO,
        network: "eip155:8453",
        asset: EVM_ASSET,
        scheme: "exact",
      },
      {
        payTo: SOL_PAY_TO,
        network: "solana:mainnet-beta",
        asset: SOL_ASSET,
        scheme: "exact",
      },
    ]);
  });

  it("parses a base64 PAYMENT-REQUIRED header", () => {
    const header = encodePaymentRequired(dualAccepts);
    const options = extractPayToOptions(header);
    assert.equal(options.length, 2);
    assert.equal(options[0].payTo, EVM_PAY_TO);
    assert.equal(options[1].payTo, SOL_PAY_TO);
  });

  it("parses a JSON string 402 body and pay_to field names", () => {
    const options = extractPayToOptions(
      JSON.stringify({
        accepts: [{ pay_to: EVM_PAY_TO, network: "base", asset: EVM_ASSET }],
      }),
    );
    assert.deepEqual(options, [
      { payTo: EVM_PAY_TO, network: "base", asset: EVM_ASSET },
    ]);
  });

  it("unwraps HttpResult-style paymentRequired values", () => {
    const options = extractPayToOptions({
      status: 402,
      paymentRequired: dualAccepts,
      body: { error: "Payment required" },
    });
    assert.equal(options[0].payTo, EVM_PAY_TO);
    assert.equal(options[1].payTo, SOL_PAY_TO);
  });

  it("returns an explicit payTo object as a single option", () => {
    assert.deepEqual(
      extractPayToOptions({ payTo: EVM_PAY_TO, network: "eip155:8453", asset: EVM_ASSET }),
      [{ payTo: EVM_PAY_TO, network: "eip155:8453", asset: EVM_ASSET }],
    );
  });

  it("returns an empty array when no payTo can be recovered", () => {
    assert.deepEqual(extractPayToOptions({ error: "Payment required" }), []);
    assert.deepEqual(extractPayToOptions("not-a-challenge"), []);
    assert.deepEqual(extractPayToOptions(null), []);
  });
});

describe("checkPayTo", () => {
  it("POSTs the verdict request and returns the typed response", async () => {
    const expected = verdict();
    const fetchImpl = mockFetch(async (url, init) => {
      assert.equal(url, ENDPOINTS.payToCheck);
      assert.equal(init.method, "POST");
      assert.equal(JSON.parse(init.body).target_url, TARGET_URL);
      assert.equal(JSON.parse(init.body).observed_pay_to, EVM_PAY_TO);
      assert.equal(JSON.parse(init.body).network, "eip155:8453");
      assert.equal(JSON.parse(init.body).asset, EVM_ASSET);
      assert.equal(JSON.parse(init.body).method, "POST");
      return jsonResponse(expected);
    });

    const result = await checkPayTo(
      {
        target_url: TARGET_URL,
        observed_pay_to: EVM_PAY_TO,
        network: "eip155:8453",
        asset: EVM_ASSET,
        method: "POST",
      },
      { fetch: fetchImpl },
    );

    assert.deepEqual(result, expected);
    assert.equal(fetchImpl.calls.length, 1);
  });

  it("omits optional fields that were not provided", async () => {
    const fetchImpl = mockFetch(async (_url, init) => {
      assert.deepEqual(JSON.parse(init.body), {
        target_url: TARGET_URL,
        observed_pay_to: EVM_PAY_TO,
      });
      return jsonResponse(verdict());
    });

    await checkPayTo(
      { target_url: TARGET_URL, observed_pay_to: EVM_PAY_TO },
      { fetch: fetchImpl },
    );
  });

  it("throws when the endpoint returns a non-OK status", async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse({ message: "Requested function was not found" }, 404),
    );
    await assert.rejects(
      () =>
        checkPayTo(
          { target_url: TARGET_URL, observed_pay_to: EVM_PAY_TO },
          { fetch: fetchImpl },
        ),
      /payto-check failed with HTTP 404/,
    );
  });

  it("throws when the response shape is unexpected", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({ ok: true }));
    await assert.rejects(
      () =>
        checkPayTo(
          { target_url: TARGET_URL, observed_pay_to: EVM_PAY_TO },
          { fetch: fetchImpl },
        ),
      /unexpected response shape/,
    );
  });

  it("throws when required params are missing", async () => {
    await assert.rejects(
      () => checkPayTo({ target_url: "", observed_pay_to: EVM_PAY_TO }),
      /target_url and observed_pay_to/,
    );
  });
});

describe("guardBeforeSign", () => {
  it("returns proceed when the baseline is known and payTo has not drifted", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse(verdict()));
    const result = await guardBeforeSign(dualAccepts, TARGET_URL, {
      fetch: fetchImpl,
      preferredNetwork: "base",
      method: "POST",
    });
    assert.equal(result.decision, "proceed");
    assert.equal(result.checked_option.payTo, EVM_PAY_TO);
    assert.equal(result.pay_to_check.pay_to_drift, false);
    assert.match(result.reason, /matches the known historical baseline/);
  });

  it("returns warn when the baseline is unknown", async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse(
        verdict({
          baseline_status: "unknown",
          pay_to_drift: null,
          match_scope: "none",
          wallet_swap_warning: {
            level: "unknown",
            message: "No historical payTo baseline is available yet.",
          },
        }),
      ),
    );
    const result = await guardBeforeSign(
      { payTo: EVM_PAY_TO, network: "eip155:8453" },
      TARGET_URL,
      { fetch: fetchImpl },
    );
    assert.equal(result.decision, "warn");
    assert.equal(result.pay_to_check.baseline_status, "unknown");
  });

  it("returns warn when pay_to_drift is null", async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse(
        verdict({
          baseline_status: "invalid_input",
          pay_to_drift: null,
          wallet_swap_warning: {
            level: "unknown",
            message: "payTo drift could not be determined.",
          },
        }),
      ),
    );
    const result = await guardBeforeSign(
      encodePaymentRequired(dualAccepts),
      TARGET_URL,
      { fetch: fetchImpl },
    );
    assert.equal(result.decision, "warn");
    assert.equal(result.checked_option.payTo, EVM_PAY_TO);
  });

  it("returns block on drift without throwing", async () => {
    const fetchImpl = mockFetch(async () =>
      jsonResponse(
        verdict({
          pay_to_drift: true,
          wallet_swap_warning: {
            level: "changed",
            message: "Observed payTo differs from the historical wallet.",
          },
        }),
      ),
    );
    const result = await guardBeforeSign(dualAccepts, TARGET_URL, { fetch: fetchImpl });
    assert.equal(result.decision, "block");
    assert.equal(result.pay_to_check.wallet_swap_warning.level, "changed");
    assert.match(result.reason, /differs from the historical wallet/);
  });

  it("selects the Solana option when preferredNetwork is solana", async () => {
    const fetchImpl = mockFetch(async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.observed_pay_to, SOL_PAY_TO);
      assert.equal(body.network, "solana:mainnet-beta");
      assert.equal(body.asset, SOL_ASSET);
      return jsonResponse(
        verdict({
          canonical_network: "solana:mainnet-beta",
        }),
      );
    });

    const result = await guardBeforeSign(dualAccepts, TARGET_URL, {
      fetch: fetchImpl,
      preferredNetwork: "solana",
    });
    assert.equal(result.decision, "proceed");
    assert.equal(result.checked_option.payTo, SOL_PAY_TO);
  });

  it("reads a raw 402 Response, including a base64 PAYMENT-REQUIRED header", async () => {
    const fetchImpl = mockFetch(async (_url, init) => {
      assert.equal(JSON.parse(init.body).observed_pay_to, EVM_PAY_TO);
      return jsonResponse(verdict());
    });
    const challenge = new Response(JSON.stringify({ error: "Payment required" }), {
      status: 402,
      headers: {
        "content-type": "application/json",
        "payment-required": encodePaymentRequired(dualAccepts),
      },
    });

    const result = await guardBeforeSign(challenge, TARGET_URL, { fetch: fetchImpl });
    assert.equal(result.decision, "proceed");
    assert.equal(await challenge.text(), JSON.stringify({ error: "Payment required" }));
  });

  it("throws when the challenge has no payTo option", async () => {
    await assert.rejects(
      () => guardBeforeSign({ error: "Payment required" }, TARGET_URL, { fetch: mockFetch(async () => jsonResponse(verdict())) }),
      /No payTo option found/,
    );
  });

  it("throws when preferredNetwork does not match any option", async () => {
    await assert.rejects(
      () =>
        guardBeforeSign(dualAccepts, TARGET_URL, {
          fetch: mockFetch(async () => jsonResponse(verdict())),
          preferredNetwork: "eip155:1",
        }),
      /preferred network eip155:1/,
    );
  });

  it("throws when payto-check itself fails", async () => {
    const fetchImpl = mockFetch(async () => jsonResponse({ message: "unavailable" }, 503));
    await assert.rejects(
      () => guardBeforeSign(dualAccepts, TARGET_URL, { fetch: fetchImpl }),
      /HTTP 503/,
    );
  });
});

describe("YounanixClient payTo helpers", () => {
  it("uses the client fetch implementation", async () => {
    const fetchImpl = mockFetch(async (url) => {
      assert.equal(url, ENDPOINTS.payToCheck);
      return jsonResponse(verdict());
    });
    const client = createYounanixClient({ fetch: fetchImpl });
    const checked = await client.checkPayTo({
      target_url: TARGET_URL,
      observed_pay_to: EVM_PAY_TO,
    });
    assert.equal(checked.baseline_status, "known");

    const guarded = await client.guardBeforeSign(dualAccepts, TARGET_URL);
    assert.equal(guarded.decision, "proceed");
    assert.equal(fetchImpl.calls.length, 2);
  });

  it("keeps existing client methods available", () => {
    const client = createYounanixClient({
      fetch: async () => jsonResponse({}),
    });
    assert.equal(typeof client.quoteAgentQuery, "function");
    assert.equal(typeof client.agentQuery, "function");
    assert.equal(typeof client.quoteQuickScan, "function");
    assert.equal(typeof client.mcpConfig, "function");
    assert.equal(typeof client.listDirectoryPages, "function");
  });
});
