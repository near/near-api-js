---
"near-api-js": patch
---

Reject scientific notation inputs (such as very small or very large JavaScript numbers like `1e-7` or `1e21`) with a clear error message in `parseNearAmount`, `nearToYocto`, `gigaToGas`, and `teraToGas` instead of mis-splitting on `.`.
