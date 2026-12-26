# younanix-x402-client

Thin HTTP and MCP client for the public Younanix endpoints.

Younanix provides x402 Semantic Quality and Usable Response Verification: independent post-settlement verification of real paid x402 API calls on Base Mainnet. We check whether a settled payment returned a usable response.

This package only calls public endpoints. It does not sign payments and it does not hold wallet keys. When a paid call is required, pass a payment header created by your own x402 client.

## Install

```bash
npm install younanix-x402-client
```

## Public endpoints

| Surface | URL |
| --- | --- |
| Site | https://www.younanix.com |
| Agent docs | https://www.younanix.com/llms.txt |
| OpenAPI | https://www.younanix.com/openapi.json |
| x402 discovery | https://www.younanix.com/.well-known/x402 |
| MCP manifest | https://www.younanix.com/.well-known/mcp.json |
| Benchmark JSON | https://www.younanix.com/findings/benchmark-results.json |
| Verified directory | https://www.younanix.com/directory |
| agent-query | https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/agent-query |
| Quick Scan | https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/audit-x402/quick |
| MCP registry server | https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/mcp-server |
| MCP Quick Scan instructions | https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/mcp |
| payto-check | https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/payto-check |

The verified directory is published as HTML pages under `/directory/:slug`. This client lists those pages from the sitemap. There is no public directory JSON API.

## Usage

```ts
import { createYounanixClient } from "younanix-x402-client";

const client = createYounanixClient();

const benchmark = await client.getBenchmarkResults();
const pages = await client.listDirectoryPages();

// Unpaid request. The response is HTTP 402 with the payment challenge.
const quote = await client.quoteAgentQuery({ query: "How to fix N+1 query problems?" });

// Paid retry. paymentSignature comes from your own x402 client.
const paid = await client.agentQuery(
  { query: "How to fix N+1 query problems?" },
  { paymentSignature: process.env.X402_PAYMENT_SIGNATURE },
);

const scanQuote = await client.quoteQuickScan({
  mode: "url",
  url: "https://api.example.com/paid-route",
});

const instructions = await client.requestQuickScanInstructions({
  url: "https://api.example.com/paid-route",
});
```

## Check payTo before signing

`guardBeforeSign` is a read-only pre-payment check. It extracts the candidate `payTo` from a 402 challenge and asks the public `payto-check` endpoint whether that wallet matches the historical baseline. It does not sign payments and it does not hold wallet keys.

```ts
import { createYounanixClient, guardBeforeSign } from "younanix-x402-client";

const client = createYounanixClient();
const quote = await client.quoteAgentQuery({ query: "How to fix N+1 query problems?" });

const guard = await guardBeforeSign(
  quote.paymentRequired ?? quote.body,
  "https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/agent-query",
  { preferredNetwork: "eip155:8453", method: "POST" },
);

if (guard.decision === "block") {
  throw new Error(guard.reason);
}
if (guard.decision === "warn") {
  console.warn(guard.reason);
}

// Sign with your own x402 client only after this check.
```

`decision` is `"block"` when `pay_to_drift` is true, `"warn"` when there is no historical baseline yet, and `"proceed"` when the baseline is known and the observed wallet matches. Drift verdicts return a structured result and do not throw.

## MCP configuration

Registry server (`com.younanix/arete`):

```json
{
  "mcpServers": {
    "younanix": {
      "type": "streamable-http",
      "url": "https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/mcp-server"
    }
  }
}
```

Quick Scan instructions are exposed by `request_quick_scan` on:

```text
https://bbuaschzvigwmoxekmoo.supabase.co/functions/v1/mcp
```

That tool returns payment instructions. It does not sign, pay, or run the scan.

## Payment headers

Live paid routes accept standard x402 on Base through `PAYMENT-SIGNATURE` or `X-PAYMENT`. Legacy `x402-signature`, `x402-amount`, `x402-currency`, and `x402-chain` headers are still accepted. Paid audit routes can also take `x402-claim`.

Published prices:

- agent-query: 0.10 USDC
- Quick Scan: 2.99 USDC

## Public benchmark

Across 485 paid attempts on Base Mainnet, 436 settled and returned a usable response. 4 were served without debiting. 31 failed before settlement. 14 settled and returned nothing usable. 9.3% did not complete. 3.1% of 450 settled payments returned nothing usable.

Details: https://www.younanix.com/findings/benchmark

## License

MIT
