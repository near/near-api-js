---
'near-api-js': major
---

`nearToYocto` and native and fungible token `toUnits` now reject commas rather than interpreting them differently. Pass ungrouped decimal strings (for example, `"1234.56"`) and use `yoctoToNear` for ungrouped NEAR output that can be passed back to `nearToYocto`. The gas conversion helpers and deprecated `parseNearAmount` retain their existing comma handling.
