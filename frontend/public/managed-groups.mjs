import {groupInviteSummary,readContactListReceipt} from './chat-model.mjs';

export const mayManageGroup = role => role === 'owner' || role === 'admin';
export const mayLeaveGroup = role => role === 'admin' || role === 'member';

export function memberOperations(role, targetRole, self) {
  if (self) return [];
  if (role === 'owner' && targetRole === 'member') return ['promote','transfer','remove'];
  if (role === 'owner' && targetRole === 'admin') return ['demote','transfer','remove'];
  if (role === 'admin' && targetRole === 'member') return ['remove'];
  return [];
}

export function inviteOperations(invite, userId, managerQueue) {
  if (managerQueue && invite.status === 'pending_review') return ['approve','reject'];
  if (!managerQueue && invite.userId === userId && invite.status === 'pending_acceptance') return ['accept','decline'];
  return [];
}

export function inviteStatus(status) {
  switch (status) {
    case 'pending_review': return '等待管理员审核';
    case 'pending_acceptance': return '等待受邀人确认';
    case 'accepted': return '已接受';
    case 'rejected': return '审核未通过';
    case 'declined': return '已拒绝';
    default: return '状态未知';
  }
}

const titles = {owner:'群主', admin:'管理员', member:'成员'};
const inviteActions = {approve:'批准邀请', reject:'驳回邀请', accept:'接受群聊邀请', decline:'拒绝群聊邀请'};
const memberActions = {promote:'设为管理员', demote:'取消管理员', transfer:'转让群主', remove:'移出群聊'};
const confirmation = {transfer:'确认转让',remove:'确认移出',leave:'确认退出'};
const historyNotice = '加入后可以查看群聊历史消息与公告；在接受前无法查看。';
const endpoint = '/api/im/groups';

const patch = (api, path, action) => api(path,{method:'PATCH',data:{action}});
const routeFor = roomId => endpoint+'/'+encodeURIComponent(roomId);

async function sendGroupInvite(post,roomId,inviterId,userId) {
  const {invite}=await post(routeFor(roomId)+'/invites',{userId})??{};
  if(typeof invite?.id!=='string'||!invite.id.trim()||invite.roomId!==roomId||
     invite.inviterId!==inviterId||invite.userId!==userId||
     !['pending_review','pending_acceptance'].includes(invite.status)) {
    throw new Error('未确认邀请已发出，请刷新后核对。');
  }
}

export async function createGroup(post, rawName, managed) {
  const name=rawName.trim();
  if(!name) throw new Error('请输入群聊名称。');
  const {room}=await post(managed?endpoint:'/api/rooms',{name})??{};
  if(typeof room?.id!=='string'||!room.id.trim()||room.name!==name||
     (managed&&(room.kind!=='group'||room.managed!==true))) {
    throw new Error('未确认群聊已创建。请先核对会话列表，再决定是否重新提交。');
  }
  return room;
}

export async function sendInitialGroupInvites(post,roomId,inviterId,userIds) {
  const outcomes=await Promise.allSettled(userIds.map(userId=>sendGroupInvite(post,roomId,inviterId,userId)));
  return groupInviteSummary(outcomes);
}

export async function submitGroupCreation({post,name,managed,inviterId,invitees,active,current}) {
  const room=await createGroup(post,name,managed);
  if(!active()) return {room,stale:true};
  const outcome=managed
    ? await sendInitialGroupInvites(post,room.id,inviterId,invitees)
    : {failed:0,notice:''};
  return current()?{room,...outcome,stale:false}:{room,stale:true};
}

const decisionStatus = new Map([
  ['approve','pending_acceptance'], ['reject','rejected'], ['accept','accepted'], ['decline','declined'],
]);

// Validate the full list before replacing the last usable snapshot.
const inviteListFields=['id','roomId','userId','roomName','inviterName','userName','status'];
export function readGroupInviteList(response) {
  const rows=response?.invites;
  if(!Array.isArray(rows) || rows.some(row=>!row ||
    !inviteListFields.every(key=>typeof row[key]==='string' && row[key].trim()))) {
    throw new Error('未确认群聊邀请列表，请刷新后重试。');
  }
  return rows;
}

const memberRoles=new Set(Object.keys(titles));
export function readGroupMemberSnapshot(response) {
  if(!memberRoles.has(response?.role) || !Array.isArray(response.members) ||
    response.members.some(member=>!member || typeof member.id!=='string' || !member.id.trim() ||
      typeof member.displayName!=='string' || !memberRoles.has(member.role))) {
    throw new Error('未确认群成员列表，请刷新后重试。');
  }
  return response;
}

export function readGroupAnnouncementList(response) {
  const rows=response?.announcements;
  if(!Array.isArray(rows) || rows.some(row=>!row ||
    !['id','authorId','text'].every(key=>typeof row[key]==='string' && row[key].trim()))) {
    throw new Error('未确认群公告列表，请刷新后重试。');
  }
  return rows;
}

export function confirmGroupInviteDecision(response, expected, action) {
  const invite=response?.invite;
  const status=decisionStatus.get(action);
  if(!status || invite?.id!==expected.id || invite.roomId!==expected.roomId ||
      invite.userId!==expected.userId || invite.status!==status) {
    throw new Error('未确认群聊邀请操作，请刷新后重试。');
  }
}

async function decideInvite(api, path, invite, action) {
  confirmGroupInviteDecision(await patch(api,path,action),invite,action);
}

function inviteList({el, button, listRows}, invites, userId, managerQueue, onAction, empty) {
  return listRows(invites, invite => {
    const actions = inviteOperations(invite,userId,managerQueue);
    const summary=managerQueue ? invite.inviterName+' 邀请 '+invite.userName
      : invite.userId===userId ? invite.inviterName+' 邀请你加入 '+invite.roomName
      : '你邀请 '+invite.userName+' 加入 '+invite.roomName;
    return el('div',{class:'group-invite-row'},el('strong',{},summary),el('span',{class:'muted'},inviteStatus(invite.status)),
      actions.includes('accept')?el('p',{class:'muted'},historyNotice):null,
      actions.length?el('div',{class:'row'},...actions.map(action=>button(inviteActions[action],
        event=>onAction(invite,action,event.currentTarget),{class:'subtle'}))):null);
  },empty);
}

export function createInviteReceipts() {
  const completed=new Map();
  return {
    has:id=>completed.has(id),
    record:(id,action)=>completed.set(id,action==='accept'?'accepted':'declined'),
    apply:rows=>rows.map(row=>completed.has(row.id)?{...row,status:completed.get(row.id)}:row),
  };
}

// An invalidation received during a load supersedes both its data and errors.
export function createGroupRefresh({active, load, publish, report}) {
  let inFlight=false, queued=false;
  return async function refresh() {
    if(!active()) return;
    if(inFlight){queued=true;return;}
    inFlight=true;
    const current=()=>active()&&!queued;
    try {
      const result=await load(current);
      if(current()) publish(result);
    } catch(error) {
      if(current()) report(error);
    } finally {
      inFlight=false;
      if(queued){queued=false;void refresh();}
    }
  };
}

export function createGroupInvites(ui, {userId, active, openRoom, readNavigation=()=>null, refreshRooms=()=>{}}) {
  const {el,iconButton,notice,api}=ui;
  const content=el('div',{class:'group-invite-content'});
  const info=notice('status'), loadError=notice('status');
  const panel=el('section',{id:'group-invites','aria-label':'群聊邀请',class:'contact-panel',hidden:''},info,loadError,content);
  let working=false, last, rows=[], panelRevision=0;
  const receipts=createInviteReceipts();
  const opened=()=>active()&&!panel.hidden;
  const badge=el('span',{class:'group-invite-badge','aria-hidden':'true',hidden:''});
  const toggle=iconButton('群聊邀请','chat',()=>{
    panelRevision++;
    panel.hidden=!panel.hidden;
    toggle.setAttribute('aria-expanded',String(!panel.hidden));
    if(opened()) paint();
    void refresh();
  },{class:'icon-button group-invite-toggle','aria-controls':panel.id,'aria-expanded':'false'});
  toggle.append(badge);
  function close() {
    panelRevision++;
    panel.hidden=true;
    toggle.setAttribute('aria-expanded','false');
  }
  panel.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.stopPropagation();close();toggle.focus();}
  });
  async function onAction(invite,action,control) {
    if(working||receipts.has(invite.id)) return;
    const turn=readNavigation(), revision=panelRevision;
    const current=()=>opened()&&turn===readNavigation()&&revision===panelRevision;
    working=true;
    control.disabled=true;
    info.textContent='';
    try {
      await decideInvite(api,routeFor(invite.roomId)+'/invites/'+encodeURIComponent(invite.id),invite,action);
      if(!active()) return;
      receipts.record(invite.id,action);
      paint();
      if(action==='accept') {
        info.textContent='已加入群聊。';
        try {
          if(current() && await openRoom(invite.roomId,current)!==false && active() && revision===panelRevision) close();
        } catch {
          if(current()) info.textContent='已加入群聊，但未能打开。请从会话列表重新打开。';
        } finally {
          if(active()) void refreshRooms();
        }
        await refresh();
      } else {
        info.textContent='已拒绝群聊邀请。';
        await refresh();
      }
    } catch(error) {
      if(opened()) info.textContent=error.message;
    } finally {working=false;control.disabled=false;}
  }
  function paint() {
    const invites=receipts.apply(rows);
    const count=invites.filter(invite=>invite.userId===userId&&invite.status==='pending_acceptance').length;
    badge.hidden=!count;
    badge.textContent=count>99?'99+':String(count);
    if(count) toggle.setAttribute('aria-description',count+' 个待确认群聊邀请');
    else toggle.removeAttribute('aria-description');
    if(!opened()) return;
    const view=JSON.stringify(invites);
    if(view===last) return;
    content.replaceChildren(inviteList(ui,invites,userId,false,onAction,'暂无群聊邀请'));
    last=view;
  }
  const refresh=createGroupRefresh({
    active,
    load:async()=>readGroupInviteList(await api('/api/im/group-invites')),
    publish(invites) {
      loadError.textContent='';
      rows=invites;
      paint();
    },
    report(error) {if(opened()) loadError.textContent=error.message;},
  });
  return {toggle,panel,refresh,close};
}

export function createManagedMemberPanel(ui, {userId, active, roomId, onLeave}) {
  const {el,button,field,notice,api,post,listRows,humanTime}=ui;
  const base=routeFor(roomId);
  const info=notice('status'), loadError=notice('status');
  const retryLoad=button('重试加载',()=>{void refresh();},{class:'subtle',hidden:''});
  const body=el('div',{class:'group-admin-content'});
  const panel=el('div',{class:'member-panel managed-member-panel',hidden:''},info,loadError,retryLoad,body);
  let details, announcements=[], queue=[], friends, invitationOpen=false;
  let contactLoad=0, contactError='';
  let announcementDraft='', announcementRevision=0, selectedFriend='', pendingConfirmation;
  let working=false;
  const opened=()=>active()&&!panel.hidden;

  async function execute(control, operation, success, after) {
    if(working) {
      if(opened()) info.textContent='正在处理上一项操作。';
      return;
    }
    working=true;
    info.textContent='';
    control.disabled=true;
    try {
      // Serialize mutations, not the background refresh. Once the server has
      // committed a write, the next still-permitted control can be used.
      try {await operation();}
      finally {working=false;}
      if(!active()) return;
      info.textContent=success;
      after?.();
      await refresh();
    } catch(error) {
      if(opened()) info.textContent=error.message;
    } finally {control.disabled=false;}
  }

  function memberRow(member, role) {
    const operations=memberOperations(role,member.role,member.id===userId);
    return el('div',{class:'group-member-row'},
      el('div',{class:'group-member-identity'},el('strong',{},member.displayName),el('span',{class:'badge'},titles[member.role]??'未知角色')),
      operations.length?el('div',{class:'row'},...operations.map(action=>button(memberActions[action],event=>{
        const patchMember=async()=>{
          const receipt=await patch(api,base+'/members/'+encodeURIComponent(member.id),action);
          if(receipt?.roomId!==roomId||receipt.userId!==member.id) {
            throw new Error('未确认群成员变更，请刷新后核对成员状态。');
          }
        };
        if(confirmation[action]) {
          pendingConfirmation={action,memberId:member.id,name:member.displayName,run:patchMember};
          paint();
          panel.querySelector('[data-group-cancel]')?.focus();
        } else void execute(event.currentTarget,patchMember,'群成员角色已更新。');
      },{class:'subtle','data-group-action':action,'data-group-target':member.id}))):null);
  }

  function confirmBox(role) {
    const pending=pendingConfirmation;
    if(!pending) return null;
    const target=details.members.find(member=>member.id===pending.memberId);
    const allowed=pending.action==='leave'?mayLeaveGroup(role)
      :target&&memberOperations(role,target.role,target.id===userId).includes(pending.action);
    if(!allowed){pendingConfirmation=undefined;return null;}
    const text=pending.action==='leave'?'退出后将无法访问群聊与公告。'
      :pending.action==='transfer'?'确认把群主权限转让给 '+pending.name+'？你将成为普通成员。'
        :'确认移出 '+pending.name+'？对方将无法再访问该群。';
    return el('div',{class:'group-confirm'},el('p',{},text),el('div',{class:'row'},
      button(confirmation[pending.action],event=>execute(event.currentTarget,pending.run,'已更新群成员。',()=>{
        pendingConfirmation=undefined;
        if(pending.action==='leave') onLeave(roomId);
        else paint();
      }),{class:'primary','data-group-confirm':''}),
      button('取消',()=>{
        pendingConfirmation=undefined;
        paint();
        [...panel.querySelectorAll('[data-group-action]')].find(control=>
          control.dataset.groupAction===pending.action&&
          control.dataset.groupTarget===(pending.memberId??'')
        )?.focus();
      },{class:'subtle','data-group-cancel':''})));
  }

  function inviteForm() {
    if(!invitationOpen) return null;
    if(contactError) return el('div',{class:'row'},
      el('p',{role:'status'},'好友列表未加载：'+contactError),
      button('重试加载好友',()=>{void loadFriends();},{class:'subtle'}));
    if(!friends) return el('p',{role:'status'},'正在载入好友…');
    const currentMembers=new Set(details.members.map(member=>member.id));
    const choices=friends.filter(friend=>!currentMembers.has(friend.id));
    if(!choices.length) return el('p',{class:'muted'},'没有可邀请的好友。');
    const select=el('select',{'aria-label':'选择好友',required:'',onchange:()=>{selectedFriend=select.value;}},
      el('option',{value:''},'请选择好友'),...choices.map(friend=>el('option',{value:friend.id},friend.name)));
    select.value=choices.some(friend=>friend.id===selectedFriend)?selectedFriend:'';
    const send=el('button',{type:'submit',class:'primary'},'发送邀请');
    return el('form',{class:'group-form',onsubmit:event=>{
      event.preventDefault();
      const targetId=select.value;
      if(!targetId) return;
      void execute(send,()=>sendGroupInvite(post,roomId,userId,targetId),'已发出邀请。',()=>{
        selectedFriend='';
        invitationOpen=false;
        paint();
      });
    }},field('选择好友',select),send);
  }

  async function loadFriends() {
    const request=++contactLoad;
    contactError='';
    friends=undefined;
    paint();
    // Hiding the panel does not cancel its invitation draft or lookup.
    const current=()=>request===contactLoad&&active()&&invitationOpen;
    try {
      const result=await api('/api/contacts');
      if(!current()) return;
      friends=readContactListReceipt(result).friends;
      paint();
      if(opened()) panel.querySelector('select')?.focus();
    } catch(error) {
      if(!current()) return;
      contactError=error instanceof Error?error.message||'请重试':'请重试';
      paint();
    }
  }

  function toggleInviteForm() {
    invitationOpen=!invitationOpen;
    if(invitationOpen) void loadFriends();
    else {contactLoad++;paint();}
  }

  function announcementSection(role) {
    const input=el('textarea',{maxlength:'2000',required:'',rows:'2',oninput:()=>{announcementDraft=input.value;announcementRevision++;}});
    input.value=announcementDraft;
    const send=el('button',{type:'submit',class:'primary'},'发布公告');
    const form=el('form',{class:'group-form',onsubmit:event=>{
      event.preventDefault();
      const text=input.value.trim();
      if(!text) return;
      const sentRevision=announcementRevision;
      void execute(send,async()=>{
        const {announcement}=await post(base+'/announcements',{text})??{};
        if(typeof announcement?.id!=='string'||!announcement.id.trim()||
           announcement.authorId!==userId||announcement.text!==text) {
          throw new Error('未确认群公告已发布，请刷新后核对。');
        }
      },'已发布公告。',()=>{
        if(announcementRevision!==sentRevision) return;
        announcementDraft='';
        const editor=panel.querySelector('[aria-label="群公告"] textarea');
        if(editor) editor.value='';
      });
    }},field('公告内容',input),send);
    return el('section',{'aria-label':'群公告'},el('h2',{},'群公告'),mayManageGroup(role)?form:null,
      listRows(announcements,announcement=>{
        const author=details.members.find(member=>member.id===announcement.authorId);
        return el('article',{class:'group-announcement'},el('p',{},announcement.text),
          el('span',{class:'muted'},[author?.displayName,humanTime(announcement.createdAt)].filter(Boolean).join(' · ')));
      },'暂无公告'));
  }

  function paint() {
    if(!opened()||!details) return;
    const role=details.role;
    body.replaceChildren(
      el('section',{'aria-label':'群成员'},
        el('h2',{},'群成员'),el('p',{class:'muted'},'你的角色：'+(titles[role]??'未知角色')),
        listRows(details.members,member=>memberRow(member,role),'暂无群成员'),
        confirmBox(role),
        el('div',{class:'row'},button('邀请好友',toggleInviteForm,{class:'subtle','aria-expanded':String(invitationOpen)}),
          mayLeaveGroup(role)?button('退出群聊',()=>{
            pendingConfirmation={action:'leave',run:async()=>{
              const receipt=await post(base+'/leave',{});
              if(receipt?.roomId!==roomId||receipt.userId!==userId) {
                throw new Error('未确认退出群聊，请刷新后核对成员状态。');
              }
            }};
            paint();
            panel.querySelector('[data-group-cancel]')?.focus();
          },{class:'subtle','data-group-action':'leave','data-group-target':''}):null),
        inviteForm()),
      mayManageGroup(role)?el('section',{'aria-label':'待审核邀请'},el('h2',{},'待审核邀请'),
        inviteList(ui,queue,userId,true,(invite,action,control)=>execute(control,
          ()=>decideInvite(api,base+'/invites/'+encodeURIComponent(invite.id),invite,action),'已处理群聊邀请。'),'暂无待审核邀请')):null,
      announcementSection(role));
  }

  const refresh=createGroupRefresh({
    active:opened,
    async load(current) {
      const [snapshot,news]=await Promise.all([api(base),api(base+'/announcements')]);
      if(!current()) return null;
      const next=readGroupMemberSnapshot(snapshot);
      const nextAnnouncements=readGroupAnnouncementList(news);
      const pending=mayManageGroup(next.role)?readGroupInviteList(await api(base+'/invites')):[];
      return [next,nextAnnouncements,pending.filter(invite=>invite.status==='pending_review')];
    },
    publish(next) {
      const previous=JSON.stringify([details,announcements,queue]);
      loadError.textContent='';
      retryLoad.hidden=true;
      [details,announcements,queue]=next;
      if(previous!==JSON.stringify(next)||!body.childElementCount) paint();
    },
    report(error) {
      loadError.textContent='群聊信息未刷新：'+error.message;
      retryLoad.hidden=false;
    },
  });
  function open() {
    paint();
    return refresh();
  }
  function dismissConfirmation() {
    // A hidden member panel must not retain an unconfirmed destructive action.
    pendingConfirmation=undefined;
  }
  return {panel,open,refresh,dismissConfirmation};
}
