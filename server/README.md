# AgentChat backend

The API module can install its own locked runtime dependency and start without building or installing the frontend.

From the repository root:

- `npm --prefix server ci --ignore-scripts`
- `npm --prefix server test`
- `npm --prefix server start` with the existing authorized local environment configuration.

The backend still imports the independent sibling storage adapter (storage/index.mjs). Retain that directory in the source layout. The modern API entry point does not serve browser assets. Its independent CI installs only server dependencies, then tests a disposable in-memory database and normal HTTP message flow.

The existing root CI, frontend, storage, protocol, Playwright and Sonar checks remain in place. This is the initial backend package boundary; all backend integration tests, separately packaged deployment artifacts and strict unit coverage are subsequent work.
