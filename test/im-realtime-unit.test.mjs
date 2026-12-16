import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createImRealtime } from '../server/im-realtime.mjs';

function fixture(t) {
  const server = new EventEmitter();
  const actors = new Map();
  const readable = new Set(['alice', 'bob']);
  const managers = new Set(['carol']);
  let heartbeat;
  const timer = {unref: t.mock.fn()};
  t.mock.method(globalThis, 'setInterval', (tick, delay) => {
    assert.equal(delay, 30_000);
    heartbeat = tick;
    return timer;
  });
  const clear = t.mock.method(globalThis, 'clearInterval', value => assert.equal(value, timer));
  t.mock.method(WebSocketServer.prototype, 'handleUpgrade', (_request, socket, _head, accept) => accept(socket));
  const service = createImRealtime(server, {
    authenticate: request => actors.get(request.headers.cookie),
    allowOrigin: request => request.headers.origin === 'http://workspace.test',
    canReadRoom: (actor, room) => room === 'planning' && readable.has(actor.id),
    canManageGroup: (actor, room) => room === 'planning' && managers.has(actor.id),
  });
  t.after(() => {
    service.close();
    assert.equal(server.listenerCount('upgrade'), 0);
    assert.equal(clear.mock.callCount(), 1);
  });
  function connect(id) {
    actors.set(id, {kind:'human', id});
    const socket = new EventEmitter();
    const events = [];
    Object.assign(socket, {
      readyState: WebSocket.OPEN, bufferedAmount: 0, events,
      send: payload => events.push(JSON.parse(payload)),
      ping: t.mock.fn(),
      terminate: t.mock.fn(() => {
        socket.readyState = WebSocket.CLOSED;
        socket.emit('close');
      }),
      close: t.mock.fn(() => { socket.readyState = WebSocket.CLOSING; }),
    });
    server.emit('upgrade', {url:'/ws', headers:{origin:'http://workspace.test',cookie:id}}, socket, Buffer.alloc(0));
    return socket;
  }
  return {actors, readable, service, connect, timer, tick: () => heartbeat()};
}

test('realtime notifications reach only the affected people for each IM event', t => {
  const f = fixture(t);
  const alice = f.connect('alice'), bob = f.connect('bob');
  const carol = f.connect('carol'), dan = f.connect('dan');
  f.service.notifyRoom('planning');
  f.service.notifyRoomRead('alice', 'planning');
  f.service.notifyRoomRead('dan', 'planning');
  f.service.notifyContacts('alice', 'bob');
  f.service.notifyGroupInvites('planning', 'alice', 'bob');
  f.service.notifyGroupMembership('bob', 'planning');
  const kinds = socket => socket.events.map(event => event.type);
  assert.deepEqual(kinds(alice), ['room.changed','read.changed','contacts.changed','group-invites.changed']);
  assert.deepEqual(kinds(bob), ['room.changed','contacts.changed','group-invites.changed','group-membership.changed']);
  assert.deepEqual(carol.events, [{type:'group-invites.changed'}]);
  assert.deepEqual(dan.events, []);
  assert.deepEqual(bob.events.at(-1), {type:'group-membership.changed',roomId:'planning'});
});

test('membership and session changes take effect before notifying a connected client', t => {
  const f = fixture(t);
  const alice = f.connect('alice'), bob = f.connect('bob');
  f.readable.delete('alice');
  f.actors.delete('bob');
  f.service.notifyRoom('planning');
  assert.deepEqual(alice.events, []);
  assert.deepEqual(bob.events, []);
  assert.deepEqual(bob.close.mock.calls[0].arguments, [1008,'Session unavailable']);
  f.service.notifyContacts('alice','bob');
  assert.deepEqual(alice.events, [{type:'contacts.changed'}]);
  assert.equal(bob.close.mock.callCount(), 1);
});

test('a responsive client survives heartbeat while a lost connection is retired', t => {
  const f = fixture(t);
  const alice = f.connect('alice'), bob = f.connect('bob');
  assert.equal(f.timer.unref.mock.callCount(), 1);
  f.tick();
  assert.equal(alice.ping.mock.callCount(), 1);
  assert.equal(bob.ping.mock.callCount(), 1);
  alice.emit('pong');
  f.tick();
  assert.equal(alice.ping.mock.callCount(), 2);
  assert.equal(alice.terminate.mock.callCount(), 0);
  assert.equal(bob.terminate.mock.callCount(), 1);
  f.service.notifyRoom('planning');
  assert.deepEqual(alice.events, [{type:'room.changed',roomId:'planning'}]);
  assert.deepEqual(bob.events, []);
});
