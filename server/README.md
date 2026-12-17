# AgentChat backend

The API module can install its own locked runtime dependency and start without building or installing the frontend.

From the repository root:

- `npm --prefix server ci --ignore-scripts`
- `npm --prefix server test`
- `npm --prefix server start` with the existing authorized local environment configuration.

The backend still imports the independent sibling storage adapter (storage/index.mjs). Retain that directory in the source layout. The modern API entry point does not serve browser assets. Its independent CI stages only the backend source, lockfile and sibling storage adapter outside the checkout, installs the server dependencies there, and tests a disposable in-memory database and normal HTTP message flow. Each successful OS job publishes an `agentchat-backend-<os>` source artifact with the `server/` and `storage/` directories intact. Extract it into an empty directory, then run `npm --prefix server ci --ignore-scripts` followed by `npm --prefix server start` with the existing local configuration. No frontend, runtime data, credentials or node_modules are in the bundle.

To exercise the same bundle locally after changing a backend import, enter a fresh
working directory and invoke the repository's `scripts/stage-backend.mjs` by
absolute path without arguments. It creates `agentchat-backend/` under that
working directory. Then run `npm --prefix agentchat-backend/server ci --ignore-scripts`
and `npm --prefix agentchat-backend/server test`. An in-repo test run cannot
replace this isolated check because it can see files absent from the bundle.

The existing root CI, frontend, storage, protocol, Playwright and Sonar checks remain in place. This is the initial backend package boundary; all backend integration tests, packaged runtime installation without network access and strict unit coverage are subsequent work.
