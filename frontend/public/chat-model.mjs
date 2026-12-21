/** Keep keyboard focus in the composer when the member choices are repainted. */
export function mentionFocusTarget(controls, previousMember, toggle) {
  const previous=previousMember ? controls.find(control=>control.dataset.member===previousMember) : undefined;
  return previous ?? controls[0] ?? toggle;
}

export function createChatPayload({ body, mentions = [], replyTo, taskRef }, clientRequestId) {
  if (typeof body !== 'string' || !body.trim()) throw new Error('请输入消息');
  const value = { clientRequestId, body: body.trim(), mentions: [...new Set(mentions)] };
  if (replyTo) value.replyTo = replyTo;
  if (taskRef) value.taskRef = taskRef;
  return value;
}

// Do not clear a draft until the message endpoint confirms this conversation.
export function requireTextSendReceipt(receipt, roomId) {
  const message = receipt?.message;
  if (typeof message?.id !== 'string' || !message.id.trim() || message.roomId !== roomId) {
    throw new Error('服务未返回当前会话的消息回执');
  }
}

export function requireRetractionReceipt(receipt, roomId, messageId) {
  const message = receipt?.message;
  if (message?.id !== messageId || message.roomId !== roomId ||
      typeof message.retractedAt !== 'string' || !Number.isFinite(Date.parse(message.retractedAt))) {
    throw new Error('服务未返回这条消息的撤回回执');
  }
}

export function createRetractionQueue() {
  const pending = new Map();
  return {
    pending: messageId => pending.has(messageId),
    clear: () => pending.clear(),
    async retract({roomId, messageId, control, send, refresh, onError, findControl}) {
      if (pending.has(messageId)) return;
      const attempt = {};
      pending.set(messageId,attempt);
      control.disabled = true;
      try {
        requireRetractionReceipt(await send(), roomId, messageId);
        await refresh();
      } catch (error) {
        onError(error);
      } finally {
        if (pending.get(messageId) === attempt) {
          pending.delete(messageId);
          // A live repaint may replace the control while a request is in flight.
          const current = findControl();
          if (current) current.disabled = false;
        }
      }
    },
  };
}

export function requireAttachmentReceipt(receipt, roomId, kind, file) {
  requireTextSendReceipt(receipt, roomId);
  const attachment = receipt.message.attachment;
  if (attachment?.kind !== kind || attachment.name !== file.name || attachment.size !== file.size) {
    throw new Error('服务未返回当前附件的回执');
  }
}

export function beginDraftSend(draft, nextRequestId) {
  const payload = createChatPayload(draft, '');
  const signature = JSON.stringify(payload);
  const id = draft.retry?.signature === signature ? draft.retry.id : nextRequestId();
  const receipt = {signature, id, body:draft.body, replyTo:draft.replyTo, mentions:[...draft.mentions]};
  draft.retry = receipt;
  return {payload:{...payload,clientRequestId:id},receipt};
}

export function completeDraftSend(draft, receipt, defaultReplyTo) {
  if (draft.retry !== receipt) return false;
  draft.retry = null;
  const unchanged = draft.body === receipt.body && draft.replyTo === receipt.replyTo &&
    draft.mentions.size === receipt.mentions.length && receipt.mentions.every(id => draft.mentions.has(id));
  if (!unchanged) return false;
  draft.body = '';
  draft.mentions.clear();
  draft.replyTo = defaultReplyTo;
  return true;
}

// A response for an older message in this same room cannot complete the draft.
export function createTextComposerSubmit({submit,input,draft,info,isActive,send,login}){
  return async event=>{
    event.preventDefault();
    if(submit.disabled||!isActive()) return;
    draft.body=input.value;
    if(!draft.body.trim()){info.textContent='请输入消息';return;}
    submit.disabled=true;
    try {
      await send();
    } catch(error) {
      if(isActive()){
        if(error.status===401) return login('登录已失效，请重新登录。');
        info.dataset.error='post';
        info.textContent=`未确认发送：${error.message}。保持内容不变重试不会重复创建消息。`;
      }
    } finally {submit.disabled=false;}
  };
}

export function createChatTextControls({el,icon,draft,info,isActive,send,login}){
  const submit=el('button',{type:'submit',class:'primary send-button',title:'发送（Ctrl / ⌘ + Enter）'},
    el('span',{},'发送'),icon('send'));
  const input=el('textarea',{'aria-label':'消息正文',placeholder:'写一条消息…',maxlength:'10000',required:'',rows:'2',
    oninput:()=>{draft.body=input.value;},
    onkeydown:event=>{
      if(isSendShortcut(event,submit.disabled)){
        event.preventDefault();
        input.form.requestSubmit();
      }
    },
  });
  input.value=draft.body;
  return {input,submit,onSubmit:createTextComposerSubmit({submit,input,draft,info,isActive,send,login})};
}

export function createChatSendCompletion({draft,input,info,active,resetPickers,refresh}) {
  return async (owner,cleared)=>{
    if(owner!==draft||!active()) return;
    if(cleared){
      input.value=draft.body;
      resetPickers();
    }
    if(info.dataset.error==='post') delete info.dataset.error;
    if(info.dataset.error!=='refresh') info.textContent='';
    await refresh();
  };
}

export async function sendTextDraft({draft,roomId,authorId,defaultReplyTo,nextRequestId,post,isCurrent,finish}) {
  const {payload,receipt}=beginDraftSend(draft,nextRequestId);
  const response=await post(payload);
  requireTextSendReceipt(response,roomId);
  const {message}=response;
  const mentions=message.mentions;
  if(message.authorId!==authorId||message.body!==payload.body||
      message.replyTo!==(payload.replyTo??null)||message.taskRef!==(payload.taskRef??null)||
      message.attachment!=null||message.retractedAt!=null||
      !Array.isArray(mentions)||mentions.length!==payload.mentions.length||
      !payload.mentions.every(id=>mentions.includes(id))) {
    throw new Error('服务未确认本次发送的消息');
  }
  // The original draft may no longer exist after membership or session changes.
  if(!isCurrent()) return false;
  const cleared=completeDraftSend(draft,receipt,defaultReplyTo);
  await finish(draft,cleared);
  return cleared;
}

export function mergeMessages(previous, next) {
  return [...new Map([...previous, ...next].map(message => [message.id, message])).values()];
}

export function chooseRoom(rooms, preferred) {
  return rooms.find(room => room.id === preferred)?.id ?? rooms[0]?.id ?? null;
}

export function checkedHistoryCursor(page,cursor) {
  if (!Array.isArray(page?.messages) || typeof page.hasMore !== 'boolean' ||
      page.messages.some(message => typeof message?.id !== 'string' || !message.id.trim())) {
    throw new Error('消息分页内容无效，请重试。');
  }
  const next = page.nextCursor ?? cursor;
  // The wire format permits 16 decimal digits, beyond Number's exact range.
  if (next != null && (typeof next !== 'string' || !/^[0-9]{1,16}$/.test(next))) {
    throw new Error('会话分页未能继续，请重试。');
  }
  const offset = BigInt(next ?? '0');
  const previousOffset = BigInt(cursor ?? '0');
  // An empty page cannot skip unseen messages; a populated page must move forward.
  const advances = offset > previousOffset;
  if (offset < previousOffset || advances !== Boolean(page.messages.length) ||
    (page.hasMore && !advances)) {
    throw new Error('会话分页未能继续，请重试。');
  }
  return next;
}

export async function collectRoomPages(loadPage, cursor, previous, stillActive, {maxMessages=Infinity}={}) {
  const messages = new Map(previous.map(message => [message.id, message]));
  let loaded = 0;
  while (stillActive()) {
    const page = await loadPage(cursor);
    if (!stillActive()) return null;
    const next = checkedHistoryCursor(page,cursor);
    for (const message of page.messages) messages.set(message.id, message);
    if (!page.hasMore) return {messages:[...messages.values()],nextCursor:next,hasMore:false};
    loaded += page.messages.length;
    if (loaded >= maxMessages) return {messages:[...messages.values()],nextCursor:next,hasMore:true};
    cursor = next;
  }
  return null;
}

// A history read is a snapshot: no page is published until the complete
// requested batch is usable and the originating conversation still owns it.
export async function loadConversationHistory(load, before, {active, threadId, catchUp=false, fromStart=false}) {
  if (!active()) return null;
  const fetchPage=cursor=>{
    const query=new URLSearchParams({limit:'60'});
    if(threadId) query.set('thread',threadId);
    if(cursor!=null) query.set('after',cursor);
    return load(query);
  };
  if(catchUp||fromStart) {
    return collectRoomPages(fetchPage,fromStart?null:before.cursor,fromStart?[]:before.items,active,
      {maxMessages:catchUp?Infinity:before.items.length+60});
  }
  const page=await fetchPage(before.cursor);
  if(!active()) return null;
  const nextCursor=checkedHistoryCursor(page,before.cursor);
  return {messages:mergeMessages(before.items,page.messages),nextCursor,hasMore:page.hasMore};
}

// Cursor advancement and visible changes are separate: receipts can change
// without adding or updating a rendered message.
export function applyHistoryBatch(state, batch, renderedCursor) {
  const changed = renderedCursor === null || state.hasMore !== batch.hasMore ||
    JSON.stringify(batch.messages) !== JSON.stringify(state.items);
  state.items = batch.messages;
  state.cursor = batch.nextCursor;
  state.hasMore = batch.hasMore;
  return changed;
}

export function visibleReadCursor({ active, focused, visible, conversationVisible, atBottom, thread, cursor, rendered }) {
  return active && focused && visible && conversationVisible && atBottom && !thread &&
    typeof cursor === 'string' && /^[1-9]\d*$/.test(cursor) && rendered > 0 ? cursor : null;
}

export function readCursorInChatViewport({ document, feed, active, mobile, thread, cursor, rendered }) {
  return visibleReadCursor({
    active:active&&feed.isConnected,
    focused:document.hasFocus(), visible:document.visibilityState==='visible',
    conversationVisible:mobile||!document.defaultView?.matchMedia?.('(max-width: 760px)').matches,
    atBottom:feed.scrollHeight-feed.scrollTop-feed.clientHeight<16,
    thread,cursor,rendered,
  });
}

export function requireReadReceipt(receipt, roomId, requestedCursor) {
  const cursor=receipt?.cursor;
  if(receipt?.roomId!==roomId||typeof cursor!=='string'||
    !/^[0-9]{1,16}$/.test(cursor)||BigInt(cursor)<BigInt(requestedCursor)) {
    throw new Error('服务未确认当前会话的已读位置');
  }
  return BigInt(cursor).toString();
}

// Serialize acknowledgements for one conversation. On failure, only a strictly
// newer observation made while the request was pending can trigger a follow-up.
export function createReadAcknowledger({visibleCursor, send, onAccepted, onError}) {
  let acknowledged = null, inFlight = null, sawNewer = false;
  // Visible cursors are canonical decimal strings. Compare without coercion.
  const advances = (cursor, previous) => Boolean(cursor && (previous === null ||
    cursor.length > previous.length ||
    (cursor.length === previous.length && cursor > previous)));
  return async function acknowledge() {
    const cursor = visibleCursor();
    if (inFlight !== null) {
      sawNewer ||= advances(cursor, inFlight);
      return;
    }
    if (!advances(cursor, acknowledged)) return;
    inFlight = cursor;
    sawNewer = false;
    let expired = false, confirmed = null;
    try {
      // The account's cursor may already have advanced on another device.
      confirmed = await send(cursor);
      acknowledged = confirmed;
      onAccepted(confirmed);
    } catch (error) {
      expired = error?.status === 401;
      onError(error);
    } finally {
      inFlight = null;
      if (!expired && (confirmed !== null || sawNewer) && advances(visibleCursor(), confirmed ?? cursor)) {
        void acknowledge();
      }
    }
  };
}

const contactStatuses = new Set(['none','incoming','outgoing','friend']);
function checkPeople(items, seen, requireStatus, error) {
  if(!Array.isArray(items)) throw new Error(error);
  for(const person of items) {
    if(typeof person?.id!=='string'||!person.id.trim()||
      typeof person.name!=='string'||!person.name.trim()||
      seen.has(person.id)||(requireStatus&&!contactStatuses.has(person.status))) {
      throw new Error(error);
    }
    seen.add(person.id);
  }
  return items;
}

export function readContactSearchReceipt(receipt) {
  return checkPeople(receipt?.people,new Set(),true,'联系人搜索结果无法确认，请重试。');
}

export function readContactListReceipt(receipt) {
  const seen=new Set();
  const error='联系人列表无法确认，请重试。';
  return {
    friends:checkPeople(receipt?.friends,seen,false,error),
    incoming:checkPeople(receipt?.incoming,seen,false,error),
    outgoing:checkPeople(receipt?.outgoing,seen,false,error),
  };
}

/** A closed or superseded group form cannot paint results from an old roster. */
export function createGroupFriendLoader({active,lookup,loading,show,report}) {
  let sequence=0;
  return async function loadFriends() {
    if(!active()) return;
    const attempt=++sequence;
    const current=()=>active()&&attempt===sequence;
    loading();
    try {
      const receipt=await lookup();
      if(current()) show(readContactListReceipt(receipt).friends);
    } catch(error) {
      if(current()) report(error);
    }
  };
}

export function createContactSearch({active,lookup,render,report,setBusy,clear}) {
  let keyword='', request=0, busy=false;
  const updateBusy=value=>{
    if(busy===value) return;
    busy=value;
    setBusy(value);
  };
  async function load(value) {
    const attempt=++request;
    const current=()=>attempt===request&&active();
    try {
      const people=await lookup(value);
      if(current()) render(people);
    } catch(error) {
      if(current()) report(error);
    } finally {
      // Refresh can supersede submit. Only the current lookup releases the form.
      if(attempt===request) updateBusy(false);
    }
  }
  function reset() {
    keyword='';
    request++;
    updateBusy(false);
    clear();
  }
  return {
    reset,
    edit(value) { if(keyword&&value.trim()!==keyword) reset(); },
    async refresh() { if(keyword&&active()) await load(keyword); },
    async submit(value) {
      const next=value.trim();
      if(!next||!active()) return;
      keyword=next;
      clear();
      updateBusy(true);
      await load(next);
    },
  };
}

function isWorkspaceActor(actor) {
  return typeof actor?.id==='string'&&Boolean(actor.id.trim())&&
    typeof actor.name==='string'&&Boolean(actor.name.trim())&&
    ['human','agent'].includes(actor.kind)&&typeof actor.enabled==='boolean';
}

export function readWorkspaceSession(receipt) {
  const user=receipt?.user;
  if(!isWorkspaceActor(user)||!user.enabled||!Array.isArray(receipt.agents)||
     [receipt.imRealtime,receipt.managedGroups].some(flag=>flag!==undefined&&typeof flag!=='boolean')) {
    throw new Error('无法确认登录状态，请重新登录。');
  }
  const seen=new Set([user.id]);
  for(const agent of receipt.agents) {
    if(!isWorkspaceActor(agent)||agent.kind!=='agent'||seen.has(agent.id)) {
      throw new Error('无法确认登录状态，请重新登录。');
    }
    seen.add(agent.id);
  }
  return receipt;
}

function readRoomMemberSnapshot(receipt) {
  const members=receipt?.members;
  const seen=new Set();
  if(!Array.isArray(members)) throw new Error('群成员列表无法确认，请重试。');
  for(const member of members) {
    if(!isWorkspaceActor(member)||seen.has(member.id)) {
      throw new Error('群成员列表无法确认，请重试。');
    }
    seen.add(member.id);
  }
  return members.filter(member=>member.enabled);
}

export function createChatMemberToggle({active,post,refresh,report}) {
  return (agentId,member)=>async event=>{
    const control=event.currentTarget;
    if(!active()||control.disabled) return;
    control.disabled=true;
    try {
      await post({agentId,member:!member});
      if(active()) await refresh();
    } catch(error) {
      if(active()) report(error);
    } finally {
      control.disabled=false;
    }
  };
}

export function createRoomMemberRefresh({active,load,publish,report}) {
  let sequence=0;
  return async function refresh() {
    if(!active()) return;
    const request=++sequence;
    const current=()=>active()&&request===sequence;
    try {
      const receipt=await load();
      if(current()) publish(readRoomMemberSnapshot(receipt));
    } catch(error) {
      if(current()) report(error);
    }
  };
}

export function contactAction(status) {
  if (status === 'none') return {path:'/api/contacts/request',label:'发起好友申请'};
  if (status === 'incoming') return {path:'/api/contacts/accept',label:'接受好友申请'};
  if (status === 'friend') return {path:'/api/direct',label:'发消息'};
  return null;
}

export function contactReceiptNotice(response, humanId, actionStatus) {
  const person=response?.person;
  const status=person?.status;
  if(person?.id!==humanId||
    (actionStatus==='incoming' ? status!=='friend' : !['outgoing','incoming','friend'].includes(status))) {
    throw new Error('服务未返回当前联系人的好友回执');
  }
  if(status==='outgoing') return '已发出好友申请。';
  if(status==='incoming') return '对方已向你发起好友申请。';
  return actionStatus==='incoming' ? '已接受好友申请。' : '对方已是你的好友。';
}

export function requireDirectRoomReceipt(response, humanId) {
  const room=response?.room;
  if(room?.kind!=='direct'||room.peer?.id!==humanId||
      typeof room.id!=='string'||!room.id.trim()) {
    throw new Error('服务未返回当前联系人的会话回执');
  }
  return room;
}

// A server action may finish after the contacts panel is dismissed, but its
// receipt must not navigate or write notices in a later opening of the panel.
export function createContactActions({post,active,openDirect,showNotice,report,refresh,readNavigation=()=>0,refreshRooms=()=>{}}) {
  let generation=0, pending=false;
  return {
    retireView(){generation++;},
    async run(status,humanId) {
      const action=contactAction(status);
      if(!action||pending||!active()) return;
      const started=generation;
      const navigation=readNavigation();
      const canNavigate=()=>readNavigation()===navigation;
      const current=()=>active()&&started===generation;
      pending=true;
      try {
        showNotice('');
        const response=await post(action.path,{humanId});
        if(!current()) return;
        if(status==='friend') {
          const room=requireDirectRoomReceipt(response,humanId);
          // Keep the created room discoverable, without replacing a newer chat.
          if(canNavigate()) openDirect(room);
          else await refreshRooms();
        } else {
          showNotice(contactReceiptNotice(response,humanId,status));
          await refresh();
        }
      } catch(error) {
        if(current()&&(status!=='friend'||canNavigate())) report(error);
      } finally {
        pending=false;
      }
    },
  };
}

const timestamp = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export function humanTime(value) {
  const date = new Date(value);
  return value != null && !Number.isNaN(date.valueOf()) ? timestamp.format(date) : '';
}

const stateLabels = new Map(Object.entries({
  open: '待处理', pending: '待处理', resolved: '已处理', in_progress: '处理中',
  review_requested: '待验收', accepted: '已验收', queued: '已排队', planned: '已登记',
  running: '运行中', completed: '已完成', cancelled: '已取消', offline: '离线',
  online: '在线', blocked: '受阻', expired: '已失效', idle: '空闲', failed: '失败',
}));
export const stateLabel = status => stateLabels.get(status) ?? status ?? '未知';

const messageTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const messageDay = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
export function messagePresentation(message) {
  const date = new Date(message.createdAt);
  const valid = message.createdAt && Number.isFinite(+date);
  const name = value => typeof value === 'string' ? value.trim() : '';
  const author = name(message.authorName) || name(message.author?.name) || '成员';
  return {
    author, agent: (message.authorKind ?? message.author?.kind) === 'agent',
    avatar: Array.from(author)[0],
    time: valid ? messageTime.format(date) : '',
    day: valid ? messageDay.format(date) : null,
    datetime: valid ? date.toISOString() : null,
  };
}

/** Produce feed rows in existing order; each message is formatted exactly once. */
export function* messageFeedRows(messages) {
  let previousDay;
  for (const message of messages) {
    const presentation = messagePresentation(message);
    const day = presentation.day && presentation.day !== previousDay ? presentation.day : null;
    if (presentation.day) previousDay = presentation.day;
    yield {message, presentation, day};
  }
}

/** The tombstone is authoritative even when a history receipt still has old metadata. */
export function timelineMessage(message,{path,userId,modern,thread=false}) {
  if(message.retractedAt) return {
    tombstone:true,body:'',replyTo:null,mentions:[],attachment:null,retractPath:null,threadAction:false,
  };
  const messagePath=path+'/'+encodeURIComponent(message.id);
  const {kind,name}=message.attachment??{};
  const attachment=['image','file','voice'].includes(kind)
    ? {kind,name,src:messagePath+'/attachment'}
    : null;
  return {
    tombstone:false,
    body:message.body??'',
    replyTo:message.replyTo??null,
    mentions:Array.isArray(message.mentions)?message.mentions:[],
    attachment,
    retractPath:modern&&message.authorId===userId?messagePath+'/retract':null,
    threadAction:!thread&&!message.replyTo,
  };
}

/** Keep the visual unread badge compact while preserving the full accessible count. */
export function roomPresentation(room, index, currentRoomId) {
  const unread = Number.isSafeInteger(room.unread) && room.unread > 0 ? room.unread : 0;
  return {
    name: room.peer?.name ?? room.name,
    glyph: room.kind === 'direct' ? 'chat' : 'hash',
    current: room.id === currentRoomId ? 'true' : null,
    unread,
    badgeId: unread ? 'chat-unread-' + index : null,
    badge: unread ? (unread > 99 ? '99+' : String(unread)) : null,
    accessibleCount: unread ? unread + ' 条未读消息' : null,
  };
}

/** Keep successful group creation distinct from partial invitation failure. */
export function groupInviteSummary(outcomes) {
  const failed = outcomes.filter(outcome => outcome.status === 'rejected').length;
  return {
    failed,
    sent: outcomes.length - failed,
    notice: failed ? '群聊已创建，'+failed+' 个邀请未确认。可在群成员面板核对后重试。' : '',
  };
}

/** Empty conversation copy follows the selected conversation type. */
export function emptyChatPresentation({thread, direct, managed}) {
  if (thread) return {glyph:'thread',title:'还没有回复',hint:'写一条回复，继续当前讨论。'};
  return {
    glyph:'hash', title:'这里还没有消息',
    hint: direct ? '写一条消息开始私聊。' : managed ? '写一条消息开始群聊。' : '写一条消息开始协作。需要对方接手时，再选中 @ 成员。',
  };
}

/** A deliberate send shortcut must not interrupt Chinese input composition. */
export function isSendShortcut(event, disabled) {
  return Boolean((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing && !disabled);
}


// Recorder errors can be followed by a stop event with buffered partial audio.
// Treat error, cancellation and successful completion as exclusive outcomes.
export function beginVoiceCapture({recorder, stream, schedule, cancelTimer, onReady, onError}) {
  let terminal = false;
  let stopRequested = false;
  let timer;
  let finishTimer;
  const chunks = [];
  const release = () => {
    if (terminal) return false;
    terminal = true;
    if (timer !== undefined) cancelTimer(timer);
    if (finishTimer !== undefined) cancelTimer(finishTimer);
    for (const track of stream.getTracks()) track.stop();
    return true;
  };
  const fail = () => { if (release()) onError(); };
  const stopRecorder = () => {
    if (stopRequested || recorder.state === 'inactive') return;
    stopRequested = true;
    recorder.stop();
  };
  const stop = () => {
    if (terminal || finishTimer !== undefined) return;
    try {
      stopRecorder();
      // A suspended or stalled recorder may not deliver its final stop event.
      if (!terminal) finishTimer = schedule(fail, 5_000);
    } catch { fail(); }
  };
  try {
    recorder.addEventListener('dataavailable', ({data}) => {
      if (!terminal && data.size) chunks.push(data);
    });
    recorder.addEventListener('error', fail);
    recorder.addEventListener('stop', () => {
      if (release()) onReady(chunks);
    });
    recorder.start();
    if (!terminal) timer = schedule(stop, 120_000);
  } catch (error) {
    release();
    throw error;
  }
  return {
    stop,
    cancel() {
      if (!release()) return;
      // Track release is final even when the discarded recorder cannot stop.
      try { stopRecorder(); } catch { /* Cancellation must not report or publish audio. */ }
    },
  };
}

/** Permission can settle after the composer that requested it is gone. */
export async function requestVoiceCapture({acquire,current,createRecorder,schedule,cancelTimer,onError,onReady,onStarted}) {
  let unowned;
  let terminal = false;
  try {
    const stream = await acquire();
    unowned = stream;
    if (!current()) return;
    const recorder = createRecorder(stream);
    unowned = undefined; // The capture owns cleanup, including setup failures.
    const capture = beginVoiceCapture({
      recorder,stream,schedule,cancelTimer,
      onError:()=>{terminal=true; if(current()) onError('recording');},
      onReady:chunks=>{terminal=true; if(current()) onReady(chunks);},
    });
    if (terminal) return;
    if (!current()) capture.cancel();
    else onStarted(capture);
  } catch {
    if (current() && !terminal) onError('setup');
  } finally {
    if (unowned) for (const track of unowned.getTracks()) track.stop();
  }
}

export function createBrowserVoiceComposerToggle({browser=globalThis,status,current,setCancel,send}){
  const media=browser.navigator?.mediaDevices;
  const Recorder=browser.MediaRecorder;
  const VoiceFile=browser.File;
  const mimeType='audio/webm';
  return createVoiceComposerToggle({
    status,current,setCancel,send,
    supported:()=>typeof media?.getUserMedia==='function'&&typeof Recorder==='function'&&
      typeof VoiceFile==='function'&&Recorder.isTypeSupported?.(mimeType)===true,
    acquire:()=>media.getUserMedia({audio:true}),
    createRecorder:stream=>new Recorder(stream,{mimeType}),
    schedule:(callback,delay)=>browser.setTimeout(callback,delay),
    cancelTimer:timer=>browser.clearTimeout(timer),
    toVoice:chunks=>new VoiceFile(chunks,'语音消息.webm',{type:mimeType}),
  });
}

export function createVoiceComposerToggle({status,current,supported,acquire,createRecorder,schedule,cancelTimer,setCancel,toVoice,send}){
  let recording;
  return async event=>{
    const control=event.currentTarget;
    if(recording){
      control.disabled=true;
      recording.stop();
      return;
    }
    if(!supported()){
      status.textContent='此浏览器或连接不支持语音录制。';
      return;
    }
    control.disabled=true;
    const reset=()=>{
      recording=undefined;
      if(!current()) return false;
      setCancel(undefined);
      control.disabled=false;
      control.textContent='录制语音';
      return true;
    };
    try {
      await requestVoiceCapture({
        acquire,current,createRecorder,schedule,cancelTimer,
        onError:stage=>{
          if(reset()) status.textContent=stage==='recording'
            ? '录音未完成。' : '无法录音，请检查浏览器麦克风权限。';
        },
        onReady:chunks=>{
          if(!reset()) return;
          const voice=toVoice(chunks);
          if(voice.size){status.textContent='';void send(voice,'voice');}
          else status.textContent='录音太短，请重试。';
        },
        onStarted:capture=>{
          recording=capture;
          setCancel(()=>capture.cancel());
          control.textContent='停止并发送语音';
          status.textContent='正在录音';
        },
      });
    } finally {
      if(current()) control.disabled=false;
    }
  };
}

// Bind a visible attempt to its original file and id even if the receipt is lost.
export function createAttachmentSender({current,nextRequestId,upload,onPending,onConfirmed,refresh,onExpired,onUnconfirmed,onRefreshError}) {
  return async function send(file,kind,id) {
    if (!file || !current()) return;
    const attemptId=id ?? nextRequestId();
    onPending(attemptId,file.name);
    try {
      await upload(file,kind,attemptId);
    } catch (error) {
      if (!current()) return;
      if (error?.status===401) return onExpired();
      onUnconfirmed(error,()=>send(file,kind,attemptId),attemptId,file.name);
      return;
    }
    if (!current()) return;
    onConfirmed(attemptId);
    // A read failure cannot invalidate an already verified send receipt.
    try { await refresh(); }
    catch (error) {
      if (!current()) return;
      if (error?.status===401) return onExpired();
      onRefreshError?.(error);
    }
  };
}

/** A partial snapshot cannot authorize erasing a prior conversation selection. */
export function readRoomListReceipt(receipt) {
  const invalid=()=>{throw new Error('会话列表无法确认，请重试。');};
  if(!Array.isArray(receipt?.rooms)) invalid();
  const seen=new Set();
  for(const room of receipt.rooms) {
    if(typeof room?.id!=='string'||!room.id.trim()||typeof room.name!=='string'||seen.has(room.id)) invalid();
    if(room.kind!==undefined&&room.kind!=='group'&&room.kind!=='direct') invalid();
    if(room.managed!==undefined&&typeof room.managed!=='boolean') invalid();
    if(room.unread!==undefined&&(!Number.isSafeInteger(room.unread)||room.unread<0)) invalid();
    if(room.peer!==undefined&&(typeof room.peer?.id!=='string'||!room.peer.id.trim()||typeof room.peer.name!=='string')) invalid();
    seen.add(room.id);
  }
  return receipt.rooms;
}

export function createRoomRefresher({active,load,apply,onExpired,onError}) {
  let loading=false, queued=false;
  return async function refresh() {
    if(!active()) return;
    if(loading){queued=true;return;}
    loading=true;
    try {
      const rooms=await load();
      if(active()&&!queued) apply(rooms);
    } catch(error) {
      if(!active()) return;
      if(error?.status===401) onExpired();
      else if(!queued) onError?.(error);
    } finally {
      loading=false;
      if(queued){queued=false;void refresh();}
    }
  };
}

/** Realtime hints update only their corresponding views. Invalidation also
 * applies outside chat so removed conversations do not retain local state. */
export function createChatEventHandler(state, discardCachedGroup) {
  return function onEvent(event) {
    if (event.type === 'group-membership.changed') {
      if (state.discardManagedRoom) state.discardManagedRoom(event.roomId);
      else discardCachedGroup(event.roomId);
      return;
    }
    if (state.page !== 'chat') return;
    if (event.type === 'room.changed') {
      state.refreshRooms?.();
      if (event.roomId === state.roomId) {
        state.sync?.();
        state.refreshManagedGroup?.();
      }
    }
    if (event.type === 'read.changed') state.refreshRooms?.();
    if (event.type === 'contacts.changed') state.refreshContacts?.();
    if (event.type === 'group-invites.changed') {
      state.refreshGroupInvites?.();
      state.refreshManagedGroup?.();
    }
  };
}

function replaceRoomList(state, next, purge) {
  const ids = new Set(next.map(room => room.id));
  for (const room of state.rooms) {
    if (room.managed === true && !ids.has(room.id)) purge(room.id);
  }
  state.rooms = next;
  return ids;
}

/** On re-entry, restore a saved room only when there is no current selection. */
export function initializeChatRooms(state, next, { purge, preferred }) {
  replaceRoomList(state, next, purge);
  const selected = chooseRoom(next, state.roomId ?? preferred());
  if (selected !== state.roomId) {
    state.roomId = selected;
    state.thread = null;
    state.mobile = false;
  }
}

/** Reconcile the authorized room list after a refresh or reconnect. */
export function applyRoomSnapshot(state, next, {purge,save}) {
  const ids = replaceRoomList(state, next, purge);
  if(ids.has(state.roomId)) return false;
  state.roomId=chooseRoom(next,null);
  state.thread=null;
  state.mobile=false;
  save(state.roomId ?? '');
  return true;
}

export function createRoomListApply({state,purge,save,open,paint,clearFeedback,retryFocused,restoreFocus}){
  return next=>{
    const restore=retryFocused();
    if(JSON.stringify(next)!==JSON.stringify(state.rooms)){
      if(applyRoomSnapshot(state,next,{purge,save})) open();
      else paint();
    }
    clearFeedback();
    if(restore) restoreFocus();
  };
}

/** Retire revoked membership even when the conversation UI is not mounted. */
export function discardCachedRoom(state, id, {purge,preferred,save}) {
  purge(id);
  if (state.roomId===id) {
    state.roomId=null;
    state.thread=null;
    state.mobile=false;
    state.items=[];
    state.cursor=null;
    state.hasMore=false;
  }
  state.rooms=state.rooms.filter(room=>room.id!==id);
  if (preferred()===id) save('');
}

/** Remove a room immediately on leave or membership revocation. */
export function removeVisibleRoom(state, id, {purge,save}) {
  purge(id);
  const next = state.rooms.filter(room=>room.id!==id);
  if (next.length===state.rooms.length) return 'unchanged';
  state.rooms=next;
  if (state.roomId!==id) return 'paint';
  state.roomId=chooseRoom(next,null);
  state.thread=null;
  state.mobile=false;
  save(state.roomId ?? '');
  return 'open';
}

export function chatFeedScrollTop({initial, saved, before, nearEnd, newHeight}) {
  if (initial) return saved ?? newHeight;
  return nearEnd ? newHeight : before;
}

// Leave/logout retires the view objects themselves, so late callbacks from an
// old conversation cannot write scroll state into a newly opened view.
export function createRoomViewCache() {
  const rooms = new Map();
  return {
    open(roomId, threadId = null) {
      let views = rooms.get(roomId);
      if (!views) rooms.set(roomId, views = new Map());
      let view = views.get(threadId);
      if (!view) {
        let scroll;
        view = {
          draft: { body: '', mentions: new Set(), replyTo: threadId, retry: null },
          isCurrent: () => rooms.get(roomId) === views,
          scroll: () => scroll,
          saveScroll(position) {
            if (view.isCurrent()) scroll = position ?? undefined;
          },
        };
        views.set(threadId, view);
      }
      return view;
    },
    purge: roomId => rooms.delete(roomId),
    clear: () => rooms.clear(),
  };
}

// A room view owns one history request at a time. A reconnect resync
// supersedes any queued append, and a retired view cannot start more work.
export function createHistoryRefreshQueue({ active, modern, hasMore, load }) {
  let pending = false;
  let queued = null;
  return async function refresh(explicit = false, fromStart = false) {
    if (!active()) return;
    if (pending) {
      if (fromStart) queued = 'resync';
      else if (modern && queued === null) queued = 'append';
      return;
    }
    if (!explicit && hasMore()) return;
    pending = true;
    try {
      await load(explicit, fromStart);
    } finally {
      pending = false;
      const next = queued;
      queued = null;
      if (next !== null) void refresh(true, next === 'resync');
    }
  };
}

// The server creates a new account on each POST. Coalesce repeat clicks and
// never display a key until the response identifies the requested new member.
export function createHumanInvitation(post) {
  let pending=false;
  return async function invite(name) {
    if(pending) return null;
    const displayName=name.trim();
    if(!displayName||displayName.length>80) throw new Error('请输入 1 至 80 个字符的显示名称。');
    pending=true;
    try {
      const {human,token}=await post('/api/humans',{name:displayName})??{};
      if(typeof token!=='string'||!/^aw_human_[A-Za-z0-9_-]{43}$/.test(token)||
         typeof human?.id!=='string'||!human.id.trim()||human.kind!=='human'||
         human.enabled!==true||human.name!==displayName) {
        throw new Error('未确认成员密钥。请先核对成员是否已创建，再决定是否重新提交。');
      }
      return token;
    } finally {
      pending=false;
    }
  };
}
