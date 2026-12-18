import test from 'node:test';
import assert from 'node:assert/strict';
import { hostStatus, checkStatus, mayRequestCheck, nextCheckRequestId, readDeviceCheckReceipt, readDeviceCheckHistory, createDeviceCheckHistoryLoader, createDeviceCheckRequests, createHostListModel } from '../public/host-model.mjs';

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

test('a device check retries uncertain writes and releases only its confirmed request', async () => {
  let sequence = 0;
  const requests = createDeviceCheckRequests(() => String(++sequence));
  const sent = [];
  const submit = (hostId, result) => requests.submit(hostId, async id => {
    sent.push([hostId,id]);
    if (result instanceof Error) throw result;
    return result;
  });
  const receipt = hostId => ({check:{id:'check-'+hostId,hostId,action:'report_status',status:'pending'}});
  await assert.rejects(submit('one',new Error('network disconnected')), /network disconnected/);
  await assert.rejects(submit('one',receipt('other')), /有效的检查回执/);
  await assert.rejects(submit('one',Object.assign(new Error('gateway'),{status:502})), /gateway/);
  assert.deepEqual(await submit('other',receipt('other')),receipt('other').check);
  assert.deepEqual(await submit('one',receipt('one')),receipt('one').check);
  await submit('one',receipt('one'));
  assert.deepEqual(sent,[['one','1'],['one','1'],['one','1'],['other','2'],['one','1'],['one','3']]);
});

test('a definitive device check rejection permits a fresh request', async () => {
  let sequence = 0;
  const requests = createDeviceCheckRequests(() => String(++sequence));
  await assert.rejects(requests.submit('device',async id => {
    assert.equal(id,'1');
    throw Object.assign(new Error('device offline'),{status:409});
  }), /device offline/);
  await requests.submit('device',async id => {
    assert.equal(id,'2');
    return {check:{id:'check',hostId:'device',action:'report_status',status:'pending'}};
  });
});

test('device history accepts a verified empty list or complete receipts for this device', () => {
  const row = {id:'check',hostId:'device',action:'report_status',status:'pending',
    createdAt:'2026-01-01T00:00:00.000Z',result:null};
  const completed = {...row,id:'result',status:'completed',result:{platform:'linux',connectorVersion:'1.0.0'}};
  assert.deepEqual(readDeviceCheckHistory({checks:[]},'device'),[]);
  assert.deepEqual(readDeviceCheckHistory({checks:[row,completed]},'device'),[row,completed]);
  for (const response of [
    {}, {checks:[{}]}, {checks:[row,row]}, {checks:[{...row,hostId:'other'}]},
    {checks:[{...row,createdAt:'invalid'}]}, {checks:[{...row,result:completed.result}]},
    {checks:[{...completed,result:null}]}, {checks:new Array(101).fill(row)},
  ]) assert.throws(() => readDeviceCheckHistory(response,'device'), /检查记录格式无效/);
});

test('only the current device history response can update the panel', async () => {
  const loader = createDeviceCheckHistoryLoader('device');
  let resolve, reject;
  const obsolete = loader.refresh(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
  assert.deepEqual(await loader.refresh(async () => ({checks:[]})), []);
  resolve({checks:[{}]});
  assert.equal(await obsolete, undefined);

  const failure = loader.refresh(() => new Promise((_, no) => { reject = no; }));
  assert.deepEqual(await loader.refresh(async () => ({checks:[]})), []);
  reject(new Error('old network error'));
  assert.equal(await failure, undefined);
  await assert.rejects(loader.refresh(async () => ({checks:[{}]})), /检查记录格式无效/);
});

test('closing the device detail invalidates a pending read without breaking reopen', async () => {
  const loader = createDeviceCheckHistoryLoader('device');
  let resolve;
  const closing = loader.refresh(() => new Promise(yes => { resolve = yes; }));
  loader.invalidate();
  resolve({checks:[]});
  assert.equal(await closing, undefined);
  assert.equal(await loader.refresh(async () => ({checks:[]}), () => false), undefined);
  assert.deepEqual(await loader.refresh(async () => ({checks:[]})), []);
});
