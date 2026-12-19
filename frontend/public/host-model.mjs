const hostLabels = new Map([
  ['never_seen', '尚未连接'], ['online', '在线'], ['offline', '离线'], ['revoked', '已撤销'],
]);
const checkLabels = new Map([
  ['pending', '等待设备领取'], ['claimed', '已领取，等待回执'], ['completed', '已收到回执'],
  ['uncertain', '结果待核对'], ['expired', '已过期'], ['cancelled', '已取消'],
]);

export const hostStatus = value => hostLabels.get(value) ?? '未知';
export const checkStatus = value => checkLabels.get(value) ?? '未知';
export const mayRequestCheck = value => value === 'online';
export const nextCheckRequestId = (unacknowledged, create) => unacknowledged ?? create();

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const matchesDeviceCheck = (check, hostId) => check && check.hostId === hostId &&
  check.action === 'report_status' && nonempty(check.id) && checkLabels.has(check.status);

export function readDeviceCheckReceipt(response, hostId) {
  const check = response?.check;
  if (!matchesDeviceCheck(check, hostId)) {
    throw new Error('未收到有效的检查回执。');
  }
  return check;
}

export function readDeviceCheckHistory(response, hostId) {
  const checks = response?.checks;
  if (!Array.isArray(checks) || checks.length > 100) throw new Error('检查记录格式无效。');
  const seen = new Set();
  for (const row of checks) {
    if (!matchesDeviceCheck(row, hostId) || seen.has(row.id) ||
        !nonempty(row.createdAt) || !Number.isFinite(Date.parse(row.createdAt))) {
      throw new Error('检查记录格式无效。');
    }
    if (row.status === 'completed'
      ? !nonempty(row.result?.platform) || !nonempty(row.result?.connectorVersion)
      : row.result !== null) {
      throw new Error('检查记录格式无效。');
    }
    seen.add(row.id);
  }
  return checks;
}

export function createDeviceCheckHistoryLoader(hostId) {
  let generation = 0;
  return {
    invalidate() { generation++; },
    async refresh(load, isActive = () => true) {
      if (!isActive()) return undefined;
      const ticket = ++generation;
      const current = () => ticket === generation && isActive();
      try {
        const response = await load();
        if (current()) return readDeviceCheckHistory(response, hostId);
      } catch (error) {
        if (current()) throw error;
      }
      return undefined;
    },
  };
}

export function createDeviceCheckRequests(createId) {
  const awaitingReceipt = new Map();
  return {
    async submit(hostId, post) {
      const requestId = nextCheckRequestId(awaitingReceipt.get(hostId), createId);
      awaitingReceipt.set(hostId, requestId);
      try {
        const check = readDeviceCheckReceipt(await post(requestId), hostId);
        awaitingReceipt.delete(hostId);
        return check;
      } catch (error) {
        if (error.status && error.status < 500) awaitingReceipt.delete(hostId);
        throw error;
      }
    },
  };
}

export function createHostListModel(initial) {
  let hosts = initial;
  let revision = 0;
  return {
    list: () => hosts,
    add(host) {
      revision++;
      hosts = [host, ...hosts.filter(item => item.id !== host.id)];
    },
    replace(host) {
      revision++;
      hosts = hosts.map(item => item.id === host.id ? host : item);
    },
    async refresh(load, isActive = () => true) {
      const ticket = ++revision;
      const current = () => ticket === revision && isActive();
      let next;
      try {
        next = await load();
      } catch (error) {
        if (!current()) return false;
        throw error;
      }
      if (!current()) return false;
      const ids = new Set();
      if (!Array.isArray(next) || next.some(item => {
        if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)) return true;
        ids.add(item.id);
        return false;
      })) throw new Error('无法读取设备列表。');
      hosts = next;
      return true;
    },
  };
}
