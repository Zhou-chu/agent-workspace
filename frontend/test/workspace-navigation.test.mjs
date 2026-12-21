import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageNavigator, createSessionBootstrap, createWorkspaceTheme, createChatActivity, resetPageBindings } from '../public/workspace-navigation.mjs';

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

test('bootstrap starts live updates only after the new session mounts', async () => {
  const session = { user: { id: 'owner' } };
  const state = { epoch: 1, session: null }, calls = [];
  const bootstrap = createSessionBootstrap({
    state, loadSession: async () => session,
    openChat: async () => { assert.equal(state.session, session); calls.push('chat'); ++state.epoch; },
    startRealtime: () => calls.push('live'),
    showLogin: () => assert.fail('unexpected sign-in'),
  });
  await bootstrap();
  assert.deepEqual(calls, ['chat', 'live']);
});

test('bootstrap discards a stale receipt and does not start live updates after logout', async () => {
  let resolve;
  const state = { epoch: 1, session: null }, calls = [];
  const bootstrap = createSessionBootstrap({
    state, loadSession: () => new Promise(yes => { resolve = yes; }),
    openChat: async () => { calls.push('chat'); state.session = null; ++state.epoch; },
    startRealtime: () => calls.push('live'),
    showLogin: () => assert.fail('unexpected sign-in'),
  });
  const stale = bootstrap();
  ++state.epoch;
  resolve({});
  await stale;
  assert.deepEqual(calls, []);
  const current = bootstrap();
  resolve({});
  await current;
  assert.deepEqual(calls, ['chat']);
});

test('bootstrap presents current service errors but ignores stale errors', async () => {
  const state = { epoch: 3, session: null }, notices = [];
  let reject;
  const bootstrap = createSessionBootstrap({
    state, loadSession: () => new Promise((_, no) => { reject = no; }),
    openChat: () => assert.fail('unexpected chat'), startRealtime: () => assert.fail('unexpected live updates'),
    showLogin: text => notices.push(text),
  });
  for (const [error, stale] of [[new Error('old'), true], [new Error('offline'), false], [Object.assign(new Error('unauthorized'), {status:401}), false]]) {
    const pending = bootstrap();
    if (stale) ++state.epoch;
    reject(error);
    await pending;
  }
  assert.deepEqual(notices, ['offline', '']);
});

test('validated theme applies at startup and is only persisted for a supported choice', () => {
  const writes = [], applied = [];
  const theme = createWorkspaceTheme({
    read: () => 'old-theme', write: value => writes.push(value), apply: value => applied.push(value),
  });
  assert.equal(theme.get(), 'system');
  assert.equal(theme.set('guess'), false);
  assert.equal(theme.set('dark'), true);
  assert.equal(theme.get(), 'dark');
  assert.deepEqual(applied, ['system', 'dark']);
  assert.deepEqual(writes, ['dark']);
});

test('a previously chosen theme is applied without overwriting the preference', () => {
  const applied = [];
  const theme = createWorkspaceTheme({
    read: () => 'light', write: () => assert.fail('unexpected write'), apply: value => applied.push(value),
  });
  assert.equal(theme.get(), 'light');
  assert.deepEqual(applied, ['light']);
});

test('fallback polling only runs in a visible legacy chat with a session', () => {
  const calls = [];
  const state = { page: 'chat', session: { imRealtime: false }, tick: () => calls.push('tick') };
  let visibility = 'hidden';
  const activity = createChatActivity(state, { visibility: () => visibility, hasFocus: () => true, realtimeConnected: () => true });
  activity.poll();
  visibility = 'visible';
  activity.poll();
  state.session.imRealtime = true;
  activity.poll();
  state.session = null;
  activity.poll();
  state.session = { imRealtime: false };
  state.page = 'settings';
  activity.poll();
  assert.deepEqual(calls, ['tick']);
});

test('focus reconciliation ignores other pages, hidden tabs and unfocused documents', () => {
  const calls = [];
  const state = { page: 'chat', reconcile: () => calls.push('reconcile') };
  let visibility = 'hidden', focused = true;
  const activity = createChatActivity(state, { visibility: () => visibility, hasFocus: () => focused });
  activity.returnToChat();
  visibility = 'visible';
  focused = false;
  activity.returnToChat();
  focused = true;
  activity.returnToChat();
  state.page = 'settings';
  activity.returnToChat();
  assert.deepEqual(calls, ['reconcile']);
});

test('modern chat reconciles through HTTP only while the visible socket is unavailable', async () => {
  const calls = [];
  const state = { page: 'chat', session: { imRealtime: true }, reconcile: () => calls.push('reconcile') };
  let connected = false, visibility = 'visible';
  const activity = createChatActivity(state, {
    visibility: () => visibility, hasFocus: () => true, realtimeConnected: () => connected,
  });
  await activity.poll();
  connected = true;
  await activity.poll();
  connected = false;
  visibility = 'hidden';
  await activity.poll();
  visibility = 'visible';
  await activity.poll();
  state.session = null;
  await activity.poll();
  assert.deepEqual(calls, ['reconcile', 'reconcile']);
});

test('a slow HTTP fallback does not overlap polls or hold up a newly opened room', async () => {
  const reads = [];
  const state = { page: 'chat', epoch: 1, session: { imRealtime: true }, reconcile() {
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  }};
  const {poll} = createChatActivity(state, {
    visibility: () => 'visible', hasFocus: () => true, realtimeConnected: () => false,
  });
  const old = poll();
  await poll();
  assert.equal(reads.length, 1);
  ++state.epoch;
  const current = poll();
  assert.equal(reads.length, 2);
  reads[0].resolve();
  await old;
  await poll();
  assert.equal(reads.length, 2);
  reads[1].resolve();
  await current;
  const next = poll();
  assert.equal(reads.length, 3);
  reads[2].resolve();
  await next;
});
