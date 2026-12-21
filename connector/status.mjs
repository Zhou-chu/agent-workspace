import {createHash, randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

import {ConnectorError, createCoordinatorClient, createStatusPoller} from './status-core.mjs';
export {connectorVersion} from './status-core.mjs';

function openJournal(dbPath, binding) {
  if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)), {recursive:true,mode:0o700});
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS connector_state (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        binding TEXT NOT NULL, request_id TEXT, receipt TEXT
      );
    `);
    db.prepare('INSERT OR IGNORE INTO connector_state(singleton,binding) VALUES(1,?)').run(binding);
    if (db.prepare('SELECT binding FROM connector_state WHERE singleton=1').get()?.binding !== binding) {
      throw new ConnectorError('The journal is already bound to another origin or host credential.');
    }
    return db;
  } catch(error) {
    db.close();
    throw error;
  }
}

export function createConnector({baseUrl,token,dbPath=':memory:',fetchImpl=globalThis.fetch,requestTimeoutMs=5000} = {}) {
  const client=createCoordinatorClient({baseUrl,token,fetchImpl,requestTimeoutMs});
  const binding = createHash('sha256').update(client.origin+'\0'+token).digest('hex');
  const db = openJournal(dbPath,binding);
  const get = db.prepare('SELECT request_id,receipt FROM connector_state WHERE singleton=1');
  const begin = db.prepare('UPDATE connector_state SET request_id=? WHERE singleton=1 AND request_id IS NULL');
  const save = db.prepare('UPDATE connector_state SET receipt=? WHERE singleton=1 AND request_id=? AND receipt IS NULL');
  const clear = db.prepare('UPDATE connector_state SET request_id=NULL,receipt=NULL WHERE singleton=1 AND request_id=?');
  const journal = {
    begin: requestId => begin.run(requestId),
    get: () => get.get(),
    save: (receipt,requestId) => save.run(receipt,requestId).changes === 1,
    clear: requestId => clear.run(requestId),
  };
  const tick=createStatusPoller({client,journal,newRequestId:randomUUID,platform:process.platform});
  return {tick,close:()=>db.close()};
}

async function main() {
  const stateDir = process.env.WORKSPACE_CONNECTOR_STATE_DIR;
  if (!stateDir) throw new TypeError('Set WORKSPACE_CONNECTOR_STATE_DIR to a private, persistent directory.');
  const interval = Number(process.env.WORKSPACE_CONNECTOR_POLL_MS ?? 10_000);
  if (!Number.isInteger(interval) || interval < 1000 || interval > 30_000) {
    throw new TypeError('WORKSPACE_CONNECTOR_POLL_MS must range from 1000 to 30000 ms.');
  }
  const ctrl = new AbortController();
  for (const name of ['SIGINT','SIGTERM']) process.once(name,()=>ctrl.abort());
  const c = createConnector({
    baseUrl:process.env.WORKSPACE_CONNECTOR_ORIGIN,
    token:process.env.WORKSPACE_CONNECTOR_TOKEN,
    dbPath:resolve(stateDir,'status.sqlite'),
  });
  try {
    let failures = 0;
    while (!ctrl.signal.aborted) {
      try {
        await c.tick(ctrl.signal);
        failures = 0;
      } catch(error) {
        if (ctrl.signal.aborted) break;
        if (!error.retryable || ++failures >= 5) throw error;
      }
      try { await delay(interval,undefined,{signal:ctrl.signal}); } catch(error) {
        if (!ctrl.signal.aborted) throw error;
      }
    }
  } finally { c.close(); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error=>{
    console.error(error instanceof TypeError || error instanceof ConnectorError ? error.message : 'Host connector stopped; inspect local state setup.');
    process.exitCode = 1;
  });
}
