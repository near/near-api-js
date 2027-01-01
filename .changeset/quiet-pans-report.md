---
"near-api-js": patch
---

Keep the node's RPC error when a request still fails with HTTP 408 or 500 after all retries. `JsonRpcProvider` now throws the matching error, such as `TransactionTimeoutError`, instead of a generic `Timeout error` or `Internal server error`. Replies without a JSON-RPC error body behave as before.
