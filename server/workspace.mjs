import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openHosts } from './hosts.mjs';
import { openArtifacts } from './artifacts.mjs';
import { validateAttachment } from './im-attachment-metadata.mjs';
import { openImContacts } from './im-contacts.mjs';
import { openImGroups } from './im-groups.mjs';
import { openSessionBindings } from './session-bindings.mjs';

export function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}
export const digest = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const id = () => randomUUID();
const actor = row => row && ({ id: row.id, kind: row.kind, name: row.name, ownerId: row.owner_id, enabled: Boolean(row.enabled) });
function str(v, name, max, min = 1) {
  if (typeof v !== 'string' || v.length > max || v.trim().length < min) reject(400, 'Invalid ' + name);
  return v;
}
const optional = (v, name, max = 80) => v == null ? null : str(v, name, max);
const bool = v => typeof v === 'boolean' ? Number(v) : reject(400, 'Invalid enabled state');
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const HUMAN_TOKEN = /^aw_human_[A-Za-z0-9_-]{43}$/;
const OWNER_ID = 'owner';

// Keep this canonical serialization stable: it is compared with previously
// persisted send receipts, including after restarts and attachment retries.
export function normalizeMessageSend(roomId,input,trustedAttachment=null) {
  const attachment=validateAttachment(trustedAttachment);
  const clientRequestId = str(input.clientRequestId,'clientRequestId',100);
  const body = attachment ? str(input.body===undefined ? '' : input.body,'body',20000,0) : str(input.body,'body',20000);
  const replyTo = optional(input.replyTo,'replyTo'), taskRef = optional(input.taskRef,'taskRef');
  const targets = input.mentions ?? [];
  if (!Array.isArray(targets) || targets.length>16) reject(400,'Invalid mentions');
  const mentions = [...new Set(targets.map(v=>str(v,'mention',80)))].sort();
  const fingerprint = digest(JSON.stringify([roomId,body,mentions,replyTo,taskRef,
    ...(attachment ? [[attachment.name,attachment.mime,attachment.kind,attachment.size,attachment.sha256]] : []),
  ]));
  return {attachment,clientRequestId,body,replyTo,taskRef,mentions,fingerprint};
}

export function normalizeMessagePage(input,previous=null) {
  const cursor = input.after == null && previous != null ? String(previous) : String(input.after ?? '0');
  const limit = input.limit == null ? 50 : Number(input.limit);
  const after = Number(cursor);
  if (!/^\d{1,16}$/.test(cursor) || !Number.isSafeInteger(after) || !Number.isInteger(limit) || limit<1 || limit>100)
    reject(400,'Invalid pagination');
  return {cursor,after,limit};
}

export function normalizeTaskCreate(input) {
  const roomId = str(input.roomId,'roomId',80), title = str(input.title,'title',160), description = str(input.description??'','description',5000,0);
  const assignee = optional(input.assigneeId,'assigneeId');
  const requested = input.dependencyIds??[];
  if (!Array.isArray(requested)||requested.length>16) reject(400,'Invalid dependency list');
  const dependencies = [...new Set(requested.map(x=>str(x,'dependencyId',80)))];
  return {roomId,title,description,assignee,dependencies};
}

export function normalizeTaskUpdate(input) {
  const expectedVersion=input.expectedVersion, status=str(input.status,'status',30);
  if (!Number.isSafeInteger(expectedVersion)||expectedVersion<1) reject(400,'Expected task version required');
  return {status,expectedVersion};
}

const TASK_NEXT = new Map([
  ['open',['in_progress','blocked','cancelled']],
  ['in_progress',['blocked','review_requested','cancelled']],
  ['blocked',['in_progress','cancelled']],
  ['review_requested',['accepted','in_progress','cancelled']],
]);

// Called inside the update transaction, after membership is checked.
export function planTaskTransition(actor, row, status, expectedVersion, hasUnacceptedDependency) {
  if (actor.kind!=='human'&&(actor.id!==row.assignee_id||['accepted','cancelled'].includes(status)))
    reject(403,'Task transition not authorized');
  if (row.version!==expectedVersion) reject(409,'Task version changed');
  if (status===row.status) return false;
  if (!TASK_NEXT.get(row.status)?.includes(status)) reject(409,'Invalid task state transition');
  if (['in_progress','review_requested'].includes(status)&&hasUnacceptedDependency())
    reject(409,'A dependency is not yet accepted');
  return true;
}

// Canonical format is tied to persisted retry receipts. Keep field and option order stable.
export function normalizeDecisionRequest(input) {
  const roomId = str(input.roomId,'roomId',80), question = str(input.question,'question',2000), taskRef = optional(input.taskRef,'taskRef');
  const requestId = optional(input.clientRequestId,'clientRequestId',100), messageRef = optional(input.messageRef,'messageRef');
  if (requestId!==null && !/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) reject(400,'Invalid clientRequestId');
  if (!Array.isArray(input.options) || input.options.length<2 || input.options.length>12) reject(400,'Provide 2 to 12 distinct options');
  const options = input.options.map(x=>str(x,'option',120).trim());
  if (new Set(options).size!==options.length) reject(400,'Options must be distinct');
  const requestHash = requestId===null ? null : digest(JSON.stringify([roomId,taskRef,messageRef,question,options]));
  return {roomId,question,taskRef,requestId,messageRef,options,requestHash};
}

// Membership and ownership are checked in the transaction before planning a write.
export function planDecisionResolution(row,response) {
  if (row.response===response) return false;
  if (row.status!=='pending') reject(409,'Decision is already resolved');
  if (!JSON.parse(row.options).includes(response)) reject(400,'Response must be one of the offered options');
  return true;
}

// Storage projections have no database or request context.
const publicAttachment = r => ({id:r.id,name:r.name,mime:r.mime,kind:r.kind,size:r.size});

export const projectWorkspaceMessage = r => ({id:r.id, roomId:r.room_id, authorId:r.author_id, authorName:r.author_name, authorKind:r.author_kind, body:r.body,
    mentions:JSON.parse(r.mentions), replyTo:r.reply_to, taskRef:r.task_ref, createdAt:r.created_at,
    ...(r.retracted_at ? {retractedAt:r.retracted_at} : r.attachment_id ? {
      attachment:publicAttachment({id:r.attachment_id,name:r.attachment_name,mime:r.attachment_mime,kind:r.attachment_kind,size:r.attachment_size}),
    } : {})});

export function buildWorkspaceMessagePage(rows, cursor, limit) {
  const page = rows.slice(0,limit);
  return {
    messages:page.map(projectWorkspaceMessage),
    nextCursor:String(page.at(-1)?.seq ?? cursor),
    hasMore:rows.length>limit,
  };
}

function isWorkspaceThreadRoot(row,roomId) {
  return Boolean(row && row.room_id===roomId && row.reply_to===null);
}

// History orchestration owns pagination and the existing opt-in consumer semantics.
// The adapter retains membership checks, query ordering and cursor persistence.
export function createWorkspaceHistoryPolicy({
  requireMembership, findThread, loadCursor, readMessages, saveCursor,
}) {
  return (actor, roomId, input) => {
    requireMembership(actor,roomId);
    const thread = optional(input.thread,'thread');
    if (thread && !isWorkspaceThreadRoot(findThread(thread),roomId)) reject(404,'Thread not found');
    const consumer = optional(input.consumer,'consumer');
    if (consumer && actor.kind !== 'agent') reject(400,'Consumer is only valid for agents');
    const consumerKey = consumer ? {actorId:actor.id,consumer,roomId,thread:thread??''} : null;
    const previous = consumerKey ? loadCursor(consumerKey) : null;
    const {cursor,after,limit} = normalizeMessagePage(input,previous);
    const rows = readMessages({roomId,thread,after,limit:limit+1});
    const page = buildWorkspaceMessagePage(rows,cursor,limit);
    if (consumerKey && page.messages.length) saveCursor(consumerKey,Number(page.nextCursor));
    return page;
  };
}

// Read-only decision before inserting the message or its reminders.
export function resolveWorkspaceMessageTargets(roomId,{mentions,replyTo,taskRef},{
  findActor,hasMember,findThread,hasTask,
}) {
  const recipients=[];
  for (const targetId of mentions) {
    const target=findActor(targetId);
    if (!target?.enabled || !hasMember(roomId,targetId)) reject(400,'Mention target is not an enabled room member');
    recipients.push(target);
  }
  if (replyTo && !isWorkspaceThreadRoot(findThread(replyTo),roomId)) reject(400,'Reply must refer to a root message in this room');
  if (taskRef && !hasTask(roomId,taskRef)) reject(400,'Task must belong to this room');
  return recipients;
}

// Existing message receipts survive retry without generating a second set of side effects.
export function createWorkspaceSendPolicy({
  transaction,requireMembership,readActor,findReceipt,resolveRecipients,makeId,now,
  writeMessage,writeAttachment,recordRecipients,getMessage,
}) {
  return (actor,roomId,input,trustedAttachment=null)=>{
    const {attachment,clientRequestId,body,replyTo,taskRef,mentions,fingerprint} =
      normalizeMessageSend(roomId,input,trustedAttachment);
    return transaction(()=>{
      requireMembership(actor,roomId);
      const sender=readActor(actor.id);
      const previous=findReceipt(actor.id,clientRequestId);
      if (previous) {
        if (previous.request_hash!==fingerprint) reject(409,'Request identifier already used for different input');
        return projectWorkspaceMessage(previous);
      }
      const recipients=resolveRecipients(roomId,{mentions,replyTo,taskRef});
      const msgId=makeId(), stamp=now();
      writeMessage({msgId,roomId,authorId:actor.id,clientRequestId,fingerprint,body,mentions,replyTo,taskRef,stamp});
      if (attachment) writeAttachment(msgId,attachment);
      recordRecipients({recipients,sender,msgId,stamp,roomId,taskRef});
      return projectWorkspaceMessage(getMessage(msgId));
    });
  };
}

export function planWorkspaceRetraction(row, roomId, actorId) {
  if (!row || row.room_id!==roomId) reject(404,'Message not found');
  if (row.author_id!==actorId) reject(403,'Only the author can retract this message');
  return !row.retracted_at;
}

// Withdrawal receipt is projected only after all related changes succeed.
export function createWorkspaceRetractionPolicy({
  transaction,requireMembership,getMessage,now,clearMessage,removeAttachment,cancelReminders,
}) {
  return (actor,roomId,messageId)=>transaction(()=>{
    requireMembership(actor,roomId);
    const row=getMessage(messageId);
    if (!planWorkspaceRetraction(row,roomId,actor.id)) return projectWorkspaceMessage(row);
    clearMessage(messageId,now());
    removeAttachment(messageId);
    cancelReminders(messageId);
    return projectWorkspaceMessage(getMessage(messageId));
  });
}

export const projectWorkspaceTask = (r, dependencyIds) => ({id:r.id,roomId:r.room_id,title:r.title,description:r.description,assigneeId:r.assignee_id,status:r.status,createdAt:r.created_at,version:r.version,dependencyIds});

export const projectWorkspaceDecision = r => ({id:r.id,roomId:r.room_id,authorId:r.author_id,ownerId:r.owner_id,taskRef:r.task_ref,
    messageRef:r.message_ref,question:r.question,options:JSON.parse(r.options),status:r.status,response:r.response,createdAt:r.created_at});

// Shared legacy-room policy; the caller supplies the transactional adapter.
export function createRoomMembershipPolicy({
  requireOwner, transaction, requireMembership, isDirect, isManaged, getActor,
  addMember, removeMember, retireAgent,
}) {
  return (actor,roomId,participantId,member,kind) => {
    requireOwner(actor);
    bool(member);
    return transaction(() => {
      requireMembership(actor,roomId);
      if (isDirect(roomId)) reject(409,'Direct conversation participants are fixed');
      if (isManaged(roomId)) reject(409,'Use managed group membership operations');
      const target=getActor(participantId), agent=kind==='agent';
      if (target?.kind!==kind || (agent ? target.ownerId!==actor.id : target.id===OWNER_ID))
        reject(404,agent?'Agent not found':'Collaborator not found');
      if (member) {
        if (!target.enabled) reject(409,agent?'Disabled agents cannot join':'Disabled collaborators cannot join');
        addMember(roomId,participantId);
      } else {
        removeMember(roomId,participantId);
        if (agent) retireAgent(roomId,participantId);
      }
      return {roomId,[agent?'agentId':'humanId']:participantId,member};
    });
  };
}

export function openWorkspace(path, ownerName = 'Owner', {clock=Date.now}={}) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS actors (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('human','agent')), name TEXT NOT NULL, owner_id TEXT REFERENCES actors(id), token_hash TEXT UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
      CHECK((kind='human' AND owner_id IS NULL AND token_hash IS NULL) OR (kind='agent' AND owner_id IS NOT NULL AND token_hash IS NOT NULL)));
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (room_id TEXT NOT NULL REFERENCES rooms(id), actor_id TEXT NOT NULL REFERENCES actors(id), PRIMARY KEY(room_id,actor_id));
    CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, room_id TEXT NOT NULL REFERENCES rooms(id), author_id TEXT NOT NULL REFERENCES actors(id),
      request_id TEXT NOT NULL, request_hash TEXT NOT NULL, body TEXT NOT NULL, mentions TEXT NOT NULL, reply_to TEXT REFERENCES messages(id), task_ref TEXT, created_at TEXT NOT NULL,
      UNIQUE(author_id, request_id));
    CREATE INDEX IF NOT EXISTS message_room_seq ON messages(room_id,seq);
    CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id), target_id TEXT NOT NULL REFERENCES actors(id), state TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(message_id,target_id));
    CREATE INDEX IF NOT EXISTS reminder_target ON reminders(target_id,created_at);
    CREATE TABLE IF NOT EXISTS chat_consumers (actor_id TEXT NOT NULL REFERENCES actors(id), consumer_id TEXT NOT NULL, room_id TEXT NOT NULL REFERENCES rooms(id), thread TEXT NOT NULL, cursor INTEGER NOT NULL, PRIMARY KEY(actor_id,consumer_id,room_id,thread));
    CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id), author_id TEXT NOT NULL REFERENCES actors(id), title TEXT NOT NULL, description TEXT NOT NULL, assignee_id TEXT REFERENCES actors(id), status TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS task_dependencies (task_id TEXT NOT NULL REFERENCES tasks(id), dependency_id TEXT NOT NULL REFERENCES tasks(id),
      PRIMARY KEY(task_id,dependency_id), CHECK(task_id <> dependency_id));
    CREATE TABLE IF NOT EXISTS decisions (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id), author_id TEXT NOT NULL REFERENCES actors(id), task_ref TEXT REFERENCES tasks(id), question TEXT NOT NULL, options TEXT NOT NULL, status TEXT NOT NULL, response TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decision_requests (
      decision_id TEXT PRIMARY KEY REFERENCES decisions(id), author_id TEXT NOT NULL REFERENCES actors(id),
      request_id TEXT, request_hash TEXT, message_ref TEXT REFERENCES messages(id), UNIQUE(author_id,request_id),
      CHECK ((request_id IS NULL)=(request_hash IS NULL)));
    CREATE TABLE IF NOT EXISTS human_sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, actor_id TEXT REFERENCES actors(id));
    CREATE TABLE IF NOT EXISTS human_credentials (actor_id TEXT PRIMARY KEY REFERENCES actors(id), hash TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS message_attachments (
      message_id TEXT PRIMARY KEY REFERENCES messages(id), id TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      mime TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('image','file','voice')),
      size INTEGER NOT NULL CHECK(size>0), sha256 TEXT NOT NULL
    );
    INSERT OR IGNORE INTO rooms VALUES ('general','General');
  `);
  if (!db.prepare('PRAGMA table_info(tasks)').all().some(col=>col.name==='version')) db.exec('ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
  if (!db.prepare('PRAGMA table_info(human_sessions)').all().some(col=>col.name==='actor_id')) {
    db.exec('ALTER TABLE human_sessions ADD COLUMN actor_id TEXT REFERENCES actors(id)');
  }
  if (!db.prepare('PRAGMA table_info(messages)').all().some(col=>col.name==='retracted_at')) {
    db.exec('ALTER TABLE messages ADD COLUMN retracted_at TEXT');
  }
  const get = (q,...args) => db.prepare(q).get(...args);
  const all = (q,...args) => db.prepare(q).all(...args);
  const run = (q,...args) => db.prepare(q).run(...args);
  run("INSERT OR IGNORE INTO actors(id,kind,name) VALUES ('owner','human',?)", ownerName);
  run("INSERT OR IGNORE INTO members VALUES ('general','owner')");
  run('UPDATE human_sessions SET actor_id=? WHERE actor_id IS NULL',OWNER_ID);
  const getActor = actorId => actor(get('SELECT * FROM actors WHERE id=?',actorId));
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const v = fn(); db.exec('COMMIT'); return v; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const requireActor = a => {
    const stored = a?.id && getActor(a.id);
    if (!stored?.enabled) reject(403, 'Actor is not enabled');
    return stored;
  };
  const requireOwner = a => {
    if (requireActor(a).id !== OWNER_ID) reject(403, 'Human owner required');
  };
  const requireMembership = (a,r) => {
    requireActor(a);
    if (!contacts.visible(a.id,r)||!get('SELECT 1 FROM members WHERE room_id=? AND actor_id=?', r, a.id)) reject(404, 'Room not found');
  };
  const canReadRoom = (a,r) => Boolean(a?.id && getActor(a.id)?.enabled && contacts.visible(a.id,r) &&
    get('SELECT 1 FROM members WHERE room_id=? AND actor_id=?',r,a.id));
  const attachmentFor = messageId => get('SELECT id,name,mime,kind,size,sha256 FROM message_attachments WHERE message_id=?',messageId);
  const messageColumns = `m.*,a.name author_name,a.kind author_kind,ma.id attachment_id,ma.name attachment_name,
    ma.mime attachment_mime,ma.kind attachment_kind,ma.size attachment_size`;
  const messageSource = `FROM messages m JOIN actors a ON a.id=m.author_id LEFT JOIN message_attachments ma ON ma.message_id=m.id`;
  const msgSelect = `SELECT ${messageColumns} ${messageSource}`;
  const getMessage = msgId => get(msgSelect + ' WHERE m.id=?', msgId);
  const findThread = msgId => get('SELECT room_id,reply_to FROM messages WHERE id=?',msgId);
  const task = r => projectWorkspaceTask(r, all('SELECT dependency_id FROM task_dependencies WHERE task_id=? ORDER BY dependency_id',r.id).map(x=>x.dependency_id));
  const decisionSelect = 'SELECT d.*,r.message_ref,COALESCE(a.owner_id,a.id) owner_id FROM decisions d JOIN actors a ON a.id=d.author_id LEFT JOIN decision_requests r ON r.decision_id=d.id';
  const getDecision = decisionId => get(decisionSelect + ' WHERE d.id=?',decisionId);

  const authenticateHumanSession = token => typeof token === 'string' && SESSION_TOKEN.test(token)
    ? actor(get(`SELECT a.* FROM human_sessions s JOIN actors a ON a.id=s.actor_id
      WHERE s.hash=? AND s.expires>? AND a.kind='human' AND a.enabled=1`,digest(token),clock())) ?? null : null;
  const groups=openImGroups(db,{get,all,run,tx,reject,requireActor,now});
  const contacts=openImContacts(db,{get,all,run,tx,reject,requireActor,requireMembership,now});
  const hosts=openHosts(db,{clock,requireOwner,tx});
  const bindings=openSessionBindings(db,{requireOwner,requireMembership,reject,tx});
  const changeRoomMembership=createRoomMembershipPolicy({
    requireOwner,transaction:tx,requireMembership,getActor,
    isDirect:contacts.isDirect,isManaged:groups.managed,
    addMember:(roomId,participantId)=>run('INSERT OR IGNORE INTO members VALUES (?,?)',roomId,participantId),
    removeMember:(roomId,participantId)=>run('DELETE FROM members WHERE room_id=? AND actor_id=?',roomId,participantId),
    retireAgent(roomId,agentId) {
      bindings.retireMember(roomId,agentId);
      run(`UPDATE reminders SET state='cancelled' WHERE target_id=? AND state='pending'
        AND message_id IN (SELECT id FROM messages WHERE room_id=?)`,agentId,roomId);
    },
  });
  const listMessages=createWorkspaceHistoryPolicy({
    requireMembership,findThread,
    loadCursor:({actorId,consumer,roomId,thread})=>get('SELECT cursor FROM chat_consumers WHERE actor_id=? AND consumer_id=? AND room_id=? AND thread=?',actorId,consumer,roomId,thread)?.cursor,
    readMessages:({roomId,thread,after,limit})=>thread
      ? all(msgSelect + ' WHERE m.room_id=? AND m.seq>? AND (m.id=? OR m.reply_to=?) ORDER BY m.seq LIMIT ?',roomId,after,thread,thread,limit)
      : all(msgSelect + ' WHERE m.room_id=? AND m.seq>? ORDER BY m.seq LIMIT ?',roomId,after,limit),
    saveCursor:({actorId,consumer,roomId,thread},cursor)=>run(`INSERT INTO chat_consumers VALUES (?,?,?,?,?) ON CONFLICT (actor_id,consumer_id,room_id,thread) DO UPDATE SET cursor=MAX(cursor,excluded.cursor)`,actorId,consumer,roomId,thread,cursor),
  });
  const retractMessage=createWorkspaceRetractionPolicy({
    transaction:tx,requireMembership,getMessage,now,
    clearMessage:(messageId,stamp)=>run("UPDATE messages SET body='',mentions='[]',retracted_at=? WHERE id=?",stamp,messageId),
    removeAttachment:messageId=>run('DELETE FROM message_attachments WHERE message_id=?',messageId),
    cancelReminders:messageId=>run("UPDATE reminders SET state='cancelled' WHERE message_id=? AND state IN ('pending','notification')",messageId),
  });
  const send=createWorkspaceSendPolicy({
    transaction:tx,requireMembership,readActor:getActor,makeId:id,now,getMessage,
    findReceipt:(actorId,clientRequestId)=>get(msgSelect + ' WHERE author_id=? AND request_id=?',actorId,clientRequestId),
    resolveRecipients:(roomId,targets)=>resolveWorkspaceMessageTargets(roomId,targets,{
      findActor:getActor,findThread,
      hasMember:(room,target)=>get('SELECT 1 FROM members WHERE room_id=? AND actor_id=?',room,target),
      hasTask:(room,task)=>get('SELECT 1 FROM tasks WHERE room_id=? AND id=?',room,task),
    }),
    writeMessage:({msgId,roomId,authorId,clientRequestId,fingerprint,body,mentions,replyTo,taskRef,stamp})=>
      run('INSERT INTO messages(id,room_id,author_id,request_id,request_hash,body,mentions,reply_to,task_ref,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        msgId,roomId,authorId,clientRequestId,fingerprint,body,JSON.stringify(mentions),replyTo,taskRef,stamp),
    writeAttachment:(msgId,attachment)=>run('INSERT INTO message_attachments(message_id,id,name,mime,kind,size,sha256) VALUES (?,?,?,?,?,?,?)',
      msgId,attachment.id,attachment.name,attachment.mime,attachment.kind,attachment.size,attachment.sha256),
    recordRecipients({recipients,sender,msgId,stamp,roomId,taskRef}) {
    for (const recipient of recipients) {
      // An agent message is visible, but its execution may not wake a peer
      // until a connector can provide a trusted causal-chain budget.
      const target=recipient.id, reminderId=id();
      const state = recipient.kind === 'human' ? 'notification' : sender.id === OWNER_ID ? 'pending' : 'blocked_no_execution_context';
      run('INSERT INTO reminders VALUES (?,?,?,?,?)',reminderId,msgId,target,state,stamp);
      if (state==='pending' && recipient.ownerId===sender.id) bindings.freeze(reminderId,sender.id,roomId,target,taskRef);
    }
    },
  });
  return {
    owner: getActor('owner'), hosts, contacts, groups, sessionBindings:bindings.owner, health: () => get('SELECT 1'), close: () => db.close(),
    artifacts:openArtifacts(db,{requireMembership,tx,reject}),
    authenticateAgent(token) {
      return typeof token === 'string' && token.length <= 512 && token.startsWith('aw_agent_')
        ? actor(get("SELECT * FROM actors WHERE kind='agent' AND enabled=1 AND token_hash=?", digest(token))) ?? null : null;
    },
    provisionHuman(a,input) {
      requireOwner(a);
      const name=str(input.name,'name',80).trim(), humanId=id();
      const token='aw_human_'+randomBytes(32).toString('base64url');
      return tx(() => {
        run("INSERT INTO actors(id,kind,name) VALUES (?,'human',?)",humanId,name);
        run('INSERT INTO human_credentials(actor_id,hash) VALUES (?,?)',humanId,digest(token));
        run("INSERT INTO members VALUES ('general',?)",humanId);
        return {human:getActor(humanId),token};
      });
    },
    authenticateHuman(token) {
      return typeof token === 'string' && HUMAN_TOKEN.test(token) ? actor(get(`SELECT a.* FROM human_credentials c
        JOIN actors a ON a.id=c.actor_id WHERE a.kind='human' AND a.enabled=1 AND c.hash=?`,digest(token))) ?? null : null;
    },
    createHumanSession(humanId=OWNER_ID) {
      const human=requireActor({id:humanId});
      if (human.kind!=='human') reject(403,'Human session required');
      const token=randomBytes(32).toString('base64url');
      const stamp=clock(), expires=stamp+8*60*60*1000;
      tx(() => {
        run('DELETE FROM human_sessions WHERE expires<=?',stamp);
        run('INSERT INTO human_sessions(hash,expires,actor_id) VALUES (?,?,?)',digest(token),expires,human.id);
      });
      return token;
    },
    authenticateHumanSession,
    isHumanSession(token) { return authenticateHumanSession(token)!==null; },
    revokeHumanSession(token) {
      if (typeof token === 'string' && SESSION_TOKEN.test(token)) run('DELETE FROM human_sessions WHERE hash=?',digest(token));
    },
    listAgents(a) {
      const me = requireActor(a);
      if (me.kind !== 'human') return [];
      return all('SELECT * FROM actors WHERE owner_id=? ORDER BY name,id',me.id).map(actor);
    },
    createAgent(a,input) {
      requireOwner(a);
      const name = str(input.name,'name',80).trim(), agentId = id();
      const token = 'aw_agent_' + randomBytes(32).toString('base64url');
      return tx(() => {
        run("INSERT INTO actors VALUES (?,'agent',?,?,?,1)",agentId,name,a.id,digest(token));
        run("INSERT INTO members VALUES ('general',?)",agentId);
        return {agent:getActor(agentId),token};
      });
    },
    setAgentEnabled(a,agentId,enabled) {
      requireOwner(a);
      return tx(() => {
        if (!run("UPDATE actors SET enabled=? WHERE kind='agent' AND id=? AND owner_id=?",bool(enabled),agentId,a.id).changes) reject(404,'Agent not found');
        if (!enabled) {
          run("UPDATE reminders SET state='cancelled' WHERE target_id=? AND state='pending'",agentId);
          bindings.retireAgent(agentId);
        }
        return getActor(agentId);
      });
    },
    listRooms(a) {
      requireActor(a);
      return all('SELECT r.id,r.name FROM rooms r JOIN members m ON m.room_id=r.id WHERE m.actor_id=? AND NOT EXISTS(SELECT 1 FROM direct_rooms d WHERE d.room_id=r.id) AND NOT EXISTS(SELECT 1 FROM managed_groups g WHERE g.room_id=r.id) ORDER BY r.name',a.id).map(r=>({...r}));
    },
    createRoom(a,input) {
      requireOwner(a);
      const roomId=id(), name=str(input.name,'name',120).trim();
      return tx(() => {
        run('INSERT INTO rooms VALUES (?,?)',roomId,name);
        run('INSERT INTO members VALUES (?,?)',roomId,a.id);
        return {id:roomId,name};
      });
    },
    listRoomMembers(a,roomId) {
      requireMembership(a,roomId);
      return all('SELECT a.* FROM actors a JOIN members m ON m.actor_id=a.id WHERE m.room_id=? ORDER BY a.name,a.id',roomId).map(actor);
    },
    setRoomMember(a,roomId,agentId,member) {
      return changeRoomMembership(a,roomId,agentId,member,'agent');
    },
    setRoomHumanMember(a,roomId,humanId,member) {
      return changeRoomMembership(a,roomId,humanId,member,'human');
    },
    canReadRoom,
    requireRoomMember:requireMembership,
    getMessageAttachment(a,roomId,messageId) {
      requireMembership(a,roomId);
      const row=getMessage(messageId);
      if (!row || row.room_id!==roomId || row.retracted_at) reject(404,'Attachment not found');
      const attachment=attachmentFor(messageId);
      if (!attachment) reject(404,'Attachment not found');
      return {...publicAttachment(attachment),sha256:attachment.sha256};
    },
    retractMessage,
    listMessages,
    send,
    listReminders(a) {
      requireActor(a);
      return all(`SELECT ${messageColumns},r.id reminder_id,r.state reminder_state,r.created_at reminder_created_at
        ${messageSource} JOIN reminders r ON r.message_id=m.id
        JOIN members mem ON mem.room_id=m.room_id AND mem.actor_id=r.target_id
        WHERE r.target_id=? ORDER BY r.created_at,r.rowid LIMIT 100`,a.id).map(r=>({
        id:r.reminder_id, message:projectWorkspaceMessage(r), status:r.reminder_state, createdAt:r.reminder_created_at,
      }));
    },
    listTasks(a) {
      requireActor(a);
      return all(`SELECT t.*,
        (SELECT json_group_array(d.dependency_id ORDER BY d.dependency_id)
         FROM task_dependencies d WHERE d.task_id=t.id) AS dependency_ids
        FROM tasks t JOIN members m ON m.room_id=t.room_id
        WHERE m.actor_id=? ORDER BY t.created_at DESC,t.rowid DESC LIMIT 100`,a.id)
        .map(row=>projectWorkspaceTask(row,JSON.parse(row.dependency_ids)));
    },
    createTask(a,input) {
      requireOwner(a);
      const {roomId,title,description,assignee,dependencies}=normalizeTaskCreate(input);
      return tx(() => {
        requireMembership(a,roomId);
        if (assignee && (!getActor(assignee)?.enabled || !get('SELECT 1 FROM members WHERE room_id=? AND actor_id=?',roomId,assignee))) reject(400,'Assignee is not an enabled room member');
        const taskId=id();
        for (const dependency of dependencies)
          if (!get('SELECT 1 FROM tasks WHERE id=? AND room_id=?',dependency,roomId)) reject(400,'Dependency must belong to this room');
        run('INSERT INTO tasks(id,room_id,author_id,title,description,assignee_id,status,created_at) VALUES (?,?,?,?,?,?,?,?)',
          taskId,roomId,a.id,title,description,assignee,'open',now());
        for (const dependency of dependencies) run('INSERT INTO task_dependencies VALUES (?,?)',taskId,dependency);
        return task(get('SELECT * FROM tasks WHERE id=?',taskId));
      });
    },
    updateTask(a,taskId,input) {
      const me=requireActor(a);
      const {status,expectedVersion}=normalizeTaskUpdate(input);
      return tx(() => {
        const row=get('SELECT * FROM tasks WHERE id=?',taskId);
        if (!row) reject(404,'Task not found');
        requireMembership(a,row.room_id);
        if (!planTaskTransition(me,row,status,expectedVersion,()=>get(`SELECT 1 FROM task_dependencies d
          JOIN tasks pre ON pre.id=d.dependency_id WHERE d.task_id=? AND pre.status<>'accepted'`,taskId))) return task(row);
        run('UPDATE tasks SET status=?,version=version+1 WHERE id=? AND version=?',status,taskId,expectedVersion);
        return task(get('SELECT * FROM tasks WHERE id=?',taskId));
      });
    },
    listDecisions(a) {
      const me = requireActor(a);
      return all(decisionSelect + ' JOIN members m ON m.room_id=d.room_id WHERE m.actor_id=? AND (a.owner_id=? OR d.author_id=?) ORDER BY d.created_at DESC,d.rowid DESC LIMIT 100',me.id,me.id,me.id).map(projectWorkspaceDecision);
    },
    createDecision(a,input) {
      const {roomId,question,taskRef,requestId,messageRef,options,requestHash} = normalizeDecisionRequest(input);
      return tx(() => {
        const me = requireActor(a);
        requireMembership(me,roomId);
        if (me.kind==='agent') requireMembership({id:me.ownerId},roomId);
        if (taskRef && !get('SELECT 1 FROM tasks WHERE room_id=? AND id=? AND (? = ? OR assignee_id=?)',roomId,taskRef,me.kind,'human',me.id)) reject(400,'Task must be authorized in this room');
        if (messageRef && !get('SELECT 1 FROM messages WHERE room_id=? AND id=?',roomId,messageRef)) reject(400,'Message must be in this room');
        if (requestId!==null) {
          const previous = get('SELECT decision_id,request_hash FROM decision_requests WHERE author_id=? AND request_id=?',me.id,requestId);
          if (previous) {
            if (previous.request_hash!==requestHash) reject(409,'Decision request ID is already used with different content');
            return projectWorkspaceDecision(getDecision(previous.decision_id));
          }
        }
        const decisionId = id();
        run('INSERT INTO decisions VALUES (?,?,?,?,?,?,?,?,?)',decisionId,roomId,me.id,taskRef,question,JSON.stringify(options),'pending',null,now());
        if (requestId!==null || messageRef!==null) run('INSERT INTO decision_requests VALUES (?,?,?,?,?)',decisionId,me.id,requestId,requestHash,messageRef);
        return projectWorkspaceDecision(getDecision(decisionId));
      });
    },
    resolveDecision(a,decisionId,input) {
      requireOwner(a);
      const response = str(input.response,'response',120);
      return tx(() => {
        const row = getDecision(decisionId);
        if (!row || row.owner_id!==a.id) reject(404,'Decision not found');
        requireMembership(a,row.room_id);
        if (!planDecisionResolution(row,response)) return projectWorkspaceDecision(row);
        run("UPDATE decisions SET response=?,status='resolved' WHERE id=?",response,decisionId);
        return projectWorkspaceDecision(getDecision(decisionId));
      });
    },
  };
}
