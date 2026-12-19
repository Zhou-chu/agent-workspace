# AgentChat frontend runtime

Node 24+. The frontend builds and runs independently from the backend source, token, data directory, and database. Build and test it from the repository root:

```sh
npm --prefix frontend ci --ignore-scripts
npm --prefix frontend test
npm --prefix frontend run build
AGENTCHAT_BACKEND_ORIGIN=http://127.0.0.1:4319 npm --prefix frontend start
```

The frontend listens on `127.0.0.1:4320` by default. Set `AGENTCHAT_FRONTEND_HOST` and `AGENTCHAT_FRONTEND_PORT` if needed. The explicitly configured backend must use a different port on loopback (IPv4 or IPv6). Serve both applications through the frontend origin: it serves `dist/` directly and relays `/api` and `/api/*` requests and `/ws` WebSocket upgrades to the fixed backend. Cookies and browser Origin/Host are relayed on those routes only. It neither terminates TLS nor opens remote network access. For TLS reverse proxy deployments configure the backend's `WORKSPACE_PUBLIC_ORIGIN` with the browser-visible HTTPS origin; keep the backend listener private.

The independent Frontend CI job requires tests and a build, then uploads a frontend-only artifact containing `dist/` and `gateway/index.mjs`. Extract them in the same directory and run `node gateway/index.mjs` with the same environment. `GET /healthz` checks only the frontend; use a separate private backend health probe for operational monitoring.

## Frontend-only protocol fixtures

`npm --prefix frontend test` exercises the actual HTTP/reconnect clients against
shared protocol fixtures for session, rooms, populated and empty history, 503,
401 and WebSocket reconnect. The test transport needs no backend or credentials
and rejects unmodelled requests; it is not included in the built artifact. This
is separate from real-browser IM against the integrated backend. It does not
enable or publish a mock preview deployment.

The separate **Frontend browser with protocol fixtures** job starts only the built
frontend and checks visible history, empty state, error recovery, stale login and
WebSocket reconnection using Chromium. Run it locally after building and installing
the `e2e/` Playwright browser: `npm --prefix e2e test -- frontend-mock.spec.mjs`.
The integrated Playwright IM job still exercises `human-im.spec.mjs` against a real
local backend. The mock is not a deployment service or an authentication provider.

## Read-only PR preview

Run `npm run build:preview` inside `frontend/` to generate
`preview-dist/`. The Vercel preview project uses that directory, which contains
the normal UI wired to a read-only in-browser mock with synthetic messages.
No backend, login credentials, real WebSocket, file upload or external network
request is needed. Sending and mutating operations are denied. This does not
replace the protocol-mock tests or real IM acceptance and cannot build for
Vercel's production environment. The production frontend artifact remains
`dist/`, with no mock assets.
