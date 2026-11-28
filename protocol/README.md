# AgentChat protocol

This package is the machine-readable, versioned slice of the API contract. It covers message send/list/retract, human read cursors, login/session, contacts, managed groups, attachment upload/download/HEAD, human task creation/list/state-version and decision creation/list/resolution, JSON failures and all five currently emitted realtime notification shapes. It preserves the current routes and cookie/session semantics. It does not yet specify remaining legacy workspace, artifact or agent endpoints; see ../docs/IM-PROTOCOL.md for the current inventory.

- openapi.json: OpenAPI 3.1 HTTP slice; shared references target schemas.json.
- schemas.json: JSON Schema Draft 2020-12 definitions; validated by locked Ajv.
- fixtures.json: synthetic, non-production examples.
- index.mjs: reusable Node test validator, independent of backend and frontend.
- test/: pure protocol validation, including rejected inconsistent cursor, message and event payloads.
- integration/: actual consumer payload and actual loopback backend response/WS contract. Root dependencies are required only for this integration test.

Standalone: `cd protocol && npm ci --ignore-scripts && npm test`.
Cross-module: `npm ci --ignore-scripts && npm --prefix protocol ci --ignore-scripts && node --test protocol/integration/*.test.mjs`.

Compatibility checks for changes against a released baseline, complete HTTP inventory, frontend mock and route-aware CI selection are subsequent increments, not claimed by this slice. Do not update the fixtures to conceal a provider/consumer mismatch.
