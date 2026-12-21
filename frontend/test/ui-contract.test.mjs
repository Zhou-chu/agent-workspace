import test from 'node:test';
import assert from 'node:assert/strict';
import * as chatModel from '../public/chat-model.mjs';
import { createAttachmentSender, beginVoiceCapture, beginDraftSend, completeDraftSend, requireTextSendReceipt, requireAttachmentReceipt, requireRetractionReceipt, createReadAcknowledger, requireReadReceipt, createRoomRefresher, createChatEventHandler, applyRoomSnapshot, collectRoomPages, contactAction, requireDirectRoomReceipt, contactReceiptNotice, createChatPayload, mergeMessages, chooseRoom, createChatMemberToggle, createRoomListApply, readCursorInChatViewport, visibleReadCursor, humanTime, stateLabel, messagePresentation, messageFeedRows, roomPresentation, groupInviteSummary, emptyChatPresentation, isSendShortcut } from '../public/chat-model.mjs';

test('ordinary text and ordinary replies cannot implicitly wake an agent', () => {
  assert.deepEqual(createChatPayload({ body: ' @agent ?', replyTo: 'old' }, 'id'), {
    clientRequestId: 'id', body: '@agent ?', mentions: [], replyTo: 'old',
  });
});
test('only explicitly selected actor IDs become de-duplicated mentions', () => {
  assert.deepEqual(createChatPayload({ body: 'go', mentions: new Set(['a1', 'a2', 'a1']) }, 'id'), {
    clientRequestId: 'id', body: 'go', mentions: ['a1', 'a2'],
  });
  assert.throws(() => createChatPayload({ body: ' ' }, 'id'), /消息/);
});
test('newly read messages are merged idempotently without disturbing order', () => {
  const a = { id: 'a', body: 'once' };
  const b = { id: 'b', body: 'twice' };
  assert.deepEqual(mergeMessages([a], [a, b]), [a, b]);
});
test('stale mobile room IDs fall back to an authorized available room', () => {
  const rooms = [{ id: 'default' }, { id: 'second' }];
  assert.equal(chooseRoom(rooms, 'second'), 'second');
  assert.equal(chooseRoom(rooms, 'forbidden'), 'default');
  assert.equal(chooseRoom([], 'forbidden'), null);
});

test('offline room catch-up advances over all pages and preserves one copy of each message', async () => {
  const overlapping = {id:'second',body:'retained'};
  const pages = new Map([
    [null,{messages:[{id:'first'},overlapping],nextCursor:'2',hasMore:true}],
    ['2',{messages:[overlapping,{id:'third'}],nextCursor:'3',hasMore:true}],
    ['3',{messages:[{id:'fourth'}],nextCursor:'4',hasMore:false}],
  ]);
  const requested=[];
  const result=await collectRoomPages(async cursor=>{requested.push(cursor);return pages.get(cursor);},null,[],()=>true);
  assert.deepEqual(requested,[null,'2','3']);
  assert.deepEqual(result,{messages:[{id:'first'},overlapping,{id:'third'},{id:'fourth'}],nextCursor:'4',hasMore:false});
});

test('room catch-up rejects a stuck cursor and discards a superseded conversation', async () => {
  await assert.rejects(collectRoomPages(async ()=>({messages:[{id:'one'}],nextCursor:'5',hasMore:true}),'5',[],()=>true),/分页/);
  assert.equal(await collectRoomPages(async ()=>({messages:[{id:'one'}],nextCursor:'6',hasMore:false}),'5',[],()=>false),null);
});

test('a read boundary requires actual rendered data in the foreground conversation at the bottom', () => {
  const visible={active:true,focused:true,visible:true,conversationVisible:true,atBottom:true,thread:false,cursor:'9',rendered:3};
  assert.equal(visibleReadCursor(visible),'9');
  for (const key of ['active','focused','visible','conversationVisible','atBottom']) {
    assert.equal(visibleReadCursor({...visible,[key]:false}),null,key);
  }
  assert.equal(visibleReadCursor({...visible,thread:true}),null);
  assert.equal(visibleReadCursor({...visible,rendered:0}),null);
  assert.equal(visibleReadCursor({...visible,cursor:'0'}),null);
});

test('friend request actions never open a DM until explicit confirmation', () => {
  assert.deepEqual(['none','incoming','outgoing','friend','unknown'].map(contactAction),[
    {path:'/api/contacts/request',label:'发起好友申请'},
    {path:'/api/contacts/accept',label:'接受好友申请'},
    null,
    {path:'/api/direct',label:'发消息'},
    null,
  ]);
});

test('room catch-up preserves old entries and cursor when an empty terminal page arrives',async()=>{
  const previous=[{id:'one',body:'stored'}];
  assert.deepEqual(await collectRoomPages(async()=>({messages:[],hasMore:false}),'4',previous,()=>true),{messages:previous,nextCursor:'4',hasMore:false});
  await assert.rejects(collectRoomPages(async()=>({messages:[],hasMore:true}),'4',previous,()=>true),/分页/);
});

test('switching conversation while page is in flight discards the response',async()=>{
  let active=true;
  const result=await collectRoomPages(async()=>{active=false;return {messages:[{id:'previous-room'}],nextCursor:'2',hasMore:false};},'1',[],()=>active);
  assert.equal(result,null);
});

test('task links remain explicit and read cursors cannot be numeric',()=>{
  assert.deepEqual(createChatPayload({body:' linked result ',taskRef:'task1'},'request'),{clientRequestId:'request',body:'linked result',mentions:[],taskRef:'task1'});
  assert.throws(()=>createChatPayload({body:7},'request'),/消息/);
  const foreground={active:true,focused:true,visible:true,conversationVisible:true,atBottom:true,thread:false,rendered:1};
  assert.equal(visibleReadCursor({...foreground,cursor:12}),null);
  assert.equal(visibleReadCursor({...foreground,cursor:'bad'}),null);
});

test('task list timestamps are readable in the local time zone and empty when unavailable',()=>{
  const value='2026-12-03T07:30:00Z';
  const expected=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
  assert.equal(humanTime(value),expected);
  for(const v of [null,undefined,'','invalid']) assert.equal(humanTime(v),'');
});
test('task and decision states use consistent Chinese labels',()=>{
  const expected={open:'待处理',pending:'待处理',resolved:'已处理',in_progress:'处理中',review_requested:'待验收',accepted:'已验收',queued:'已排队',planned:'已登记',running:'运行中',completed:'已完成',cancelled:'已取消',offline:'离线',online:'在线',blocked:'受阻',expired:'已失效',idle:'空闲',failed:'失败'};
  for(const [state,label] of Object.entries(expected)) assert.equal(stateLabel(state),label);
  assert.equal(stateLabel('future-state'),'future-state');
  assert.equal(stateLabel(null),'未知');
  assert.equal(stateLabel(undefined),'未知');
});

test('message presentation derives local date, time, and readable sender initials',()=>{
  const createdAt='2026-12-03T07:30:00Z';
  const date=new Date(createdAt);
  assert.deepEqual(messagePresentation({createdAt,authorName:'周楚',authorKind:'human'}),{
    author:'周楚',agent:false,avatar:'周',
    time:new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit'}).format(date),
    day:new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric'}).format(date),
    datetime:date.toISOString(),
  });
});
test('historical sender data is displayed when present and missing time is not displayed',()=>{
  assert.deepEqual(messagePresentation({author:{name:'Study helper',kind:'agent'}}),{
    author:'Study helper',agent:true,avatar:'S',time:'',day:null,datetime:null,
  });
  assert.deepEqual(messagePresentation({createdAt:'invalid'}),{
    author:'成员',agent:false,avatar:'成',time:'',day:null,datetime:null,
  });
  assert.equal(messagePresentation({authorName:'😀'}).avatar,'😀');
  assert.equal(messagePresentation({authorName:'  '}).avatar,'成');
});

test('feed day dividers preserve message order and group adjacent messages on the same day',()=>{
  const messages=[
    {id:'a',createdAt:'2026-12-01T12:00:00',authorName:'Alice'},
    {id:'b',createdAt:'2026-12-01T13:00:00',authorName:'Bob'},
    {id:'c',createdAt:'2026-12-02T12:00:00',authorName:'Alice'},
  ];
  const rows=[...messageFeedRows(messages)];
  assert.deepEqual(rows.map(row=>row.message),messages);
  assert.deepEqual(rows.map(row=>row.day),[messagePresentation(messages[0]).day,null,messagePresentation(messages[2]).day]);
  assert.deepEqual(rows.map(row=>row.presentation),messages.map(messagePresentation));
});
test('empty feeds and historical messages without timestamps have no fabricated day divider',()=>{
  assert.deepEqual([...messageFeedRows([])],[]);
  const messages=[{id:'a',authorName:'Alice'},{id:'b',createdAt:'2026-12-01T12:00:00'}];
  const rows=[...messageFeedRows(messages)];
  assert.equal(rows[0].day,null);
  assert.equal(rows[1].day,messagePresentation(messages[1]).day);
});

test('direct room uses peer name and caps visual unread counts without losing the accessible count',()=>{
  assert.deepEqual(roomPresentation({id:'dm',kind:'direct',name:'Direct',peer:{name:'Alice'},unread:135},2,'dm'),{
    name:'Alice',glyph:'chat',current:'true',unread:135,badgeId:'chat-unread-2',badge:'99+',accessibleCount:'135 条未读消息',
  });
});
test('group room displays its name and no badge for absent or invalid unread counts',()=>{
  for(const unread of [undefined,0,-1,1.5,'2']) {
    assert.deepEqual(roomPresentation({id:'g',name:'Study',kind:'group',unread},0,'dm'),{
      name:'Study',glyph:'hash',current:null,unread:0,badgeId:null,badge:null,accessibleCount:null,
    });
  }
  assert.equal(roomPresentation({id:'g',name:'Study',unread:99},0,'g').badge,'99');
});

test('group invitation summary distinguishes a created room with partial invite failure',()=>{
  assert.deepEqual(groupInviteSummary([{status:'fulfilled'},{status:'rejected'},{status:'fulfilled'}]),{
    failed:1,sent:2,notice:'群聊已创建，1 个邀请未确认。可在群成员面板核对后重试。',
  });
  assert.equal(groupInviteSummary([{status:'rejected'},{status:'rejected'}]).sent,0);
});
test('group creation without invitations and complete invitation success need no failure notice',()=>{
  assert.deepEqual(groupInviteSummary([]),{failed:0,sent:0,notice:''});
  assert.deepEqual(groupInviteSummary([{status:'fulfilled'}]),{failed:0,sent:1,notice:''});
});

test('empty private and managed group chats show their own invitation to start messaging',()=>{
  assert.deepEqual(emptyChatPresentation({direct:true}),{glyph:'hash',title:'这里还没有消息',hint:'写一条消息开始私聊。'});
  assert.deepEqual(emptyChatPresentation({managed:true}),{glyph:'hash',title:'这里还没有消息',hint:'写一条消息开始群聊。'});
});
test('thread empty state takes precedence over chat type and collaboration copy stays explicit',()=>{
  assert.deepEqual(emptyChatPresentation({thread:{id:'root'},direct:true,managed:true}),{glyph:'thread',title:'还没有回复',hint:'写一条回复，继续当前讨论。'});
  assert.deepEqual(emptyChatPresentation({}),{glyph:'hash',title:'这里还没有消息',hint:'写一条消息开始协作。需要对方接手时，再选中 @ 成员。'});
});

test('message shortcut respects IME composition, disabled send and explicit modifiers', () => {
  const enter = { key: 'Enter', isComposing: false };
  assert.equal(isSendShortcut({...enter, ctrlKey:true}, false), true);
  assert.equal(isSendShortcut({...enter, metaKey:true}, false), true);
  assert.equal(isSendShortcut(enter, false), false);
  assert.equal(isSendShortcut({...enter, ctrlKey:true, isComposing:true}, false), false);
  assert.equal(isSendShortcut({...enter, ctrlKey:true}, true), false);
  assert.equal(isSendShortcut({...enter, key:'Escape', ctrlKey:true}, false), false);
});


test('read receipts serialize requests and catch up to the latest visible message', async () => {
  let visible = '4';
  const calls = [], pending = [], accepted = [];
  const observe = createReadAcknowledger({
    visibleCursor: () => visible,
    send: cursor => { calls.push(cursor); return new Promise(resolve => pending.push(resolve)); },
    onAccepted: cursor => accepted.push(cursor),
    onError: assert.fail,
  });
  const first = observe();
  visible = '5';
  await observe();
  visible = '6';
  assert.deepEqual(calls, ['4']);
  pending.shift()('4');
  await first;
  assert.deepEqual(calls, ['4', '6']);
  pending.shift()('6');
  await new Promise(resolve => setImmediate(resolve));
  await observe();
  assert.deepEqual(calls, ['4', '6']);
  assert.deepEqual(accepted, ['4', '6']);
});

test('a newer server read receipt avoids replaying a cursor already read on another device', async () => {
  let visible = '4';
  const firstReceipt = Promise.withResolvers();
  const sent = [], accepted = [];
  const observe = createReadAcknowledger({
    visibleCursor: () => visible,
    async send(cursor) {
      sent.push(cursor);
      const receipt = cursor === '4' ? await firstReceipt.promise : {roomId:'dm',cursor};
      return requireReadReceipt(receipt,'dm',cursor);
    },
    onAccepted: cursor => accepted.push(cursor),
    onError: assert.fail,
  });
  const first = observe();
  visible = '6';
  await observe();
  firstReceipt.resolve({roomId:'dm',cursor:'7'});
  await first;
  await observe();
  assert.deepEqual(sent,['4']);
  assert.deepEqual(accepted,['7']);
  visible = '8';
  await observe();
  assert.deepEqual(sent,['4','8']);
  assert.deepEqual(accepted,['7','8']);
});

test('a failed read receipt waits for a new observation and cannot retry a hidden conversation', async () => {
  let visible = '4';
  let fail = true;
  const calls = [], errors = [];
  const observe = createReadAcknowledger({
    visibleCursor: () => visible,
    send: async cursor => { calls.push(cursor); if (fail) throw new Error('Network unavailable'); return cursor; },
    onAccepted: () => {},
    onError: error => errors.push(error.message),
  });
  await observe();
  assert.deepEqual(calls, ['4']);
  assert.deepEqual(errors, ['Network unavailable']);
  visible = null;
  await observe();
  assert.deepEqual(calls, ['4']);
  visible = '4';
  fail = false;
  await observe();
  await observe();
  assert.deepEqual(calls, ['4', '4']);
});


test('accepted text clears only the exact draft that was sent', () => {
  const draft = {body:' First message ',mentions:new Set(['alice']),replyTo:'reply',retry:null};
  const {payload, receipt} = beginDraftSend(draft, ()=>'first-id');
  assert.deepEqual(payload, {body:'First message',mentions:['alice'],replyTo:'reply',clientRequestId:'first-id'});
  assert.equal(completeDraftSend(draft, receipt, 'thread'), true);
  assert.deepEqual(draft, {body:'', mentions:new Set(), replyTo:'thread', retry:null});
});

test('a receipt does not erase the next message typed during a slow send', () => {
  const draft = {body:'First message',mentions:new Set(),replyTo:null,retry:null};
  const {receipt} = beginDraftSend(draft, ()=>'first-id');
  draft.body = 'Next message';
  draft.mentions.add('bob');
  assert.equal(completeDraftSend(draft, receipt, null), false);
  assert.equal(draft.body, 'Next message');
  assert.deepEqual([...draft.mentions], ['bob']);
  assert.equal(draft.retry, null);
});

test('an unchanged retry keeps its identity and a stale receipt cannot clear a later attempt', () => {
  const draft = {body:'Retry message',mentions:new Set(),replyTo:null,retry:null};
  const first = beginDraftSend(draft, ()=>'first-id');
  const retry = beginDraftSend(draft, ()=>'unused');
  assert.equal(retry.payload.clientRequestId, 'first-id');
  assert.equal(completeDraftSend(draft, first.receipt, null), false);
  assert.equal(draft.retry, retry.receipt);
  draft.replyTo = 'new-target';
  const revised = beginDraftSend(draft, ()=>'revised-id');
  assert.equal(revised.payload.clientRequestId, 'revised-id');
  assert.equal(completeDraftSend(draft, retry.receipt, null), false);
  assert.equal(draft.replyTo, 'new-target');
});


function voiceFixture(start = () => {}, stop = () => {}) {
  const subscribers = new Map();
  const dispatch = (type, event) => subscribers.get(type)?.(event);
  const recorder = {
    state: 'inactive',
    addEventListener(type, handler) { subscribers.set(type, handler); },
    start() { start(); this.state = 'recording'; },
    stop() { stop(); this.state = 'inactive'; dispatch('stop'); },
  };
  const events = [];
  let timer;
  const capture = () => beginVoiceCapture({
    recorder,
    stream: {getTracks: () => [{stop: () => events.push('track-stopped')}]},
    schedule: (handler, duration) => { timer = handler; events.push(duration); return 1; },
    cancelTimer: id => events.push(['timer-cleared', id]),
    onReady: chunks => events.push(['ready', chunks]),
    onError: () => events.push('error'),
  });
  return {capture, dispatch, events, timeout: () => timer()};
}

test('voice timeout sends exactly one complete recording and releases the microphone', () => {
  const f = voiceFixture(), handle = f.capture(), chunk = {size:4};
  f.dispatch('dataavailable', {data:{size:0}});
  f.dispatch('dataavailable', {data:chunk});
  f.timeout();
  handle.cancel();
  assert.deepEqual(f.events, [120000,['timer-cleared',1],'track-stopped',['ready',[chunk]]]);
});

test('voice error or navigation never publishes buffered audio when stop follows', () => {
  for (const action of ['error','cancel']) {
    const f = voiceFixture(), handle = f.capture();
    f.dispatch('dataavailable',{data:{size:4}});
    if (action === 'error') f.dispatch('error');
    else handle.cancel();
    f.dispatch('stop');
    assert.deepEqual(f.events, [120000,['timer-cleared',1],'track-stopped',...(action === 'error'?['error']:[])]);
  }
});

test('a browser error while stopping voice releases the microphone and never publishes partial audio', () => {
  for (const action of ['stop','timeout','cancel']) {
    const f = voiceFixture(undefined, () => { throw Error('recorder could not stop'); });
    const handle = f.capture();
    f.dispatch('dataavailable',{data:{size:4}});
    assert.doesNotThrow(() => action === 'timeout' ? f.timeout() : handle[action]());
    f.dispatch('stop');
    handle.stop();
    assert.deepEqual(f.events, [120000,['timer-cleared',1],'track-stopped',...(action==='cancel'?[]:['error'])]);
  }
});

test('microphone tracks are released even if the recorder cannot start', () => {
  const f = voiceFixture(() => {throw Error('cannot start');});
  assert.throws(f.capture,/cannot start/);
  assert.deepEqual(f.events,['track-stopped']);
});

test('read receipts never send an older cursor after a timeline refresh', async () => {
  let visible = '10';
  let resolveFirst;
  const sent = [];
  const observe = createReadAcknowledger({
    visibleCursor: () => visible,
    send: cursor => {
      sent.push(cursor);
      return cursor === '10' ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve(cursor);
    },
    onAccepted: () => {},
    onError: assert.fail,
  });
  const first = observe();
  visible = '9';
  resolveFirst('10');
  await first;
  await observe();
  assert.deepEqual(sent, ['10']);
  visible = '11';
  await observe();
  assert.deepEqual(sent, ['10', '11']);
});

test('group refresh stops at its existing message budget and preserves explicit paging', async () => {
  const requested=[];
  const result=await collectRoomPages(async cursor=>{
    requested.push(cursor);
    return cursor===null
      ? {messages:[{id:'one'},{id:'two'}],nextCursor:'2',hasMore:true}
      : {messages:[{id:'three'},{id:'four'}],nextCursor:'4',hasMore:true};
  },null,[],()=>true,{maxMessages:3});
  assert.deepEqual(requested,[null,'2']);
  assert.deepEqual(result,{messages:[{id:'one'},{id:'two'},{id:'three'},{id:'four'}],nextCursor:'4',hasMore:true});
});

test('a bounded refresh rejects an empty intermediate page rather than issuing repeated reads', async () => {
  let requests=0;
  await assert.rejects(collectRoomPages(async ()=>{
    requests++;
    return {messages:[],nextCursor:String(requests),hasMore:requests<3};
  },null,[],()=>true,{maxMessages:60}),/分页/);
  assert.equal(requests,1);
});

test('a bounded refresh rejects a repeated cursor even if the page meets the budget', async () => {
  await assert.rejects(collectRoomPages(async ()=>({messages:[{id:'one'}],nextCursor:'7',hasMore:true}),
    '7',[],()=>true,{maxMessages:1}),/分页/);
});

function attachmentFixture(upload) {
  const events=[];
  let active=true, sequence=0, retry;
  const send=createAttachmentSender({
    current:()=>active, nextRequestId:()=>String(++sequence), upload,
    onPending:()=>events.push('pending'), onConfirmed:()=>events.push('confirmed'),
    refresh:()=>events.push('refresh'), onExpired:()=>events.push('login'),
    onUnconfirmed:(_error,again)=>{events.push('unconfirmed');retry=again;},
  });
  return {send,events,leave(){active=false;},retry:()=>retry()};
}
test('retry reuses the same attachment bytes, kind and request identity', async()=>{
  const calls=[], file={name:'notes.txt'};
  const h=attachmentFixture(async(...args)=>{calls.push(args);if(calls.length===1) throw Error('receipt not confirmed');});
  await h.send(file,'file');
  assert.deepEqual(h.events,['pending','unconfirmed']);
  await h.retry();
  assert.deepEqual(calls,[[file,'file','1'],[file,'file','1']]);
  assert.deepEqual(h.events,['pending','unconfirmed','pending','confirmed','refresh']);
  await h.send(file,'file');
  assert.deepEqual(calls.at(-1),[file,'file','2']);
});
test('a newer successful upload does not remove the retry for another attachment', async()=>{
  const statuses=new Map(), jobs=new Map();
  let sequence=0;
  const send=createAttachmentSender({
    current:()=>true,nextRequestId:()=>String(++sequence),
    upload:(_file,_kind,id)=>new Promise((resolve,reject)=>jobs.set(id,{resolve,reject})),
    onPending:id=>statuses.set(id,'sending'),
    onConfirmed:id=>statuses.delete(id),refresh:()=>{},
    onUnconfirmed:(_error,again,id)=>statuses.set(id,again),
  });
  const first=send({name:'first.png'},'image');
  const second=send({name:'second.txt'},'file');
  jobs.get('1').reject(Error('receipt missing'));
  await first;
  jobs.get('2').resolve();
  await second;
  assert.equal(typeof statuses.get('1'),'function');
  assert.equal(statuses.has('2'),false);
  const retry=statuses.get('1')();
  jobs.get('1').resolve();
  await retry;
  assert.equal(statuses.size,0);
});

test('expired attachment authentication offers login rather than a retry', async()=>{
  const h=attachmentFixture(async()=>{throw Object.assign(Error('Expired'),{status:401});});
  await h.send({name:'notes.txt'},'file');
  assert.deepEqual(h.events,['pending','login']);
});
test('a file picker cancellation and a stale room never start a new upload', async()=>{
  const h=attachmentFixture(async()=>assert.fail('unexpected upload'));
  await h.send(undefined,'image');
  h.leave();
  await h.send({name:'figure.png'},'image');
  assert.deepEqual(h.events,[]);
});
test('late upload resolution does not change the current conversation status', async()=>{
  let done;
  const h=attachmentFixture(()=>new Promise(resolve=>{done=resolve;}));
  const uploading=h.send({name:'voice.webm'},'voice');
  h.leave();
  done();
  await uploading;
  assert.deepEqual(h.events,['pending']);
});
test('late upload rejection does not open login or a retry in the next room', async()=>{
  let fail;
  const h=attachmentFixture(()=>new Promise((_resolve,reject)=>{fail=reject;}));
  const uploading=h.send({name:'voice.webm'},'voice');
  h.leave();
  fail(Object.assign(Error('Expired'),{status:401}));
  await uploading;
  assert.deepEqual(h.events,['pending']);
});

test('a history refresh failure after a verified upload never creates a resend action', async()=>{
  for(const status of [401,503]) {
    const events=[];
    const failure=Object.assign(Error('history unavailable'),{status});
    const send=createAttachmentSender({
      current:()=>true,nextRequestId:()=> 'request',upload:async()=>{},
      onPending:()=>events.push('pending'), onConfirmed:()=>events.push('confirmed'),
      refresh:async()=>{throw failure;},
      onExpired:()=>events.push('login'),
      onRefreshError:error=>events.push(error),
      onUnconfirmed:()=>events.push('retry'),
    });
    await send({name:'notes.txt'},'file');
    assert.deepEqual(events,['pending','confirmed',status===401?'login':failure]);
  }
});

test('room refresh serializes requests and ignores intermediate room lists when another refresh is queued', async () => {
  const resolvers=[], applied=[];
  const refresh=createRoomRefresher({
    active:()=>true,
    load:()=>new Promise(resolve=>resolvers.push(resolve)),
    apply:rooms=>applied.push(rooms),
    onExpired:()=>assert.fail('unexpected expiry'),
  });
  const first=refresh();
  await Promise.all([refresh(),refresh()]);
  assert.equal(resolvers.length,1);
  resolvers[0]([{id:'stale'}]);
  await first;
  assert.deepEqual(applied,[]);
  assert.equal(resolvers.length,2);
  resolvers[1]([{id:'latest'}]);
  await Promise.resolve();
  assert.deepEqual(applied,[[{id:'latest'}]]);
});

test('room refresh ignores late responses after navigation and does not fetch in an inactive view', async () => {
  let active=true, finish, loads=0;
  const refresh=createRoomRefresher({
    active:()=>active,
    load:()=>{loads++;return new Promise(resolve=>{finish=resolve;});},
    apply:()=>assert.fail('inactive view applied room data'),
    onExpired:()=>assert.fail('unexpected expiry'),
  });
  const first=refresh();
  await refresh();
  active=false;
  finish([{id:'former-room'}]);
  await first;
  await refresh();
  assert.equal(loads,1);
});

test('room refresh keeps transient errors separate from expired sessions and can recover', async () => {
  let active=true, status=503, expired=0, applied=0;
  const refresh=createRoomRefresher({
    active:()=>active,
    load:async()=>{if(status) throw Object.assign(new Error('test error'),{status}); return [];},
    apply:()=>{applied++;},
    onExpired:()=>{expired++;},
  });
  await refresh();
  assert.equal(expired,0);
  status=401;
  await refresh();
  assert.equal(expired,1);
  status=0;
  await refresh();
  assert.equal(applied,1);
  const late=createRoomRefresher({active:()=>active,load:async()=>{active=false;throw {status:401};},apply:()=>assert.fail(),onExpired:()=>{expired++;}});
  await late();
  assert.equal(expired,1);
});

test('catch-up rejects a backwards cursor without requesting or returning the stale page',async()=>{
  for (const hasMore of [true,false]) {
    const requested=[];
    await assert.rejects(collectRoomPages(async cursor=>{
      requested.push(cursor);
      if (requested.length>1) return {messages:[],nextCursor:cursor,hasMore:false};
      return {messages:[{id:'stale'}],nextCursor:'99',hasMore};
    },'100',[{id:'retained'}],()=>true),/分页/);
    assert.deepEqual(requested,['100']);
  }
});

test('catch-up preserves an equal terminal cursor above safe integer precision',async()=>{
  const cursor='9999999999999998';
  assert.equal((await collectRoomPages(async()=>({messages:[],nextCursor:cursor,hasMore:false}),
    cursor,[],()=>true)).nextCursor,cursor);
  const advanced='9999999999999999';
  assert.equal((await collectRoomPages(async()=>({messages:[{id:'new'}],nextCursor:advanced,hasMore:false}),
    cursor,[],()=>true)).nextCursor,advanced);
});

test('catch-up rejects malformed cursors before requesting another history page',async()=>{
  for (const nextCursor of [17,'?', '10000000000000000']) {
    await assert.rejects(collectRoomPages(async()=>({messages:[],nextCursor,hasMore:false}),
      '1',[],()=>true),/分页/);
  }
});

test('realtime routes changes only to the affected chat views', () => {
  const calls = [];
  const state = {page:'chat', roomId:'active'};
  for (const name of ['refreshRooms','sync','refreshManagedGroup','refreshContacts','refreshGroupInvites','discardManagedRoom']) {
    state[name] = (...args) => calls.push([name, ...args]);
  }
  const receive = createChatEventHandler(state, id => calls.push(['discardCachedGroup', id]));
  const check = (event, expected) => {
    receive(event);
    assert.deepEqual(calls.splice(0), expected);
  };
  check({type:'room.changed', roomId:'other'}, [['refreshRooms']]);
  check({type:'room.changed', roomId:'active'}, [['refreshRooms'],['sync'],['refreshManagedGroup']]);
  check({type:'read.changed', roomId:'active'}, [['refreshRooms']]);
  check({type:'contacts.changed'}, [['refreshContacts']]);
  check({type:'group-invites.changed'}, [['refreshGroupInvites'],['refreshManagedGroup']]);
  check({type:'group-membership.changed', roomId:'active'}, [['discardManagedRoom','active']]);
  check({type:'unknown'}, []);
  state.page='settings';
  check({type:'room.changed', roomId:'active'}, []);
  delete state.discardManagedRoom;
  check({type:'group-membership.changed', roomId:'active'}, [['discardCachedGroup','active']]);
});

test('a newer visible read cursor is not lost when an in-flight receipt fails', async () => {
  let visible='4', rejectFirst;
  const sent=[], accepted=[], errors=[];
  const observe=createReadAcknowledger({
    visibleCursor:()=>visible,
    send:cursor=>{
      sent.push(cursor);
      return cursor==='4' ? new Promise((_,reject)=>{rejectFirst=reject;}) : Promise.resolve(cursor);
    },
    onAccepted:cursor=>accepted.push(cursor),
    onError:error=>errors.push(error.message),
  });
  const first=observe();
  visible='5';
  await observe();
  visible='6';
  await observe();
  assert.deepEqual(sent,['4']);
  rejectFirst(new Error('Network unavailable'));
  await first;
  assert.deepEqual(sent,['4','6']);
  assert.deepEqual(accepted,['6']);
  assert.deepEqual(errors,['Network unavailable']);
});

for(const failure of ['older','hidden','expired']) {
  test(`a failed read flush never replays an observation that is ${failure}`, async () => {
    let visible='10', rejectFirst;
    const sent=[];
    const observe=createReadAcknowledger({
      visibleCursor:()=>visible,
      send:cursor=>{sent.push(cursor);return new Promise((_,reject)=>{rejectFirst=reject;});},
      onAccepted:assert.fail, onError:()=>{},
    });
    const first=observe();
    visible='11';
    await observe();
    if(failure==='older') visible='9';
    if(failure==='hidden') visible=null;
    rejectFirst(Object.assign(new Error('Unavailable'),{status:failure==='expired'?401:503}));
    await first;
    assert.deepEqual(sent,['10']);
  });
}

test('a text receipt must identify a saved message in the originating room',()=>{
  for(const response of [null, {}, [], {message:{id:' ',roomId:'room-a'}},
    {message:{id:12,roomId:'room-a'}}, {message:{id:'saved',roomId:'room-b'}}]) {
    assert.throws(()=>requireTextSendReceipt(response,'room-a'),/服务未返回当前会话的消息回执/);
  }
  assert.doesNotThrow(()=>requireTextSendReceipt({message:{id:'saved',roomId:'room-a'}},'room-a'));
});

test('the send receipt must confirm the same author, text, mentions and reply payload',async ()=>{
  const {sendTextDraft}=await import('../public/chat-model.mjs');
  const draft={body:' 新消息 ',mentions:new Set(['z','a']),replyTo:'parent',taskRef:'task'};
  const original={id:'saved',roomId:'room',authorId:'owner',body:'新消息',mentions:['a','z'],replyTo:'parent',taskRef:'task'};
  let issued=0;
  const sent=[];
  const failures=[
    {body:'更早的一条消息'}, {authorId:'another'}, {mentions:['a']},
    {replyTo:null}, {taskRef:null}, {attachment:{}}, {retractedAt:'2026-12-17T00:00:00Z'},
  ];
  const send=message=>sendTextDraft({
    draft,roomId:'room',authorId:'owner',defaultReplyTo:'parent',nextRequestId:()=>String(++issued),
    post:async payload=>{sent.push(payload);return {message};},
    isCurrent:()=>true,finish:(_owner,cleared)=>assert.equal(cleared,true),
  });
  for(const patch of failures){
    await assert.rejects(send({...original,...patch}),/本次发送的消息/);
    assert.equal(draft.body,' 新消息 ');
  }
  assert.equal(await send(original),true);
  assert.equal(draft.body,'');
  assert.equal(issued,1);
  assert.equal(sent.every(payload=>payload.clientRequestId==='1'),true);
});

test('an exact send receipt cannot clear or refresh a removed draft',async ()=>{
  const {sendTextDraft}=await import('../public/chat-model.mjs');
  const draft={body:'消息',mentions:new Set(),replyTo:null};
  const result=await sendTextDraft({
    draft,roomId:'room',authorId:'owner',defaultReplyTo:null,nextRequestId:()=> 'request',
    post:async()=>({message:{id:'saved',roomId:'room',authorId:'owner',body:'消息',mentions:[],replyTo:null,taskRef:null}}),
    isCurrent:()=>false,finish:()=>assert.fail('detached draft must not refresh'),
  });
  assert.equal(result,false);
  assert.equal(draft.body,'消息');
});

test('attachment receipt matches the conversation, media kind, filename and byte count',()=>{
  const expected={name:'笔记.txt',size:22};
  const receipt={message:{id:'file-1',roomId:'room-a',attachment:{kind:'file',...expected}}};
  assert.doesNotThrow(()=>requireAttachmentReceipt(receipt,'room-a','file',expected));
  assert.throws(()=>requireAttachmentReceipt(receipt,'room-a','image',expected),/附件的回执/);
  assert.throws(()=>requireAttachmentReceipt(receipt,'room-b','file',expected),/消息回执/);
  assert.throws(()=>requireAttachmentReceipt({message:{id:'text-1',roomId:'room-a'}},'room-a','file',expected),/附件的回执/);
  assert.throws(()=>requireAttachmentReceipt(receipt,'room-a','file',{...expected,name:'同会话另一文件.txt'}),/附件的回执/);
  assert.throws(()=>requireAttachmentReceipt(receipt,'room-a','file',{...expected,size:23}),/附件的回执/);
});

test('a retraction receipt must confirm the exact room, message and operation',()=>{
  const message={id:'same',roomId:'room-a',retractedAt:'2026-12-14T00:00:00Z'};
  assert.doesNotThrow(()=>requireRetractionReceipt({message},'room-a','same'));
  for(const receipt of [{}, {message:{...message,id:'other'}}, {message:{...message,roomId:'room-b'}},
    {message:{...message,retractedAt:null}}, {message:{...message,retractedAt:'pending'}}]) {
    assert.throws(()=>requireRetractionReceipt(receipt,'room-a','same'),/撤回回执/);
  }
});

test('realtime invalidation drops a removed managed group even outside chat',()=>{
  const touched=[];
  const state={page:'settings',roomId:'active',discardManagedRoom:id=>touched.push(['remove',id]),
    refreshRooms:()=>touched.push(['rooms']),sync:()=>touched.push(['sync'])};
  const receive=createChatEventHandler(state,()=>assert.fail('must use mounted invalidation'));
  receive({type:'room.changed',roomId:'active'});
  receive({type:'group-membership.changed',roomId:'former'});
  assert.deepEqual(touched,[['remove','former']]);
});

test('realtime hints are safe when the conversation UI has not mounted yet',()=>{
  const state={page:'chat',roomId:'active'};
  const receive=createChatEventHandler(state,()=>assert.fail());
  for(const event of [
    {type:'room.changed',roomId:'active'},
    {type:'read.changed',roomId:'active'},
    {type:'contacts.changed'},
    {type:'group-invites.changed'},
    {type:'unknown'},
  ]) assert.doesNotThrow(()=>receive(event));
});

test('room refresh does not issue reads or publish results after leaving the view',async()=>{
  let active=false, calls=0, resolve;
  const seen=[];
  const refresh=createRoomRefresher({
    active:()=>active,
    load:()=>{calls++;return new Promise(r=>{resolve=r;});},
    apply:rooms=>seen.push(rooms),
    onExpired:()=>assert.fail(),
  });
  await refresh();
  active=true;
  const pending=refresh();
  active=false;
  resolve([{id:'stale-room'}]);
  await pending;
  assert.equal(calls,1);
  assert.deepEqual(seen,[]);
});

test('reconnect after group removal returns mobile users to the list and clears the obsolete preference', () => {
  const old={id:'old/group',managed:true}, next={id:'general'}, other={id:'other',managed:true};
  const state={rooms:[old,next,other],roomId:old.id,thread:{id:'thread'},mobile:true};
  const purged=[];
  const saved=[];
  const options={purge:id=>purged.push(id),save:id=>saved.push(id)};
  assert.equal(applyRoomSnapshot(state,[next,other],options),true);
  assert.deepEqual(state,{rooms:[next,other],roomId:'general',thread:null,mobile:false});
  assert.deepEqual(purged,[old.id]);
  assert.deepEqual(saved,['general']);
});

test('an ordinary room refresh keeps the open thread and mobile conversation', () => {
  const current={id:'direct'};
  const state={rooms:[current],roomId:current.id,thread:{id:'thread'},mobile:true};
  const update={...current,unread:3};
  const unexpected=()=>assert.fail('current conversation must not be reset');
  assert.equal(applyRoomSnapshot(state,[update],{purge:unexpected,save:unexpected}),false);
  assert.deepEqual(state,{rooms:[update],roomId:current.id,thread:{id:'thread'},mobile:true});
});

test('an empty room snapshot clears selection without persisting a stale room', () => {
  const state={rooms:[{id:'group',managed:true}],roomId:'group',thread:null,mobile:true};
  let preferred='group';
  const purged=[];
  assert.equal(applyRoomSnapshot(state,[],{purge:id=>purged.push(id),save:id=>{preferred=id;}}),true);
  assert.equal(state.roomId,null);
  assert.equal(state.mobile,false);
  assert.equal(preferred,'');
  assert.deepEqual(purged,['group']);
});

test('private chat only opens the direct conversation for the selected contact',()=>{
  const room={id:'dm-correct',kind:'direct',peer:{id:'alice'}};
  assert.equal(requireDirectRoomReceipt({room},'alice'),room);
  for (const response of [undefined,{}, {room:{...room,id:' '}}, {room:{...room,id:null}},
    {room:{...room,kind:'group'}},{room:{...room,peer:{id:'other'}}}]) {
    assert.throws(()=>requireDirectRoomReceipt(response,'alice'),/当前联系人的会话回执/);
  }
});

test('friendship confirmations use the returned identity and relationship',()=>{
  const reply=(status,id='alice')=>({person:{id,status}});
  assert.equal(contactReceiptNotice(reply('outgoing'),'alice','none'),'已发出好友申请。');
  assert.equal(contactReceiptNotice(reply('incoming'),'alice','none'),'对方已向你发起好友申请。');
  assert.equal(contactReceiptNotice(reply('friend'),'alice','none'),'对方已是你的好友。');
  assert.equal(contactReceiptNotice(reply('friend'),'alice','incoming'),'已接受好友申请。');
  for(const response of [undefined,reply('friend','other'),reply('outgoing'),reply('incoming')]) {
    assert.throws(()=>contactReceiptNotice(response,'alice','incoming'),/当前联系人的好友回执/);
  }
  assert.throws(()=>contactReceiptNotice(reply('none'),'alice','none'),/当前联系人的好友回执/);
});

test('read receipts identify the active room and never acknowledge an older cursor',()=>{
  const cursor='9007199254740993';
  assert.equal(requireReadReceipt({roomId:'dm',cursor},'dm',cursor),cursor);
  assert.equal(requireReadReceipt({roomId:'dm',cursor:'9007199254740994'},'dm',cursor),'9007199254740994');
  assert.equal(requireReadReceipt({roomId:'dm',cursor:'0007'},'dm','6'),'7');
  for(const receipt of [null,{roomId:'else',cursor},{roomId:'dm',cursor:'9007199254740992'},
    {roomId:'dm',cursor:'2e19'},{roomId:'dm',cursor:17}]) {
    assert.throws(()=>requireReadReceipt(receipt,'dm',cursor),/当前会话的已读位置/);
  }
});

test('history rejects malformed page contents instead of replacing the rendered cursor', async () => {
  const previous = [{id:'retained'}];
  for (const page of [
    {messages:'text',nextCursor:'6',hasMore:false},
    {messages:[{body:'missing identifier'}],nextCursor:'6',hasMore:false},
    {messages:[{id:'   '}],nextCursor:'6',hasMore:false},
    {messages:[null],nextCursor:'6',hasMore:false},
    {messages:[{id:'valid'}],nextCursor:'6',hasMore:'false'},
  ]) {
    const requested=[];
    await assert.rejects(collectRoomPages(async cursor=>{
      requested.push(cursor);
      return requested.length===1 ? page : {messages:[],nextCursor:cursor,hasMore:false};
    },'5',previous,()=>true),/消息分页内容无效/);
    assert.deepEqual(requested,['5']);
    assert.deepEqual(previous,[{id:'retained'}]);
  }
});

test('message feed uses the next usable display name rather than breaking an entire history page', () => {
  const messages = [
    {id:'a',authorName:42,author:{name:' 小周 '},createdAt:'2026-12-10T10:00:00'},
    {id:'b',authorName:'   ',author:{name:[]}},
    {id:'c',authorName:'  小陈  ',createdAt:'2026-12-10T10:01:00'},
  ];
  const rows=[...messageFeedRows(messages)];
  assert.deepEqual(rows.map(row=>row.message.id),['a','b','c']);
  assert.deepEqual(rows.map(row=>row.presentation.author),['小周','成员','小陈']);
  assert.deepEqual(rows.map(row=>row.presentation.avatar),['小','成','小']);
  assert.ok(rows[0].day);
  assert.equal(rows[1].presentation.datetime,null);
});

test('terminal history pages cannot skip unseen messages or repeat a displayed cursor', async () => {
  const previous = [{id:'retained'}];
  const cases = [
    {messages:[],nextCursor:'9',hasMore:false},
    {messages:[{id:'new'}],nextCursor:'5',hasMore:false},
    {messages:[{id:'new'}],hasMore:false},
  ];
  for (const page of cases) {
    await assert.rejects(collectRoomPages(async()=>page,'5',previous,()=>true),/分页/);
    assert.deepEqual(previous,[{id:'retained'}]);
  }
  assert.deepEqual(await collectRoomPages(async()=>({messages:[],nextCursor:'0',hasMore:false}),
    null,[],()=>true),{messages:[],nextCursor:'0',hasMore:false});
});

test('voice timeout does not issue another stop while the manual stop event is pending', () => {
  const recorder = new EventTarget();
  recorder.state = 'inactive';
  recorder.start = () => { recorder.state = 'recording'; };
  let stopCalls = 0, timer, released = 0, receipts = 0;
  recorder.stop = () => { stopCalls++; };
  const capture = beginVoiceCapture({
    recorder, stream: {getTracks: () => [{stop: () => released++}]},
    schedule: callback => { timer = callback; return 1; }, cancelTimer: () => {},
    onReady: () => receipts++, onError: assert.fail,
  });
  const durationLimit = timer;
  capture.stop();
  durationLimit();
  recorder.state = 'inactive';
  recorder.dispatchEvent(new Event('stop'));
  assert.deepEqual({stopCalls, released, receipts}, {stopCalls:1, released:1, receipts:1});
});

test('voice setup failure releases acquired tracks before recording starts', () => {
  let released = 0;
  assert.throws(() => beginVoiceCapture({
    recorder: {addEventListener() { throw Error('recorder unavailable'); }, start: assert.fail},
    stream: {getTracks: () => [{stop: () => released++}]},
    schedule: assert.fail, cancelTimer: assert.fail, onReady: assert.fail, onError: assert.fail,
  }), /recorder unavailable/);
  assert.equal(released, 1);
});

test('a recorder that never finishes stopping releases the microphone and ignores late audio', () => {
  const recorder = new EventTarget();
  recorder.state = 'inactive';
  recorder.start = () => { recorder.state = 'recording'; };
  recorder.stop = () => { recorder.state = 'inactive'; };
  const timers = new Map();
  let sequence = 0, released = 0, errors = 0;
  const capture = beginVoiceCapture({
    recorder, stream: {getTracks: () => [{stop: () => released++}]},
    schedule(callback, delay) { timers.set(++sequence, {callback, delay}); return sequence; },
    cancelTimer: id => timers.delete(id),
    onReady: assert.fail, onError: () => errors++,
  });
  capture.stop();
  const finishing = [...timers.values()].find(({delay}) => delay === 5000);
  assert.ok(finishing, 'the pending stop has a bounded completion window');
  finishing.callback();
  recorder.dispatchEvent(new MessageEvent('dataavailable', {data:{size:4}}));
  recorder.dispatchEvent(new Event('stop'));
  capture.cancel();
  assert.deepEqual({released, errors, timers:timers.size}, {released:1, errors:1, timers:0});
});

test('room snapshots preserve legacy, modern and empty lists without guessing missing identities',()=>{
  const rooms=[
    {id:'general',name:'General'},
    {id:'planning',name:'Planning',kind:'group',managed:true,unread:2,extra:true},
    {id:'direct-1',name:'Mei',kind:'direct',peer:{id:'mei',name:'Mei'},unread:0},
  ];
  assert.deepEqual(chatModel.readRoomListReceipt({rooms}),rooms);
  assert.deepEqual(chatModel.readRoomListReceipt({rooms:[]}),[]);
  for(const invalid of [
    {}, {rooms:[null]}, {rooms:[{name:'Missing id'}]}, {rooms:[{id:'',name:'Room'}]},
    {rooms:[{id:'a'}]}, {rooms:[rooms[0],rooms[0]]}, {rooms:[{...rooms[1],managed:'true'}]},
    {rooms:[{...rooms[1],unread:-1}]}, {rooms:[{...rooms[1],kind:'other'}]},
    {rooms:[{...rooms[2],peer:{name:'Missing id'}}]},
  ]) assert.throws(()=>chatModel.readRoomListReceipt(invalid),/会话列表无法确认/);
});

test('a partial reconnect response cannot purge the selected group before a valid refresh',async()=>{
  const present={id:'planning',name:'Planning',managed:true};
  const fallback={id:'general',name:'General'};
  const state={rooms:[present,fallback],roomId:present.id,thread:{id:'topic'},mobile:true};
  const purged=[],saved=[];
  let response={rooms:[fallback,{name:'Incomplete room'}]};
  const refresh=createRoomRefresher({
    active:()=>true,
    load:async()=>chatModel.readRoomListReceipt(response),
    apply:rooms=>applyRoomSnapshot(state,rooms,{purge:id=>purged.push(id),save:id=>saved.push(id)}),
    onExpired:()=>assert.fail('partial list is not an expired session'),
  });
  await refresh();
  assert.deepEqual(state,{rooms:[present,fallback],roomId:'planning',thread:{id:'topic'},mobile:true});
  assert.deepEqual(purged,[]);
  assert.deepEqual(saved,[]);
  response={rooms:[fallback]};
  await refresh();
  assert.equal(state.roomId,'general');
  assert.equal(state.thread,null);
  assert.deepEqual(purged,['planning']);
  assert.deepEqual(saved,['general']);
});

test('room view cache keeps draft, reply and scroll separate across rooms and threads', () => {
  const cache = chatModel.createRoomViewCache();
  const room = cache.open('group/a');
  const thread = cache.open('group/a', 'message/1');
  room.draft.body = 'group draft';
  thread.draft.body = 'thread draft';
  room.saveScroll(0);
  thread.saveScroll(42);
  assert.equal(cache.open('group/a').draft, room.draft);
  assert.equal(cache.open('group/a', 'message/1').draft.replyTo, 'message/1');
  assert.equal(cache.open('group/a', 'message/1').draft.body, 'thread draft');
  assert.equal(cache.open('group/a').scroll(), 0);
  assert.equal(cache.open('group/a', 'message/1').scroll(), 42);
  assert.equal(cache.open('group/a2').scroll(), undefined);
  thread.saveScroll(null);
  assert.equal(thread.scroll(), undefined);
});

test('purging a room invalidates all old views without touching a different room', () => {
  const cache = chatModel.createRoomViewCache();
  const open = cache.open('group/a');
  const thread = cache.open('group/a', 'message/1');
  const other = cache.open('group/a2');
  other.draft.body = 'keep';
  thread.draft.body = 'forget';
  cache.purge('group/a');
  assert.equal(open.isCurrent(), false);
  assert.equal(thread.isCurrent(), false);
  thread.saveScroll(99);
  const reopened = cache.open('group/a', 'message/1');
  assert.equal(reopened.isCurrent(), true);
  assert.equal(reopened.draft.body, '');
  assert.equal(reopened.scroll(), undefined);
  assert.equal(other.isCurrent(), true);
  assert.equal(other.draft.body, 'keep');
  cache.clear();
  assert.equal(other.isCurrent(), false);
  assert.equal(reopened.isCurrent(), false);
});

test('history refresh coalesces appends and gives a full resync priority', async () => {
  const calls = [];
  let finish;
  const refresh = chatModel.createHistoryRefreshQueue({
    active: () => true,
    modern: true,
    hasMore: () => true,
    load: async (...args) => {
      calls.push(args);
      if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
    },
  });
  await refresh();
  assert.deepEqual(calls, []);
  const first = refresh(true);
  await refresh();
  await refresh(true, true);
  await refresh();
  assert.deepEqual(calls, [[true, false]]);
  finish();
  await first;
  assert.deepEqual(calls, [[true, false], [true, true]]);
});

test('finished history from a retired view cannot drain an old queue', async () => {
  let active = true;
  let finish;
  const calls = [];
  const refresh = chatModel.createHistoryRefreshQueue({
    active: () => active,
    modern: true,
    hasMore: () => false,
    load: (...args) => {
      calls.push(args);
      return new Promise(resolve => { finish = resolve; });
    },
  });
  const first = refresh();
  await refresh(true, true);
  active = false;
  finish();
  await first;
  await refresh(true);
  assert.deepEqual(calls, [[false, false]]);
});

test('busy legacy history ignores redundant append requests but honors an explicit resync', async () => {
  const calls = [];
  let finish;
  const refresh = chatModel.createHistoryRefreshQueue({
    active: () => true,
    modern: false,
    hasMore: () => false,
    load: async (...args) => {
      calls.push(args);
      if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
    },
  });
  const first = refresh();
  await refresh(true);
  finish();
  await first;
  assert.deepEqual(calls, [[false, false]]);
  await refresh(true, true);
  assert.deepEqual(calls, [[false, false], [true, true]]);
});

test('several live notifications during history loading schedule just one append', async () => {
  const calls = [];
  let finish;
  const refresh = chatModel.createHistoryRefreshQueue({
    active: () => true,
    modern: true,
    hasMore: () => false,
    load: async (...args) => {
      calls.push(args);
      if (calls.length === 1) await new Promise(resolve => { finish = resolve; });
    },
  });
  const first = refresh();
  await refresh();
  await refresh();
  await refresh();
  finish();
  await first;
  assert.deepEqual(calls, [[false, false], [true, false]]);
});

test('retraction is single-flight across repaint and releases the current control on failure',async()=>{
  let reject;
  const submitted=[];
  const retractions=chatModel.createRetractionQueue();
  const original={disabled:false}, replacement={disabled:true};
  const first=retractions.retract({
    roomId:'room',messageId:'message',control:original,
    send:()=>{submitted.push('message');return new Promise((_,fail)=>{reject=fail;});},
    refresh:()=>assert.fail('must not refresh on failure'),
    onError:error=>submitted.push(error.message),
    findControl:()=>replacement,
  });
  assert.equal(original.disabled,true);
  assert.equal(retractions.pending('message'),true);
  await retractions.retract({messageId:'message',send:()=>assert.fail('duplicate request')});
  reject(new Error('offline'));
  await first;
  assert.deepEqual(submitted,['message','offline']);
  assert.equal(retractions.pending('message'),false);
  assert.equal(replacement.disabled,false);
});

test('retraction refreshes only after a matching receipt and permits retry',async()=>{
  const retractions=chatModel.createRetractionQueue(), effects=[];
  const send=messageId=>({roomId:'room',messageId:'message',control:{},
    send:async()=>({message:{id:messageId,roomId:'room',retractedAt:'2026-12-17T00:00:00Z'}}),
    refresh:async()=>effects.push('refresh'),onError:()=>effects.push('error'),
    findControl:()=>null,
  });
  await retractions.retract(send('wrong-message'));
  await retractions.retract(send('message'));
  assert.deepEqual(effects,['error','refresh']);
  assert.equal(retractions.pending('message'),false);
});

test('an older session cannot release a new session’s pending retraction',async()=>{
  const retractions=chatModel.createRetractionQueue();
  const completed={message:{id:'message',roomId:'room',retractedAt:'2026-12-17T00:00:00Z'}};
  const releases=[];
  const next={disabled:false};
  const run=control=>retractions.retract({
    roomId:'room',messageId:'message',control,
    send:()=>new Promise(resolve=>releases.push(()=>resolve(completed))),
    refresh:()=>{},onError:error=>assert.fail(error.message),findControl:()=>next,
  });
  const old=run({disabled:false});
  retractions.clear();
  const current=run(next);
  releases[0]();
  await old;
  assert.equal(retractions.pending('message'),true);
  assert.equal(next.disabled,true);
  releases[1]();
  await current;
  assert.equal(retractions.pending('message'),false);
  assert.equal(next.disabled,false);
});

test('a microphone granted after switching chats is released without starting a recorder', async () => {
  let grant, active = true, stopped = 0;
  const pending = chatModel.requestVoiceCapture({
    acquire: () => new Promise(resolve => { grant = resolve; }),
    current: () => active,
    createRecorder: () => assert.fail('retired conversation cannot start recording'),
    onError: () => assert.fail('retired conversation cannot display errors'),
  });
  active = false;
  grant({getTracks: () => [{stop: () => { stopped++; }}]});
  await pending;
  assert.equal(stopped, 1);
});

test('a recorder construction failure releases the microphone and restores the current UI', async () => {
  let stopped = 0, failures = 0;
  await chatModel.requestVoiceCapture({
    acquire: async () => ({getTracks: () => [{stop: () => { stopped++; }}]}),
    current: () => true,
    createRecorder: () => { throw new Error('unsupported input'); },
    onError: () => { failures++; },
  });
  assert.deepEqual({stopped, failures}, {stopped:1, failures:1});
});

test('an immediately failing recorder cannot set the composer back to recording', async () => {
  const events = new Map(), effects = [];
  await chatModel.requestVoiceCapture({
    acquire: async () => ({getTracks: () => [{stop: () => effects.push('track stopped')}]}),
    current: () => true,
    createRecorder: () => ({
      addEventListener: (event, callback) => events.set(event, callback),
      start: () => events.get('error')(),
    }),
    schedule: () => assert.fail('terminal capture must not start a timer'),
    onError: () => effects.push('recorder failed'),
    onStarted: () => assert.fail('terminal capture cannot become active'),
  });
  assert.deepEqual(effects, ['track stopped', 'recorder failed']);
});

test('human invitation submits one normalized request while a prior request is in flight',async()=>{
  const calls=[];
  let resolve;
  const create=chatModel.createHumanInvitation((path,data)=>{
    calls.push([path,data]);
    return new Promise(done=>{resolve=done;});
  });
  const submitted=create('  Alice  ');
  assert.equal(await create('Alice'),null);
  assert.deepEqual(calls,[['/api/humans',{name:'Alice'}]]);
  const token='aw_human_'+'a'.repeat(43);
  resolve({human:{id:'alice-id',name:'Alice',kind:'human',enabled:true},token});
  assert.equal(await submitted,token);
});

test('human invitation rejects incomplete or mismatched receipts without automatic retry',async()=>{
  let calls=0;
  const ready={human:{id:'bob-id',name:'Bob',kind:'human',enabled:true},token:'aw_human_'+'b'.repeat(43)};
  const responses=[{}, {...ready,token:''}, {...ready,human:{...ready.human,name:'Other'}}, ready];
  const create=chatModel.createHumanInvitation(async()=>responses[calls++]);
  await assert.rejects(create('  '),/显示名称/);
  assert.equal(calls,0);
  for(let i=0;i<3;i++) {
    await assert.rejects(create('Bob'),/未确认成员密钥/);
    assert.equal(calls,i+1);
  }
  assert.equal(await create('Bob'),ready.token);
});

test('a failed human invitation releases the pending submission without repeating the request',async()=>{
  let calls=0;
  const create=chatModel.createHumanInvitation(async()=>{calls++;throw new Error('连接失败');});
  await assert.rejects(create('Alice'),/连接失败/);
  assert.equal(calls,1);
  await assert.rejects(create('Bob'),/连接失败/);
  assert.equal(calls,2);
});

test('history loading keeps bounded groups separate from direct-chat catch-up', async () => {
  const previous=[{id:'one',body:'old'}];
  const calls=[];
  const load=async query=>{
    calls.push(query.toString());
    const after=query.get('after');
    if(after===null) return {messages:[{id:'one',body:'updated'}],nextCursor:'1',hasMore:true};
    if(after==='1') return {messages:[{id:'two'}],nextCursor:'2',hasMore:true};
    return {messages:[{id:'three'}],nextCursor:'3',hasMore:false};
  };
  const before={items:previous,cursor:'1',hasMore:true};
  assert.deepEqual(await chatModel.loadConversationHistory(load,before,{active:()=>true,threadId:'thread/a'}),{
    messages:[...previous,{id:'two'}],nextCursor:'2',hasMore:true,
  });
  assert.deepEqual(calls.splice(0),['limit=60&thread=thread%2Fa&after=1']);
  assert.deepEqual(await chatModel.loadConversationHistory(load,before,{active:()=>true,catchUp:true}),{
    messages:[...previous,{id:'two'},{id:'three'}],nextCursor:'3',hasMore:false,
  });
  assert.deepEqual(calls.splice(0),['limit=60&after=1','limit=60&after=2']);
  assert.deepEqual(await chatModel.loadConversationHistory(load,before,{active:()=>true,fromStart:true}),{
    messages:[{id:'one',body:'updated'},{id:'two'},{id:'three'}],nextCursor:'3',hasMore:false,
  });
  assert.deepEqual(calls.splice(0),['limit=60','limit=60&after=1','limit=60&after=2']);
  assert.deepEqual(before,{items:[{id:'one',body:'old'}],cursor:'1',hasMore:true});
});

test('history loading discards late replies and never returns a partial invalid catch-up', async () => {
  const before={items:[{id:'one'}],cursor:'1',hasMore:false};
  let active=true;
  let calls=0;
  const load=async ()=>{
    calls++;
    active=false;
    return {messages:[{id:'two'}],nextCursor:'2',hasMore:true};
  };
  const options={active:()=>active};
  assert.equal(await chatModel.loadConversationHistory(load,before,options),null);
  assert.equal(await chatModel.loadConversationHistory(load,before,{...options,catchUp:true}),null);
  assert.equal(calls,1);
  active=true;
  await assert.rejects(chatModel.loadConversationHistory(async query=>query.get('after')==='1'
    ? {messages:[{id:'two'}],nextCursor:'2',hasMore:true}
    : {messages:[],nextCursor:'3',hasMore:false},before,{...options,catchUp:true}),/分页/);
  assert.deepEqual(before,{items:[{id:'one'}],cursor:'1',hasMore:false});
});

test('a group resync reads only one additional page beyond the previously loaded history', async () => {
  const before={items:[],cursor:'9',hasMore:true};
  const calls=[];
  const result=await chatModel.loadConversationHistory(async query=>{
    const start=Number(query.get('after')??0);
    calls.push(start);
    return {messages:Array.from({length:60},(_,i)=>({id:String(start+i+1)})),nextCursor:String(start+60),hasMore:true};
  },before,{active:()=>true,fromStart:true});
  assert.deepEqual(calls,[0]);
  assert.equal(result.messages.length,60);
  assert.equal(result.nextCursor,'60');
  assert.equal(result.hasMore,true);
});

test('a pending direct-chat action cannot navigate after contacts is closed and reopened', async () => {
  const delayed=Promise.withResolvers();
  const calls=[],opened=[],notices=[],errors=[];
  const action=chatModel.createContactActions({
    post:(path,body)=>{calls.push({path,body});return calls.length===1?delayed.promise:Promise.resolve({room:{id:'dm',kind:'direct',peer:{id:'peer'}}});},
    active:()=>true,
    openDirect:room=>opened.push(room.id),
    showNotice:value=>notices.push(value),
    report:error=>errors.push(error.message),
    refresh:async()=>{},
  });
  const pending=action.run('friend','peer');
  await action.run('friend','peer');
  action.retireView();
  delayed.resolve({room:{id:'old-dm',kind:'direct',peer:{id:'peer'}}});
  await pending;
  assert.deepEqual(opened,[]);
  assert.equal(calls.length,1);
  await action.run('friend','peer');
  assert.deepEqual(opened,['dm']);
  assert.deepEqual(notices,['','']);
  assert.deepEqual(errors,[]);
});

test('contact mutations recover after a failed receipt and only refresh a confirmed contact', async () => {
  const events=[];
  let count=0;
  const action=chatModel.createContactActions({
    post:async()=>({person:{id:++count===1?'wrong':'peer',status:'friend'}}),
    active:()=>true,openDirect:()=>assert.fail('friend approval is not navigation'),
    showNotice:value=>events.push(value),
    report:error=>events.push(error.message),
    refresh:async()=>events.push('refresh'),
  });
  await action.run('outgoing','peer');
  await action.run('incoming','peer');
  await action.run('incoming','peer');
  assert.deepEqual(events,['','服务未返回当前联系人的好友回执','','已接受好友申请。','refresh']);
  assert.equal(count,2);
});

test('a member refresh publishes only the latest valid active-room snapshot', async () => {
  const older=Promise.withResolvers(), newest=Promise.withResolvers();
  let active=true;
  const tasks=[older.promise,newest.promise,Promise.resolve({members:[null]})];
  const published=[],errors=[];
  const refresh=chatModel.createRoomMemberRefresh({
    active:()=>active,load:()=>tasks.shift(),
    publish:members=>published.push(members.map(actor=>actor.id)),
    report:error=>errors.push(error.message),
  });
  const slow=refresh(), quick=refresh();
  newest.resolve({members:[{id:'human',name:'用户',kind:'human',enabled:true},{id:'disabled',name:'停用',kind:'agent',enabled:false}]});
  await quick;
  older.resolve({members:[{id:'obsolete',name:'旧数据',kind:'agent',enabled:true}]});
  await slow;
  await refresh();
  active=false;
  await refresh();
  assert.deepEqual(published,[['human']]);
  assert.deepEqual(errors,['群成员列表无法确认，请重试。']);
  assert.equal(tasks.length,0);
});

test('duplicate or incomplete member records do not prune an existing mention choice', async () => {
  const a={id:'a',name:'Agent A',kind:'agent',enabled:true};
  for(const roster of [[a,a],[{...a,name:' '}],[{...a,kind:'unknown'}],[{...a,enabled:'false'}],null]) {
    await chatModel.createRoomMemberRefresh({
      active:()=>true,load:async()=>({members:roster}),
      publish:()=>assert.fail('invalid roster must not replace the current choice'),
      report:error=>assert.match(error.message,/群成员列表无法确认/),
    })();
  }
});

test('the login session requires a complete active actor and typed capabilities', () => {
  const user={id:'owner',name:'用户',kind:'human',enabled:true};
  const agent={id:'agent',name:'Agent',kind:'agent',enabled:false};
  const modern={user,agents:[agent],imRealtime:true,managedGroups:false};
  const legacy={user,agents:[]};
  assert.equal(chatModel.readWorkspaceSession(modern),modern);
  assert.equal(chatModel.readWorkspaceSession(legacy),legacy);
  for(const receipt of [{}, {user:{id:'owner'},agents:[]}, {...legacy,user:{...user,enabled:false}},
    {...legacy,agents:[user]}, {...legacy,agents:[agent,agent]}, {...legacy,imRealtime:'true'}, {...legacy,managedGroups:1}]) {
    assert.throws(()=>chatModel.readWorkspaceSession(receipt),/无法确认登录状态/);
  }
});

test('a withdrawn timeline entry renders no old content or actions',async ()=>{
  const {timelineMessage}=await import('../public/chat-model.mjs');
  const row=timelineMessage({
    id:'one',authorId:'self',body:'旧正文',replyTo:'parent',mentions:['someone'],
    attachment:{kind:'image',name:'旧图.png'},retractedAt:'2026-12-17T00:00:00Z',
  },{userId:'self',modern:true,path:'/api/rooms/room/messages'});
  assert.deepEqual(row,{
    tombstone:true,body:'',replyTo:null,mentions:[],attachment:null,retractPath:null,threadAction:false,
  });
});

test('timeline presentation only enables valid actions for the current actor and view',async ()=>{
  const {timelineMessage}=await import('../public/chat-model.mjs');
  const path='/api/rooms/room/messages';
  const message={id:'msg:1',authorId:'self',body:'正文',mentions:['someone'],attachment:{kind:'file',name:'讲义.pdf'}};
  const view={userId:'self',modern:true,path};
  const row=timelineMessage(message,view);
  assert.deepEqual(row,{
    tombstone:false,body:'正文',replyTo:null,mentions:['someone'],
    attachment:{kind:'file',name:'讲义.pdf',src:path+'/msg%3A1/attachment'},
    retractPath:path+'/msg%3A1/retract',threadAction:true,
  });
  for(const kind of ['image','voice']){
    assert.equal(timelineMessage({...message,attachment:{kind,name:'附件'}},view).attachment.kind,kind);
  }
  assert.equal(timelineMessage({...message,attachment:{kind:'unsupported',name:'附件'}},view).attachment,null);
  assert.equal(timelineMessage({id:'reply',replyTo:'parent'},view).replyTo,'parent');
  assert.equal(timelineMessage({id:'reply',replyTo:'parent'},view).threadAction,false);
  assert.equal(timelineMessage(message,{...view,thread:true}).threadAction,false);
  assert.equal(timelineMessage(message,{...view,modern:false}).retractPath,null);
  assert.equal(timelineMessage(message,{...view,userId:'other'}).retractPath,null);
});

test('an undated message does not repeat the surrounding date divider',()=>{
  const date='2026-12-17T00:00:00Z';
  const rows=[...messageFeedRows([{createdAt:date},{createdAt:'unavailable'},{createdAt:date}])];
  assert.equal(rows.filter(row=>row.day).length,1);
});

test('entering chat after a room disappears clears the old thread and mobile selection', () => {
  const state = {
    rooms: [{ id: 'removed', managed: true }, { id: 'kept', managed: true }, { id: 'legacy' }],
    roomId: 'removed', thread: { id: 'old-thread' }, mobile: true,
  };
  const purged = [], next = [{ id: 'kept' }];
  chatModel.initializeChatRooms(state, next, {
    purge: roomId => purged.push(roomId), preferred: () => assert.fail('live selection should take priority'),
  });
  assert.deepEqual(purged, ['removed']);
  assert.equal(state.rooms, next);
  assert.equal(state.roomId, 'kept');
  assert.equal(state.thread, null);
  assert.equal(state.mobile, false);
});

test('entering chat preserves a still-visible thread and restores a saved room only when needed', () => {
  const thread = { id: 'visible-thread' }, rooms = [{ id: 'first' }, { id: 'second' }];
  const state = { rooms, roomId: 'first', thread, mobile: true };
  const options = { purge: () => assert.fail('unexpected purge'), preferred: () => 'second' };
  chatModel.initializeChatRooms(state, rooms, options);
  assert.equal(state.roomId, 'first');
  assert.equal(state.thread, thread);
  assert.equal(state.mobile, true);
  state.roomId = null;
  chatModel.initializeChatRooms(state, rooms, options);
  assert.equal(state.roomId, 'second');
  assert.equal(state.thread, null);
  chatModel.initializeChatRooms(state, [], options);
  assert.equal(state.roomId, null);
});

test('a visible room removal retires only that room and moves the selected view out of detail', () => {
  const removed = {id:'removed', managed:true};
  const next = {id:'next'};
  const state = {rooms:[removed,next],roomId:removed.id,thread:{id:'thread'},mobile:true};
  const purged = [], saved = [];
  const options = {purge:id=>purged.push(id),save:id=>saved.push(id)};
  assert.equal(chatModel.removeVisibleRoom(state,removed.id,options),'open');
  assert.deepEqual(state,{rooms:[next],roomId:next.id,thread:null,mobile:false});
  assert.equal(chatModel.removeVisibleRoom(state,removed.id,options),'unchanged');
  assert.equal(chatModel.removeVisibleRoom(state,next.id,options),'open');
  assert.deepEqual(state,{rooms:[],roomId:null,thread:null,mobile:false});
  assert.deepEqual(purged,['removed','removed','next']);
  assert.deepEqual(saved,['next','']);
});

test('removing a different room leaves the open conversation and thread alone', () => {
  const active = {id:'active'};
  const state = {rooms:[{id:'removed'},active],roomId:active.id,thread:{id:'thread'},mobile:true};
  const purged = [];
  assert.equal(chatModel.removeVisibleRoom(state,'removed',{
    purge:id=>purged.push(id),save:()=>assert.fail('must not replace the saved selection'),
  }),'paint');
  assert.deepEqual(state,{rooms:[active],roomId:'active',thread:{id:'thread'},mobile:true});
  assert.deepEqual(purged,['removed']);
});

test('membership invalidation away from chat clears removed room state and saved selection', () => {
  const other={id:'other'};
  const state={page:'settings',rooms:[{id:'gone'},other],roomId:'gone',thread:{id:'t'},
    mobile:true,items:[{id:'message'}],cursor:'older',hasMore:true};
  const purged=[], saved=[];
  const options={purge:id=>purged.push(id),preferred:()=> 'gone',save:id=>saved.push(id)};
  chatModel.discardCachedRoom(state,'gone',options);
  assert.deepEqual(state,{page:'settings',rooms:[other],roomId:null,thread:null,mobile:false,
    items:[],cursor:null,hasMore:false});
  assert.deepEqual(purged,['gone']);
  assert.deepEqual(saved,['']);
});

test('background invalidation does not reset the unrelated active conversation', () => {
  const active={id:'active'};
  const state={rooms:[active,{id:'gone'}],roomId:'active',thread:{id:'t'},mobile:true,items:[1],cursor:'older',hasMore:true};
  chatModel.discardCachedRoom(state,'gone',{
    purge:id=>assert.equal(id,'gone'),preferred:()=> 'active',save:()=>assert.fail('must keep saved room'),
  });
  assert.deepEqual(state,{rooms:[active],roomId:'active',thread:{id:'t'},mobile:true,items:[1],cursor:'older',hasMore:true});
});

test('mention picker keeps focus on the same member after a room roster refresh', () => {
  const a={dataset:{member:'a'}}, b={dataset:{member:'b'}}, toggle={};
  assert.equal(chatModel.mentionFocusTarget([a,b],'b',toggle),b);
  assert.equal(chatModel.mentionFocusTarget([a,b],'retired',toggle),a);
  assert.equal(chatModel.mentionFocusTarget([a,b],null,toggle),a);
  assert.equal(chatModel.mentionFocusTarget([],'retired',toggle),toggle);
});

test('feed repaint restores saved reading position rather than jumping to latest', () => {
  assert.equal(chatModel.chatFeedScrollTop({initial:true,saved:0,before:37,nearEnd:true,newHeight:900}),0);
  assert.equal(chatModel.chatFeedScrollTop({initial:true,before:37,nearEnd:false,newHeight:900}),900);
  assert.equal(chatModel.chatFeedScrollTop({initial:false,before:37,nearEnd:false,newHeight:900}),37);
  assert.equal(chatModel.chatFeedScrollTop({initial:false,before:37,nearEnd:true,newHeight:900}),900);
});

test('history reconciliation advances the read cursor without repainting an unchanged feed', () => {
  const items=[{id:'m1',body:'hello'}];
  const state={items,cursor:'1',hasMore:false};
  assert.equal(chatModel.applyHistoryBatch(state,{messages:structuredClone(items),nextCursor:'2',hasMore:false},'1'),false);
  assert.equal(state.cursor,'2');
  assert.deepEqual(state.items,items);
});

test('history reconciliation repaints for initial, older-page and edited-message snapshots', () => {
  const items=[{id:'m1',body:'hello'}];
  const state={items,cursor:'1',hasMore:false};
  assert.equal(chatModel.applyHistoryBatch(state,{messages:items,nextCursor:'1',hasMore:false},null),true);
  assert.equal(chatModel.applyHistoryBatch(state,{messages:items,nextCursor:'1',hasMore:true},'1'),true);
  assert.equal(state.hasMore,true);
  const retracted=[{id:'m1',body:'',retracted:true}];
  assert.equal(chatModel.applyHistoryBatch(state,{messages:retracted,nextCursor:'1',hasMore:true},'1'),true);
  assert.deepEqual(state.items,retracted);
});

test('room refresh reports only the latest failure and a retry can reconcile the same selection',async()=>{
  let release,attempt=0;
  const events=[];
  const rooms=[{id:'room',name:'Room'}];
  const refresh=createRoomRefresher({
    active:()=>true,
    load:()=>{
      attempt++;
      if(attempt===1) return new Promise((_,reject)=>{release=()=>reject(new Error('superseded'));});
      if(attempt===2) throw new Error('latest');
      return rooms;
    },
    apply:next=>events.push(next),
    onExpired:()=>assert.fail('not a session issue'),
    onError:error=>events.push(error.message),
  });
  const original=refresh();
  await refresh();
  release();
  await original;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,['latest']);
  await refresh();
  assert.deepEqual(events,['latest',rooms]);
});

test('read cursor requires the active chat surface to show its latest message', () => {
  let narrow = true;
  const document = {
    hasFocus: () => true, visibilityState: 'visible',
    defaultView: { matchMedia: () => ({ matches: narrow }) },
  };
  const feed = { isConnected: true, scrollHeight: 200, scrollTop: 85, clientHeight: 100 };
  const state = { document, feed, active: true, mobile: false, cursor: '21', rendered: 4 };
  assert.equal(readCursorInChatViewport(state), null, 'mobile room picker is showing');
  assert.equal(readCursorInChatViewport({ ...state, mobile: true }), '21');
  narrow = false;
  assert.equal(readCursorInChatViewport(state), '21');
  feed.scrollTop = 84;
  assert.equal(readCursorInChatViewport(state), null, '16px is outside the bottom tolerance');
  feed.scrollTop = 85;
  assert.equal(readCursorInChatViewport({ ...state, active: false }), null);
  feed.isConnected = false;
  assert.equal(readCursorInChatViewport(state), null);
});

test('group member toggle prevents duplicate requests and ignores a response after navigation',async()=>{
  let active=true, resolve;
  const requests=[],errors=[];
  let refreshes=0;
  const control={disabled:false};
  const toggle=createChatMemberToggle({
    active:()=>active, post:payload=>{requests.push(payload);return new Promise(r=>{resolve=r;});},
    refresh:()=>{refreshes++;}, report:error=>errors.push(error),
  })('agent-1',false);
  const pending=toggle({currentTarget:control});
  assert.equal(control.disabled,true);
  await toggle({currentTarget:control});
  assert.deepEqual(requests,[{agentId:'agent-1',member:true}]);
  active=false;
  resolve();
  await pending;
  assert.equal(refreshes,0);
  assert.deepEqual(errors,[]);
});

test('group member toggle refreshes after success and permits retry after failure',async()=>{
  const requests=[],errors=[];
  let refreshes=0;
  const control={disabled:false};
  const toggle=createChatMemberToggle({
    active:()=>true, post:async payload=>{requests.push(payload);if(requests.length===1) throw new Error('网络失败');},
    refresh:()=>{refreshes++;}, report:error=>errors.push(error.message),
  })('agent-2',true);
  await toggle({currentTarget:control});
  assert.equal(control.disabled,false);
  assert.deepEqual(errors,['网络失败']);
  assert.equal(refreshes,0);
  await toggle({currentTarget:control});
  assert.equal(refreshes,1);
  assert.deepEqual(requests,[{agentId:'agent-2',member:false},{agentId:'agent-2',member:false}]);
  assert.equal(control.disabled,false);
});

test('room list retry restores focus without reopening an unchanged conversation',()=>{
  const state={rooms:[{id:'room-a',name:'A',managed:true}],roomId:'room-a'};
  const calls=[];
  let retryFocused=true;
  const apply=createRoomListApply({state,purge:id=>calls.push(['purge',id]),save:id=>calls.push(['save',id]),
    open:()=>calls.push('open'),paint:()=>calls.push('paint'),clearFeedback:()=>calls.push('clear'),
    retryFocused:()=>retryFocused,restoreFocus:()=>calls.push('focus'),
  });
  apply([{id:'room-a',name:'A',managed:true}]);
  assert.deepEqual(calls,['clear','focus']);
  calls.length=0;
  retryFocused=false;
  apply([{id:'room-a',name:'renamed',managed:true}]);
  assert.deepEqual(calls,['paint','clear']);
  calls.length=0;
  apply([{id:'room-b',name:'B'}]);
  assert.equal(state.roomId,'room-b');
  assert.deepEqual(calls,[['purge','room-a'],['save','room-b'],'open','clear']);
});
