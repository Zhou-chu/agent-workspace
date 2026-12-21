export const connectorVersion = '0.1.0';
const supportedPlatforms = new Set(['win32','darwin','linux','freebsd','openbsd','android','aix','sunos']);
const stableId = /^[A-Za-z0-9_-]{1,100}$/;
const maxResponseBytes = 64 * 1024;

function normalizeOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new TypeError('Use an absolute HTTPS or loopback HTTP origin.'); }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (typeof value !== 'string' || !/^(?:https|http):\/\//.test(value) ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      value.includes('?') || value.includes('#') || value.includes('\\')) {
    throw new TypeError('Use an absolute HTTPS or loopback HTTP origin without credentials, path, query or fragment.');
  }
  return url.origin;
}

export class ConnectorError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

async function boundedJson(response) {
  if (!response.body) throw new ConnectorError('Coordinator returned an empty response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, text = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) {
        await reader.cancel();
        throw new ConnectorError('Coordinator response exceeds the size limit.');
      }
      text += decoder.decode(value, {stream:true});
    }
    const value = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error();
    return value;
  } catch(error) {
    if (error instanceof ConnectorError) throw error;
    throw new ConnectorError('Coordinator returned an unreadable response.', true);
  } finally { reader.releaseLock(); }
}

// Keep the three coordinator operations explicit. Callers cannot select an arbitrary destination.
export function createCoordinatorClient({baseUrl,token,fetchImpl,requestTimeoutMs}) {
  const origin = normalizeOrigin(baseUrl);
  if (typeof token !== 'string' || !/^aw_host_[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new TypeError('A dedicated host token is required.');
  }
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 30_000) {
    throw new TypeError('Request timeout must range from 1 to 30000 ms.');
  }
  async function post(path,body,signal) {
    let response;
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    try {
      response = await fetchImpl(new URL(path,origin).href, {
        method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(body),
      });
    } catch {
      throw new ConnectorError('Coordinator transport interrupted.', true);
    }
    if (!response.ok || (response.url && new URL(response.url).origin !== origin)) {
      await response.body?.cancel();
      throw new ConnectorError(
        `Coordinator rejected the host request (HTTP ${response.status}).`,
        [408,429,502,503,504].includes(response.status),
      );
    }
    return boundedJson(response);
  }

  return {
    origin,
    heartbeat: signal => post('/api/host/heartbeat',{},signal),
    claim: (requestId,signal) => post('/api/host/status-checks/claim',{requestId},signal),
    ack: (receipt,signal) => post('/api/host/status-checks/'+encodeURIComponent(receipt.id)+'/ack',
      {receiptId:receipt.receiptId,result:receipt.result},signal),
  };
}

// Journal access is injected; only a stored receipt can be acknowledged.
export function createStatusPoller({client,journal,newRequestId,platform}) {
  let running = false;

  async function acknowledge(requestId, receipt, signal) {
    const {check} = await client.ack(receipt,signal);
    if (check?.id !== receipt.id || check.status !== 'completed') {
      throw new ConnectorError('Coordinator did not confirm this exact receipt.');
    }
    journal.clear(requestId);
    return 'completed';
  }

  async function tick(signal) {
    if (running) throw new ConnectorError('Only one poll may be running per connector.');
    running = true;
    try {
      const {host} = await client.heartbeat(signal);
      if (typeof host?.id !== 'string') throw new ConnectorError('Coordinator did not identify the authenticated host.');
      journal.begin(newRequestId());
      const state = journal.get();
      if (state.receipt) return await acknowledge(state.request_id,JSON.parse(state.receipt),signal);

      const {check} = await client.claim(state.request_id,signal);
      if (check === null) {
        journal.clear(state.request_id);
        return 'idle';
      }
      if (check?.action !== 'report_status' || !stableId.test(check.id ?? '') ||
          !stableId.test(check.receiptId ?? '') || check.hostId !== host.id ||
          !['claimed','uncertain','completed'].includes(check.status)) {
        throw new ConnectorError('Coordinator returned an unsupported host status check.');
      }
      if (check.status === 'completed') {
        journal.clear(state.request_id);
        return 'completed';
      }
      const reportedPlatform = supportedPlatforms.has(platform) ? platform : 'other';
      const receipt = {id:check.id,receiptId:check.receiptId,result:{platform:reportedPlatform,connectorVersion}};
      if (!journal.save(JSON.stringify(receipt),state.request_id)) {
        throw new ConnectorError('The host journal changed while polling; use one connector per journal.');
      }
      return await acknowledge(state.request_id,receipt,signal);
    } finally { running = false; }
  }

  return tick;
}
