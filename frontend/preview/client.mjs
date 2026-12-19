import { createApiClient as createClient, createImConnection as createConnection } from './api-client.mjs';

const person = { id: 'preview-editor', kind: 'human', name: '示例用户', ownerId: null, enabled: true };
const room = { id: 'preview-room', kind: 'group', name: '产品讨论 · 示例', managed: false, unread: 0 };
const session = { user: person, agents: [], imRealtime: true, managedGroups: false };
const messages = [
  { id: 'preview-1', roomId: room.id, authorId: 'preview-colleague', authorName: '示例同事', authorKind: 'human', body: '这是合成的示例消息。预览不会读取、保存或发送真实的聊天内容。', mentions: [], replyTo: null, taskRef: null, createdAt: '2026-11-28T12:00:00.000Z' },
];
const base = '/api/rooms/' + room.id;
const reads = new Map([
  ['/api/session', session],
  ['/api/rooms', { rooms: [room] }],
  [base + '/members', { members: [person] }],
]);

async function mockFetch(path, { method = 'GET' } = {}) {
  const origin = 'https://preview.invalid';
  const url = new URL(path, origin);
  if (typeof path === 'string' && path.startsWith('/api/') && url.origin === origin) {
    if (method === 'GET' && reads.has(url.pathname)) return Response.json(reads.get(url.pathname));
    if (method === 'GET' && url.pathname === base + '/messages') {
      return Response.json({ messages: url.searchParams.has('after') ? [] : messages, nextCursor: '1', hasMore: false });
    }
    if (method === 'POST' && url.pathname === base + '/read') {
      return Response.json({ roomId: room.id, cursor: '1', unread: 0 });
    }
  }
  return Response.json({ error: '合成数据预览不支持发送、上传或更改真实数据。' }, { status: 403 });
}

export function createApiClient() {
  return createClient({ fetchImpl: mockFetch });
}

export function createImConnection(options) {
  return createConnection({ ...options, connect() {
    const socket = new EventTarget();
    socket.close = () => socket.dispatchEvent(new Event('close'));
    queueMicrotask(() => socket.dispatchEvent(new Event('open')));
    return socket;
  } });
}
