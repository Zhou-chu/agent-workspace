import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as workspace from '../server/workspace.mjs';

const request={clientRequestId:'request-1',body:'你好',mentions:['b','a','a'],replyTo:'thread'};
const attachment={id:'blob-1',name:'notes.txt',mime:'text/plain',kind:'file',size:6,sha256:'a'.repeat(64)};
const send=(patch={}, file=null, room='room')=>workspace.normalizeMessageSend(room,{...request,...patch},file);

test('message retry keeps the persisted digest format and ignores mention order and repeated IDs',()=>{
  const normalized=send();
  assert.deepEqual(normalized,{
    attachment:null,clientRequestId:'request-1',body:'你好',replyTo:'thread',taskRef:null,mentions:['a','b'],
    fingerprint:workspace.digest(JSON.stringify(['room','你好',['a','b'],'thread',null])),
  });
  assert.equal(normalized.fingerprint,send({clientRequestId:'another',mentions:['a','b']}).fingerprint);
  for(const patch of [{body:'other'},{replyTo:'other'},{taskRef:'task'},{mentions:['b']}])
    assert.notEqual(normalized.fingerprint,send(patch).fingerprint);
  assert.notEqual(normalized.fingerprint,send({},null,'another-room').fingerprint);
});

test('attachment retries keep byte identity and permit only attachments to omit the body',()=>{
  const normalized=send({body:undefined},attachment);
  assert.equal(normalized.body,'');
  assert.equal(normalized.fingerprint,send({body:''},{...attachment,id:'blob-2'}).fingerprint);
  assert.notEqual(normalized.fingerprint,send({body:''},{...attachment,sha256:'b'.repeat(64)}).fingerprint);
  for(const patch of [{body:undefined},{body:' '},{clientRequestId:''},{replyTo:7},{mentions:{}},{mentions:['']},{mentions:Array(17).fill('a')}])
    assert.throws(()=>send(patch),{status:400});
  assert.throws(()=>send({}, {...attachment,size:0}),{status:400});
});

test('message pages use remembered positions only in the absence of an explicit cursor',()=>{
  const page=(input,previous=null)=>workspace.normalizeMessagePage(input,previous);
  assert.deepEqual(page({}),{cursor:'0',after:0,limit:50});
  assert.deepEqual(page({},42),{cursor:'42',after:42,limit:50});
  assert.deepEqual(page({after:'0007',limit:'100'},42),{cursor:'0007',after:7,limit:100});
  assert.deepEqual(page({after:4,limit:1}),{cursor:'4',after:4,limit:1});
  for(const input of [{after:'1.5'},{after:-1},{after:'9007199254740992'},{limit:0},{limit:101},{limit:2.5}])
    assert.throws(()=>page(input),{status:400,message:'Invalid pagination'});
});

const messageRow = {
  id:'m1', room_id:'r1', author_id:'u1', author_name:'Alice', author_kind:'human',
  body:'notes', mentions:'["u2"]', reply_to:'m0', task_ref:null,
  created_at:'2026-12-18T10:00:00Z', attachment_id:'a1',
  attachment_name:'Notes.txt', attachment_mime:'text/plain', attachment_kind:'file',
  attachment_size:32, sha256:'a'.repeat(64), request_hash:'internal',
};

test('message projection preserves conversational fields and only public attachment metadata',()=>{
  assert.deepEqual(workspace.projectWorkspaceMessage(messageRow),{
    id:'m1',roomId:'r1',authorId:'u1',authorName:'Alice',authorKind:'human',
    body:'notes',mentions:['u2'],replyTo:'m0',taskRef:null,createdAt:'2026-12-18T10:00:00Z',
    attachment:{id:'a1',name:'Notes.txt',mime:'text/plain',kind:'file',size:32},
  });
  assert.equal(Object.hasOwn(workspace.projectWorkspaceMessage({...messageRow,attachment_id:null}),'attachment'),false);
});

test('retracted rows never project an old attachment and retain the timestamp',()=>{
  const retractedAt='2026-12-18T10:05:00Z';
  const projection=workspace.projectWorkspaceMessage({
    ...messageRow,body:'',mentions:'[]',reply_to:null,retracted_at:retractedAt,
  });
  assert.deepEqual([projection.body,projection.mentions,projection.replyTo,projection.retractedAt],['',[],null,retractedAt]);
  assert.equal(Object.hasOwn(projection,'attachment'),false);
});

test('a workspace page advances to the last returned message, never the lookahead',()=>{
  const page=workspace.buildWorkspaceMessagePage([
    {...messageRow,seq:21},
    {...messageRow,id:'m2',seq:34},
    {...messageRow,id:'m3',seq:35},
  ],'7',2);
  assert.deepEqual(page.messages.map(item=>item.id),['m1','m2']);
  assert.equal(page.nextCursor,'34');
  assert.equal(page.hasMore,true);
  const final=workspace.buildWorkspaceMessagePage([{...messageRow,id:'m3',seq:35}],'34',2);
  assert.equal(final.nextCursor,'35');
  assert.equal(final.hasMore,false);
});

test('an empty workspace page retains the supplied cursor exactly',()=>{
  assert.deepEqual(workspace.buildWorkspaceMessagePage([],'0007',2),{
    messages:[],nextCursor:'0007',hasMore:false,
  });
});

test('retraction policy accepts only a matching message from its author and treats repeats as no-ops',()=>{
  const plan=(row,roomId='r1',authorId='u1')=>workspace.planWorkspaceRetraction(row,roomId,authorId);
  assert.equal(plan(messageRow),true);
  assert.equal(plan({...messageRow,retracted_at:'2026-12-18T10:05:00Z'}),false);
  assert.throws(()=>plan(null),{status:404,message:'Message not found'});
  assert.throws(()=>plan(messageRow,'other'),{status:404,message:'Message not found'});
  assert.throws(()=>plan(messageRow,'r1','u2'),{status:403,message:'Only the author can retract this message'});
});

test('message target policy validates once and retains only the verified recipients',()=>{
  const alice={id:'alice',enabled:true,kind:'human'};
  const bob={id:'bob',enabled:true,kind:'human'};
  const actorReads=[],memberReads=[],threadReads=[],taskReads=[];
  const readers={
    findActor:id=>{actorReads.push(id);return {alice,bob}[id];},
    hasMember:(room,id)=>{memberReads.push([room,id]);return true;},
    findThread:id=>{threadReads.push(id);return {room_id:'r1',reply_to:null};},
    hasTask:(room,id)=>{taskReads.push([room,id]);return true;},
  };
  assert.deepEqual(workspace.resolveWorkspaceMessageTargets('r1',{
    mentions:['alice','bob'],replyTo:'m0',taskRef:'t0',
  },readers),[alice,bob]);
  assert.deepEqual([actorReads,memberReads,threadReads,taskReads],[
    ['alice','bob'],[['r1','alice'],['r1','bob']],['m0'],[['r1','t0']],
  ]);
  assert.deepEqual(workspace.resolveWorkspaceMessageTargets('r1',{
    mentions:[],replyTo:null,taskRef:null,
  },{}),[]);
});

test('message target policy stops at the first invalid target before reading later references',()=>{
  const input={mentions:['alice'],replyTo:'m0',taskRef:'t0'};
  const fail=()=>assert.fail('unexpected read');
  const valid={findActor:()=>({id:'alice',enabled:true}),hasMember:()=>true,
    findThread:()=>({room_id:'r1',reply_to:null}),hasTask:()=>true};
  for(const readers of [
    {...valid,findActor:()=>null,hasMember:fail,findThread:fail,hasTask:fail},
    {...valid,findActor:()=>({enabled:false}),hasMember:fail,findThread:fail,hasTask:fail},
    {...valid,hasMember:()=>false,findThread:fail,hasTask:fail},
  ]) assert.throws(()=>workspace.resolveWorkspaceMessageTargets('r1',input,readers),
    {status:400,message:'Mention target is not an enabled room member'});
  for(const root of [null,{room_id:'r2',reply_to:null},{room_id:'r1',reply_to:'parent'}])
    assert.throws(()=>workspace.resolveWorkspaceMessageTargets('r1',input,{
      ...valid,findThread:()=>root,hasTask:fail,
    }),{status:400,message:'Reply must refer to a root message in this room'});
  assert.throws(()=>workspace.resolveWorkspaceMessageTargets('r1',input,{...valid,hasTask:()=>false}),
    {status:400,message:'Task must belong to this room'});
});

// Message history policy against ordinary in-memory dependencies.
test('history verifies room membership before fetching a thread or messages', () => {
  const error = new Error('membership required');
  const history = workspace.createWorkspaceHistoryPolicy({
    requireMembership() { throw error; },
    findThread() { assert.fail('thread fetched without membership'); },
    readMessages() { assert.fail('messages fetched without membership'); },
  });
  assert.throws(() => history({ id: 'alice', kind: 'human' }, 'general', { thread: 'root' }), error);
});

test('human history forwards the requested page and returns a stable next cursor without saving it', () => {
  const human = { id: 'alice', kind: 'human' }, events = [];
  const row = seq => ({ id: 'm' + seq, room_id: 'general', body: 'hello', mentions: '[]', seq });
  const history = workspace.createWorkspaceHistoryPolicy({
    requireMembership: (...args) => events.push(args),
    findThread: id => (events.push(id), { room_id: 'general', reply_to: null }),
    loadCursor() { assert.fail('human cursor loaded'); },
    saveCursor() { assert.fail('human cursor saved'); },
    readMessages: args => (events.push(args), [row(4), row(5)]),
  });
  const p = history(human, 'general', { after: '3', limit: 1, thread: 'root' });
  assert.deepEqual(events, [[human, 'general'], 'root', { roomId: 'general', thread: 'root', after: 3, limit: 2 }]);
  assert.deepEqual(p.messages.map(m => m.id), ['m4']);
  assert.equal(p.nextCursor, '4');
  assert.equal(p.hasMore, true);
});

test('history reports a missing thread without fetching replies', () => {
  const history = workspace.createWorkspaceHistoryPolicy({
    requireMembership() {}, findThread: () => null,
    readMessages() { assert.fail('read after missing thread'); },
  });
  assert.throws(() => history({ id: 'alice', kind: 'human' }, 'general', { thread: 'missing' }), { status: 404 });
});

test('ordinary history cursor remains unchanged for an empty page', () => {
  const history = workspace.createWorkspaceHistoryPolicy({ requireMembership() {}, readMessages: () => [] });
  assert.deepEqual(history({ id: 'alice', kind: 'human' }, 'general', { after: '12' }),
    { messages: [], nextCursor: '12', hasMore: false });
});

test('history rejects invalid pagination before querying and rejects named consumer for humans', () => {
  const history = workspace.createWorkspaceHistoryPolicy({
    requireMembership() {},
    readMessages() { assert.fail('invalid history query'); },
    loadCursor() { assert.fail('human cursor loaded'); },
  });
  const user = { id: 'alice', kind: 'human' };
  assert.throws(() => history(user, 'general', { limit: 0 }), { status: 400 });
  assert.throws(() => history(user, 'general', { consumer: 'desktop' }), { status: 400 });
});

test('a named chat consumer resumes its own history and saves only a delivered page', () => {
  const reads = [], writes = [];
  const history = workspace.createWorkspaceHistoryPolicy({
    requireMembership() {},
    loadCursor: key => (reads.push(key), 12),
    readMessages: ({ after }) => after === 12
      ? [{ id: 'm13', room_id: 'general', body: 'hello', mentions: '[]', seq: 13 }] : [],
    saveCursor: (...args) => writes.push(args),
  });
  const user = { id: 'helper', kind: 'agent' };
  const key = { actorId: 'helper', consumer: 'desktop', roomId: 'general', thread: '' };
  assert.equal(history(user, 'general', { consumer: 'desktop' }).nextCursor, '13');
  assert.equal(history(user, 'general', { consumer: 'desktop', after: '13' }).nextCursor, '13');
  assert.deepEqual(reads, [key, key]);
  assert.deepEqual(writes, [[key, 13]]);
});

test('withdrawal clears content and related records in one transaction, then projects stored state', () => {
  const events=[], actor={id:'alice'}, before={id:'m1',room_id:'general',author_id:'alice',body:'hello',mentions:'["bob"]',attachment_id:'pic'};
  const after={...before,body:'',mentions:'[]',retracted_at:'stamp'};
  let reads=0;
  const retract=workspace.createWorkspaceRetractionPolicy({
    transaction(fn) { events.push('begin'); const result=fn(); events.push('commit'); return result; },
    requireMembership(a,room) { events.push(['membership',a.id,room]); },
    getMessage(id) { events.push(['read',id]); return reads++ ? after : before; },
    now() { events.push('clock'); return 'stamp'; },
    clearMessage(id,stamp) { events.push(['clear',id,stamp]); },
    removeAttachment(id) { events.push(['remove',id]); },
    cancelReminders(id) { events.push(['cancel',id]); },
  });
  const result=retract(actor,'general','m1');
  assert.deepEqual(events,['begin',['membership','alice','general'],['read','m1'],'clock',['clear','m1','stamp'],['remove','m1'],['cancel','m1'],['read','m1'],'commit']);
  assert.equal(result.body,'');
  assert.deepEqual(result.mentions,[]);
  assert.equal(result.retractedAt,'stamp');
  assert.equal(Object.hasOwn(result,'attachment'),false);
});

test('repeat withdrawal returns the original timestamp without mutating related records', () => {
  const unexpected=()=>assert.fail('repeat withdrawal mutated data');
  const row={id:'m1',room_id:'general',author_id:'alice',body:'',mentions:'[]',retracted_at:'original'};
  const retract=workspace.createWorkspaceRetractionPolicy({
    transaction:fn=>fn(), requireMembership(){}, getMessage:()=>row,
    now:unexpected, clearMessage:unexpected, removeAttachment:unexpected, cancelReminders:unexpected,
  });
  assert.equal(retract({id:'alice'},'general','m1').retractedAt,'original');
});

test('failed withdrawal mutation propagates out of the transaction without returning a receipt', () => {
  const error=new Error('related record removal failed'), events=[];
  const retract=workspace.createWorkspaceRetractionPolicy({
    transaction(fn) { try { const result=fn(); events.push('commit'); return result; } catch (err) { events.push('abort'); throw err; } },
    requireMembership(){}, getMessage(){ events.push('read'); return {id:'m1',room_id:'general',author_id:'alice'}; },
    now:()=> 'stamp', clearMessage(){ events.push('clear'); }, removeAttachment(){ throw error; },
    cancelReminders(){ assert.fail('continued after failure'); },
  });
  assert.throws(()=>retract({id:'alice'},'general','m1'),error);
  assert.deepEqual(events,['read','clear','abort']);
});

test('only the room member who authored the message gets a withdrawal receipt', () => {
  const unexpected=()=>assert.fail('unauthorized withdrawal attempted a write');
  const transaction=fn=>fn(), getMessage=()=>({id:'m1',room_id:'general',author_id:'alice'});
  const retract=workspace.createWorkspaceRetractionPolicy({
    transaction, getMessage,
    requireMembership(a){ if(a.id==='outsider') workspace.reject(404,'Room not found'); },
    now:unexpected, clearMessage:unexpected, removeAttachment:unexpected, cancelReminders:unexpected,
  });
  assert.throws(()=>retract({id:'outsider'},'general','m1'),{status:404,message:'Room not found'});
  assert.throws(()=>retract({id:'bob'},'general','m1'),{status:403,message:'Only the author can retract this message'});
  assert.throws(()=>retract({id:'alice'},'other','m1'),{status:404,message:'Message not found'});
});

test('identical message retry reads the existing receipt without inserting, notifying or changing its timestamp',()=>{
  const events=[], actor={id:'alice'};
  const input={clientRequestId:'send1',body:'Hello'};
  const receipt={id:'m1',room_id:'general',body:'Hello',mentions:'[]',created_at:'before',request_hash:workspace.normalizeMessageSend('general',input).fingerprint};
  const no=()=>assert.fail('retry produced new side effects');
  const send=workspace.createWorkspaceSendPolicy({
    transaction:fn=>fn(),
    requireMembership:(a,r)=>events.push([a.id,r]),
    readActor:id=>(events.push(id),actor),
    findReceipt:(id,key)=>(events.push([id,key]),receipt),
    resolveRecipients:no,makeId:no,writeMessage:no,writeAttachment:no,recordRecipients:no,getMessage:no,
  });
  assert.equal(send(actor,'general',input).createdAt,'before');
  assert.deepEqual(events,[['alice','general'],'alice',['alice','send1']]);
  assert.throws(()=>send(actor,'general',{...input,body:'Different text'}),{status:409});
});

test('sending validates room membership and input before resolving side effects',()=>{
  const no=()=>assert.fail('send read or write occurred');
  const send=workspace.createWorkspaceSendPolicy({
    transaction:fn=>fn(), requireMembership(){workspace.reject(404,'Room not found'); },
    readActor:no, findReceipt:no, resolveRecipients:no, writeMessage:no, recordRecipients:no,
  });
  assert.throws(()=>send({id:'alice'},'general',{clientRequestId:'send1',body:'Hello'}),{status:404});
  assert.throws(()=>send({id:'alice'},'general',{clientRequestId:'send1',body:'  '}),{status:400});
});

test('normal send writes the message and optional media before recording recipients and projecting the receipt',()=>{
  const actor={id:'alice'}, events=[], recipients=[{id:'bob',kind:'human'}], saved={id:'m1',room_id:'general',body:'hello',mentions:'["bob"]'};
  const send=workspace.createWorkspaceSendPolicy({
    transaction(fn){events.push('begin');const receipt=fn();events.push('commit');return receipt;},
    requireMembership:(a,r)=>events.push(['membership',a.id,r]),
    readActor:()=>actor,findReceipt:()=>null,
    resolveRecipients:(room,refs)=>(events.push(['resolve',room,refs]),recipients),
    makeId:()=> 'm1',now:()=> 'stamp',
    writeMessage:message=>events.push(['message',message.msgId,message.body,message.mentions]),
    writeAttachment:(msgId,item)=>events.push(['attachment',msgId,item.id]),
    recordRecipients:({msgId,recipients,sender})=>events.push(['recipients',msgId,recipients[0].id,sender.id]),
    getMessage:id=>(events.push(['read',id]),saved),
  });
  const input={clientRequestId:'send1',body:'hello',mentions:['bob','bob']};
  assert.equal(send(actor,'general',input,attachment).id,'m1');
  assert.deepEqual(events,['begin',['membership','alice','general'],['resolve','general',{mentions:['bob'],replyTo:null,taskRef:null}],
    ['message','m1','hello',['bob']],['attachment','m1',attachment.id],['recipients','m1','bob','alice'],['read','m1'],'commit']);
  events.length=0;
  assert.equal(send(actor,'general',input).id,'m1');
  assert.equal(events.some(e=>Array.isArray(e)&&e[0]==='attachment'),false);
});

test('media write failure is propagated out of the transaction without notifying or returning success',()=>{
  const failure=new Error('attachment write failed'), events=[];
  const send=workspace.createWorkspaceSendPolicy({
    transaction(fn){try{const result=fn();events.push('commit');return result;}catch(e){events.push('abort');throw e;}},
    requireMembership(){},readActor:()=>({id:'alice'}),findReceipt:()=>null,resolveRecipients:()=>[],
    makeId:()=> 'm1',now:()=> 'stamp',writeMessage:()=>events.push('message'),writeAttachment(){throw failure;},
    recordRecipients(){assert.fail('notified after failed write');},getMessage(){assert.fail('success after failed write');},
  });
  assert.throws(()=>send({id:'alice'},'general',{clientRequestId:'send1',body:'hello'},attachment),failure);
  assert.deepEqual(events,['message','abort']);
});
