import test from 'node:test';
import assert from 'node:assert/strict';
import { hostStatus, checkStatus, mayRequestCheck, nextCheckRequestId, readDeviceCheckReceipt, createHostListModel } from '../public/host-model.mjs';

test('device status never conflates registration with verified contact', () => {
  assert.equal(hostStatus('never_seen'), '尚未连接');
  assert.equal(hostStatus('revoked'), '已撤销');
  assert.equal(hostStatus('offline'), '离线');
  assert.equal(hostStatus('unexpected'), '未知');
  for (const s of ['never_seen', 'revoked', 'offline', 'unexpected']) assert.equal(mayRequestCheck(s), false);
  assert.equal(mayRequestCheck('online'), true);
});

test('status check differentiates queuing, host claim, receipt and uncertainty', () => {
  assert.equal(checkStatus('pending'), '等待设备领取');
  assert.equal(checkStatus('claimed'), '已领取，等待回执');
  assert.equal(checkStatus('completed'), '已收到回执');
  assert.equal(checkStatus('uncertain'), '结果待核对');
  assert.equal(checkStatus('expired'), '已过期');
  assert.equal(checkStatus('cancelled'), '已取消');
});

test('unacknowledged requests reuse the same id until success', () => {
  assert.equal(nextCheckRequestId(undefined, () => 'first'), 'first');
  assert.equal(nextCheckRequestId('first', () => { throw new Error('must reuse'); }), 'first');
});

test('unknown check status remains unknown and online host has its explicit label', () => {
  assert.equal(checkStatus('unrecognized'), '未知');
  assert.equal(hostStatus('online'), '在线');
  assert.equal(nextCheckRequestId(null, () => 'new'), 'new');
});

const host = (id, status = 'online') => ({ id, status });
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('older device refresh cannot erase a successful registration or undo a revocation', async () => {
  const model = createHostListModel([host('existing')]);
  const response = deferred();
  const pending = model.refresh(() => response.promise);
  model.add(host('new', 'never_seen'));
  model.replace(host('existing', 'revoked'));
  response.resolve([host('existing')]);
  assert.equal(await pending, false);
  assert.deepEqual(model.list(), [host('new', 'never_seen'), host('existing', 'revoked')]);
});

test('latest device refresh wins and a superseded failure is ignored', async () => {
  const model = createHostListModel([host('existing')]);
  const response = deferred();
  const pending = model.refresh(() => response.promise);
  assert.equal(await model.refresh(async () => [host('existing', 'offline')]), true);
  response.reject(new Error('retired request'));
  assert.equal(await pending, false);
  assert.deepEqual(model.list(), [host('existing', 'offline')]);
  await assert.rejects(model.refresh(async () => { throw new Error('visible failure'); }), /visible failure/);
  assert.deepEqual(model.list(), [host('existing', 'offline')]);
});

test('leaving the device page discards a refresh even if it resolves successfully', async () => {
  const model = createHostListModel([]);
  const response = deferred();
  let current = true;
  const pending = model.refresh(() => response.promise, () => current);
  current = false;
  response.resolve([host('existing')]);
  assert.equal(await pending, false);
  assert.deepEqual(model.list(), []);
});

test('an incomplete device response leaves the current list intact and refresh can retry', async () => {
  const original = [host('existing')];
  const model = createHostListModel(original);
  for (const bad of [undefined, {}, [null], [{id:''}], [{id:'a'},{id:'a'}]]) {
    await assert.rejects(model.refresh(async () => bad), /无法读取设备列表/);
    assert.deepEqual(model.list(), original);
  }
  assert.equal(await model.refresh(async () => []), true);
  assert.deepEqual(model.list(), []);
});

test('only a valid receipt for this device confirms a status request', () => {
  const check = {id:'check-1',hostId:'desk',action:'report_status',status:'pending'};
  assert.equal(readDeviceCheckReceipt({check}, 'desk'), check);
  for (const reply of [{}, {check:{}}, {check:{...check,id:''}}, {check:{...check,hostId:'old'}},
    {check:{...check,action:'other'}}, {check:{...check,status:'unknown'}}]) {
    assert.throws(() => readDeviceCheckReceipt(reply, 'desk'), /未收到有效的检查回执/);
  }
});
