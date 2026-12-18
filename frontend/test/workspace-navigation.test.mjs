import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageNavigator, resetPageBindings } from '../public/workspace-navigation.mjs';

test('leaving a page stops recording and clears only its bindings', () => {
  const calls = [];
  const state = { roomId: 'room', session: {}, epoch: 7, stopRecording: () => calls.push('stop') };
  const names = ['stopRecording','finishVisibleSend','reconcile','refreshRooms','refreshContacts','sync','tick','refreshGroupInvites','refreshManagedGroup','discardManagedRoom'];
  for (const name of names.slice(1)) state[name] = () => assert.fail('stale callback');
  resetPageBindings(state);
  assert.deepEqual(calls, ['stop']);
  assert.ok(names.every(name => state[name] === undefined));
  assert.equal(state.roomId, 'room');
  assert.equal(state.epoch, 7);
  assert.ok(state.session);
});

function harness(pages) {
  const calls = [], state = { epoch: 0, page: 'chat', session: {} };
  const navigate = createPageNavigator({
    state, pages, frame: page => ({ page }),
    onExpired: () => calls.push('expired'),
    onFailure: (target, error, retry) => calls.push({ target, error, retry }),
  });
  return { navigate, state, calls };
}

test('navigation does not mount a page without an active session', async () => {
  const {navigate, state} = harness({ settings: () => assert.fail('guest mount') });
  state.session = null;
  await navigate('settings');
  assert.equal(state.page, 'chat');
  assert.equal(state.epoch, 0);
});

test('a current error retries the same page with a fresh generation', async () => {
  const failure = new Error('offline'), loads = [];
  const {navigate, calls, state} = harness({ chat: (target, epoch) => {
    loads.push([target.page, epoch]);
    if (loads.length === 1) throw failure;
  } });
  await navigate('chat');
  assert.deepEqual(calls[0].target, { page: 'chat' });
  assert.equal(calls[0].error, failure);
  await calls[0].retry();
  assert.deepEqual(loads, [['chat', 1], ['chat', 2]]);
  assert.equal(state.page, 'chat');
});

test('a superseded unauthorized response does not force login', async () => {
  let reject;
  const {navigate, calls, state} = harness({
    chat: () => new Promise((_, no) => { reject = no; }), settings: () => {},
  });
  const pending = navigate('chat');
  await navigate('settings');
  reject(Object.assign(new Error('expired'), { status: 401 }));
  await pending;
  assert.deepEqual(calls, []);
  assert.equal(state.page, 'settings');
});

test('only a current unauthorized response returns to login', async () => {
  const {navigate, calls} = harness({ chat: async () => { throw Object.assign(new Error('expired'), { status: 401 }); } });
  await navigate('chat');
  assert.deepEqual(calls, ['expired']);
});
