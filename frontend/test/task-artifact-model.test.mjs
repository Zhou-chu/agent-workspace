import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskArtifactModel } from '../public/task-artifact-model.mjs';

const draft = {name:' report.txt ', kind:'text', text:'first draft'};
const normalized = {...draft, name:'report.txt'};
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}
function fixture(overrides = {}) {
  let count = 0;
  return createTaskArtifactModel({
    load: async () => [], send: async () => {},
    createId: () => 'request-' + ++count, isActive: () => true, ...overrides,
  });
}
test('an uncertain submission retries with the original id, then a confirmed submission releases it', async () => {
  const calls = [];
  const model = fixture({send: async input => {
    calls.push(input);
    if (calls.length === 1) throw new Error('connection interrupted');
  }});
  await assert.rejects(model.submit(draft, () => draft), /connection interrupted/);
  assert.deepEqual(await model.submit(normalized, () => draft), {reset:true});
  await model.submit(draft, () => draft);
  assert.deepEqual(calls, [
    {...normalized, clientRequestId:'request-1'}, {...normalized, clientRequestId:'request-1'},
    {...normalized, clientRequestId:'request-2'},
  ]);
});

test('a delayed submission permits only one write and preserves edits made in the meantime', async () => {
  const result = deferred();
  let calls = 0;
  const model = fixture({send: () => { calls++; return result.promise; }});
  const current = {...draft, text:'next draft'};
  const pending = model.submit(draft, () => current);
  assert.equal(await model.submit(current, () => current), null);
  result.resolve();
  assert.deepEqual(await pending, {reset:false});
  assert.equal(calls, 1);
});

test('an edited retry receives a new request id and a retired page cannot settle its editor', async () => {
  let active = true;
  const calls = [];
  const model = fixture({isActive: () => active, send: async input => {
    calls.push(input);
    if (calls.length === 1) throw new Error('offline');
    active = false;
  }});
  await assert.rejects(model.submit(draft, () => draft), /offline/);
  assert.equal(await model.submit({...draft, text:'changed'}, () => { throw new Error('retired editor'); }), null);
  assert.deepEqual(calls.map(item => item.clientRequestId), ['request-1','request-2']);
});

test('a superseded list response cannot replace a newer artifact list', async () => {
  const older = deferred();
  let calls = 0;
  const model = fixture({load: () => ++calls === 1 ? older.promise : [{id:'new'}]});
  const result = model.refresh();
  assert.equal(model.needsLoad(), false);
  assert.deepEqual(await model.refresh(), [{id:'new'}]);
  older.resolve([]);
  assert.equal(await result, null);
  assert.equal(model.needsLoad(), false);
});

test('an active list failure is observable and retryable', async () => {
  let calls = 0;
  const model = fixture({load: async () => {
    if (++calls === 1) throw new Error('list temporarily unavailable');
    return [];
  }});
  await assert.rejects(model.refresh(), /list temporarily unavailable/);
  assert.equal(model.needsLoad(), true);
  assert.deepEqual(await model.refresh(), []);
  assert.equal(model.needsLoad(), false);
});
