import { test } from 'node:test';
import assert from 'node:assert/strict';

test('group role policy never offers an operation the current human role cannot take', async ()=>{
  const {memberOperations, mayLeaveGroup, mayManageGroup}=await import('../public/managed-groups.mjs');
  assert.deepEqual(memberOperations('owner','owner',true),[]);
  assert.deepEqual(memberOperations('owner','member',false),['promote','transfer','remove']);
  assert.deepEqual(memberOperations('owner','admin',false),['demote','transfer','remove']);
  assert.deepEqual(memberOperations('admin','member',false),['remove']);
  assert.deepEqual(memberOperations('admin','owner',false),[]);
  assert.deepEqual(memberOperations('admin','admin',false),[]);
  assert.deepEqual(memberOperations('member','member',false),[]);
  assert.deepEqual(['owner','admin','member','guest'].map(mayManageGroup),[true,true,false,false]);
  assert.deepEqual(['owner','admin','member','guest'].map(mayLeaveGroup),[false,true,true,false]);
});

test('invitation review, recipient consent, and status notices are distinct', async ()=>{
  const {inviteOperations, inviteStatus}=await import('../public/managed-groups.mjs');
  const invite={inviterId:'sender',userId:'recipient',status:'pending_review'};
  assert.deepEqual(inviteOperations(invite,'sender',false),[]);
  assert.deepEqual(inviteOperations(invite,'recipient',false),[]);
  assert.deepEqual(inviteOperations(invite,'manager',true),['approve','reject']);
  invite.status='pending_acceptance';
  assert.deepEqual(inviteOperations(invite,'sender',false),[]);
  assert.deepEqual(inviteOperations(invite,'recipient',false),['accept','decline']);
  for(const status of ['accepted','rejected','declined','unknown']) {
    assert.deepEqual(inviteOperations({...invite,status},'recipient',true),[]);
  }
  assert.equal(inviteStatus('pending_review'),'等待管理员审核');
  assert.equal(inviteStatus('pending_acceptance'),'等待受邀人确认');
});

test('completed invitation states remain distinguishable',async()=>{
  const {inviteStatus}=await import('../public/managed-groups.mjs');
  assert.deepEqual(['accepted','rejected','declined','unknown'].map(inviteStatus),['已接受','审核未通过','已拒绝','状态未知']);
});

test('acknowledged invitation decisions take precedence over delayed pending reads',async()=>{
  const {createInviteReceipts}=await import('../public/managed-groups.mjs');
  const receipts=createInviteReceipts();
  const rows=[{id:'a',status:'pending_acceptance'},{id:'b',status:'pending_acceptance'},{id:'c',status:'pending_review'}];
  assert.equal(receipts.has('a'),false);
  receipts.record('a','accept');
  receipts.record('b','decline');
  assert.equal(receipts.has('a'),true);
  assert.equal(receipts.has('b'),true);
  assert.deepEqual(receipts.apply(rows).map(row=>row.status),['accepted','declined','pending_review']);
  assert.deepEqual(rows.map(row=>row.status),['pending_acceptance','pending_acceptance','pending_review']);
  assert.equal(receipts.apply([{id:'c',status:'rejected'}])[0].status,'rejected');
});

test('invitation receipt confirms the matching group, person and requested decision',async()=>{
  const {confirmGroupInviteDecision}=await import('../public/managed-groups.mjs');
  const invite={id:'i1',roomId:'group',userId:'user'};
  assert.doesNotThrow(()=>confirmGroupInviteDecision({invite:{...invite,status:'pending_acceptance'}},invite,'approve'));
  assert.doesNotThrow(()=>confirmGroupInviteDecision({invite:{...invite,status:'rejected'}},invite,'reject'));
  for (const received of [
    null, {...invite,userId:'different',status:'accepted'}, {...invite,roomId:'different',status:'accepted'},
    {...invite,status:'pending_acceptance'},
  ]) assert.throws(()=>confirmGroupInviteDecision({invite:received},invite,'accept'),/未确认群聊邀请操作/);
  assert.throws(()=>confirmGroupInviteDecision({invite},invite,'open'),/未确认群聊邀请操作/);
});

test('invite reads preserve empty and forward-compatible lists but reject incomplete snapshots',async()=>{
  const {readGroupInviteList}=await import('../public/managed-groups.mjs');
  const invite={id:'invite',roomId:'room',userId:'user',roomName:'Planning',inviterName:'Alice',userName:'Bob',status:'future_status'};
  const rows=[invite];
  assert.equal(readGroupInviteList({invites:rows}),rows);
  assert.deepEqual(readGroupInviteList({invites:[]}),[]);
  for (const payload of [null, {}, {invites:{}}, {invites:[null]}, {invites:[invite,{...invite,roomId:' '}]}]) {
    assert.throws(()=>readGroupInviteList(payload),/未确认群聊邀请列表/);
  }
});

test('announcement reads distinguish a confirmed empty list from an incomplete refresh', async()=>{
  const {readGroupAnnouncementList}=await import('../public/managed-groups.mjs');
  const rows=[{id:'notice-1',authorId:'owner',text:'会议改到下午',createdAt:'2026-12-16T00:00:00Z'}];
  assert.equal(readGroupAnnouncementList({announcements:rows}),rows);
  assert.deepEqual(readGroupAnnouncementList({announcements:[]}),[]);
  for(const payload of [null, {}, {announcements:{}}, {announcements:[null]},
    {announcements:[...rows,{id:'notice-2',authorId:'owner'}]}]) {
    assert.throws(()=>readGroupAnnouncementList(payload),/未确认群公告列表/);
  }
});

test('group detail only accepts a usable member snapshot',async()=>{
  const {readGroupMemberSnapshot}=await import('../public/managed-groups.mjs');
  const member={id:'alice',displayName:'Alice',role:'member'};
  const snapshot={role:'owner',members:[member]};
  assert.equal(readGroupMemberSnapshot(snapshot),snapshot);
  assert.deepEqual(readGroupMemberSnapshot({role:'member',members:[]}).members,[]);
  for(const payload of [null,{role:'owner'}, {role:'unknown',members:[]},
    {role:'owner',members:[null]}, {role:'admin',members:[{...member,id:' '}]},
    {role:'admin',members:[{...member,displayName:undefined}]},
    {role:'admin',members:[{...member,role:'unknown'}]}]){
    assert.throws(()=>readGroupMemberSnapshot(payload),/未确认群成员列表/);
  }
});

test('initial group invites count only acknowledgments for the requested room and friend',async()=>{
  const {sendInitialGroupInvites}=await import('../public/managed-groups.mjs');
  const calls=[];
  const post=async(path,{userId})=>{
    calls.push([path,userId]);
    if(userId==='offline') throw new Error('暂时不可用');
    if(userId==='incomplete') return {};
    return {invite:{id:'invite-'+userId,roomId:'group-1',inviterId:'owner',
      userId:userId==='mismatch'?'other':userId,status:'pending_acceptance'}};
  };
  const result=await sendInitialGroupInvites(post,'group-1','owner',['alice','incomplete','mismatch','offline']);
  assert.equal(result.sent,1);
  assert.equal(result.failed,3);
  assert.match(result.notice,/群聊已创建.*3 个邀请未确认/);
  assert.deepEqual(calls.map(([path,id])=>[path,id]),['alice','incomplete','mismatch','offline'].map(id=>['/api/im/groups/group-1/invites',id]));
});

test('group refresh coalesces invalidations and publishes only the latest result or error',async()=>{
  const {createGroupRefresh}=await import('../public/managed-groups.mjs');
  const pending=[], seen=[];
  let active=true;
  const refresh=createGroupRefresh({active:()=>active,
    load:current=>new Promise((resolve,reject)=>pending.push({resolve,reject,current})),
    publish:value=>seen.push(value),report:error=>seen.push(error.message)});
  const first=refresh();
  assert.equal(pending[0].current(),true);
  await Promise.all([refresh(),refresh()]);
  assert.equal(pending[0].current(),false);
  pending[0].reject(new Error('superseded'));
  await first;
  assert.equal(pending.length,2);
  assert.deepEqual(seen,[]);
  pending[1].resolve('latest');
  await Promise.resolve();
  assert.deepEqual(seen,['latest']);
  const failed=refresh();
  pending[2].reject(new Error('current failure'));
  await failed;
  assert.deepEqual(seen,['latest','current failure']);
  const retired=refresh();
  await refresh();
  active=false;
  pending[3].resolve('retired');
  await retired;
  await refresh();
  assert.equal(pending.length,4);
  assert.deepEqual(seen,['latest','current failure']);
});

test('group creation dispatch checks the name and the exact receipt contract', async () => {
  const { createGroup } = await import('../public/managed-groups.mjs');
  const calls=[];
  let room={id:'new-group',name:'研究组',kind:'group',managed:true,unread:0};
  const post=async (path,body)=>{calls.push({path,body});return {room};};
  await assert.rejects(createGroup(post,'   ',true),/请输入群聊名称/);
  assert.deepEqual(calls,[]);
  assert.equal(await createGroup(post,' 研究组 ',true),room);
  assert.deepEqual(calls,[{path:'/api/im/groups',body:{name:'研究组'}}]);
  for(const receipt of [undefined, {...room,id:' '}, {...room,name:'别的群'}, {...room,kind:'direct'}, {...room,managed:false}]) {
    room=receipt;
    await assert.rejects(createGroup(post,'研究组',true),/未确认群聊已创建/);
  }
  room={id:'legacy',name:'研究组'};
  assert.equal(await createGroup(post,'研究组',false),room);
  assert.deepEqual(calls.at(-1),{path:'/api/rooms',body:{name:'研究组'}});
});

test('group creation confirms the group independently of failed initial invites', async ()=>{
  const {submitGroupCreation}=await import('../public/managed-groups.mjs');
  const room={id:'group-1',name:'讨论组',kind:'group',managed:true};
  const seen=[];
  const post=async(path,data)=>{
    seen.push([path,data]);
    if(path==='/api/im/groups')return {room};
    if(data.userId==='late')return {};
    return {invite:{id:'1',roomId:room.id,inviterId:'owner',userId:data.userId,status:'pending_acceptance'}};
  };
  const result=await submitGroupCreation({post,name:' 讨论组 ',managed:true,inviterId:'owner',invitees:['ok','late'],active:()=>true,current:()=>true});
  assert.equal(result.room,room);
  assert.equal(result.failed,1);
  assert.match(result.notice,/群聊已创建/);
  assert.deepEqual(seen.map(([,data])=>data),[{name:'讨论组'},{userId:'ok'},{userId:'late'}]);
});

test('late group completion does not reopen a dismissed form or navigate the current conversation', async ()=>{
  const {submitGroupCreation}=await import('../public/managed-groups.mjs');
  let current=true,active=true;
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const room={id:'group-1',name:'讨论组',kind:'group',managed:true};
  const seen=[];
  const post=async(path)=>{
    seen.push(path);
    if(path==='/api/im/groups')return {room};
    return pending;
  };
  const result=submitGroupCreation({post,name:room.name,managed:true,inviterId:'owner',invitees:['friend'],active:()=>active,current:()=>current});
  await Promise.resolve();
  current=false;
  release({invite:{id:'1',roomId:room.id,inviterId:'owner',userId:'friend',status:'pending_acceptance'}});
  assert.deepEqual(await result,{room,stale:true});
  assert.equal(seen.length,2);
  active=false;
  seen.length=0;
  assert.deepEqual(await submitGroupCreation({post,name:room.name,managed:true,inviterId:'owner',invitees:['friend'],active:()=>active,current:()=>current}),{room,stale:true});
  assert.deepEqual(seen,['/api/im/groups']);
});
