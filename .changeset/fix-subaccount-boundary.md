---
"near-api-js": patch
---

Require a leading dot boundary when matching sub-account IDs in `Account.createAccount` and `Account.createSubAccount`, preventing unrelated top-level accounts whose names share a suffix with the parent account from being treated as sub-accounts.
