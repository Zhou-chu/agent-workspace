# AgentChat protocol

This package is the machine-readable, versioned slice of the API contract. It covers message send/list/retract, human read cursors, login/session, contacts, workspace room creation and member reads/updates, managed groups, attachment upload/download/HEAD, human task creation/list/state-version, task artifact create/list and UTF-8 downloads, decision creation/list/resolution, Agent identity registration/list/enable, the recipient reminder inbox, owner host inventory, registration, revocation, fixed status-check requests and status history, JSON failures and all five currently emitted realtime notification shapes. It preserves the current routes and cookie/session semantics. It does not yet specify remaining legacy workspace endpoints, device-side status-check processing, or native session bindings; see ../docs/IM-PROTOCOL.md for the current inventory.

- openapi.json: OpenAPI 3.1 HTTP slice; shared references target schemas.json.
- schemas.json: JSON Schema Draft 2020-12 definitions; validated by locked Ajv.
- fixtures.json: synthetic, non-production examples.
- index.mjs: reusable Node test validator, independent of backend and frontend.
- test/: pure protocol validation, including rejected inconsistent cursor, message and event payloads.
- integration/: actual consumer payload and actual loopback backend response/WS contract. Root dependencies are required only for this integration test.

Standalone: `cd protocol && npm ci --ignore-scripts && npm test`.
Cross-module: `npm ci --ignore-scripts && npm --prefix protocol ci --ignore-scripts && node --test protocol/integration/*.test.mjs`.

The compatibility tests pin the verified v0.4 candidate at commit `30cb7dd` (not an actual release). They compare canonical hashes for every existing route parameter set, HTTP operation, shared schema definition, and API-wide setting. Any existing entry removal or alteration fails conservatively, including compatible schema relaxations; additive entries require a version increment. Package and OpenAPI versions must match and use three canonical numeric components (no leading zeroes or suffixes). Do not regenerate the baseline to silence a failure; a deliberately changed interface requires a new reviewed baseline and consumer migration. Protocol CI also compares the baseline with the PR base branch when that file exists, rejecting in-place replacements. A released baseline, explicit reviewed migration process, complete HTTP inventory and route-aware CI selection remain subsequent work. Do not update the fixtures to conceal a provider/consumer mismatch.

Compatibility checks also resolve references from new operations and schema definitions against the checked-in OpenAPI and shared JSON Schema files. Dangling links cannot pass by merely incrementing the version; no external schema is fetched.
