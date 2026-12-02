---
"near-api-js": patch
---

fix(utils): round `formatNearAmount` correctly when `fracDigits` is 23

The rounding offset was only applied when `NEAR_NOMINATION_EXP - fracDigits - 1 > 0`, so a request for 23 fractional digits skipped rounding entirely and truncated instead. `formatNearAmount('15', 23)` now returns `'0.00000000000000000000002'` rather than `'0.00000000000000000000001'`.
