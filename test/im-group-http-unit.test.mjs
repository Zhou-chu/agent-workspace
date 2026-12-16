import assert from 'node:assert/strict';
import {test} from 'node:test';
import {handleGroupRequest,isGroupPath} from '../server/im-group-http.mjs';

const actor={kind:'human',id:'owner'};
const invitation={roomId:'planning',id:'inv-1',inviterId:'owner',userId:'member',status:'pending'};
const prefix='/api/im/groups';
function run({path=prefix,method='GET',input={},groups={},calls=[]}={}){
  return handleGroupRequest({
    req:{headers:{}},res:{},method,path,actor,groups,
    realtime:{
      notifyRoom:(...args)=>calls.push(['room',...args]),
      notifyGroupInvites:(...args)=>calls.push(['invite',...args]),
      notifyGroupMembership:(...args)=>calls.push(['membership',...args]),
    },
    body:()=>input,
    json:(_res,status,payload)=>({status,payload}),
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},
  });
}

test('dispatches personal invites, group detail and announcement reads',async()=>{
  const groups={
    personalInvites:a=>{assert.equal(a,actor);return [invitation];},
    detail:(a,id)=>{assert.equal(a,actor);return {room:{id}};},
    announcements:(a,id)=>{assert.equal(a,actor);assert.equal(id,'planning');return [];},
  };
  assert.equal(isGroupPath(prefix+'-archive'),false);
  assert.equal(isGroupPath(prefix+'/planning'),true);
  assert.deepEqual(await run({path:'/api/im/group-invites',groups}),{status:200,payload:{invites:[invitation]}});
  assert.deepEqual(await run({path:prefix+'/planning',groups}),{status:200,payload:{room:{id:'planning'}}});
  assert.deepEqual(await run({path:prefix+'/planning/announcements',groups}),{status:200,payload:{announcements:[]}});
});

test('new invite returns 201 and notifies once; repeating it returns existing receipt silently',async()=>{
  const calls=[];
  let changed=true;
  const groups={invite:(a,roomId,userId)=>{
    assert.deepEqual([a,roomId,userId],[actor,'planning','member']);
    return {invite:invitation,changed,presented:true};
  }};
  const request={path:prefix+'/planning/invites',method:'POST',input:{userId:'member'},groups,calls};
  assert.deepEqual(await run(request),{status:201,payload:{invite:invitation}});
  changed=false;
  assert.deepEqual(await run(request),{status:200,payload:{invite:invitation}});
  assert.deepEqual(calls,[['invite','planning','owner','member']]);
});

test('accept updates the group view once while a decline only updates the invite',async()=>{
  for(const status of ['accepted','declined']){
    const calls=[];
    const response={...invitation,status};
    let changed=true;
    const action=status==='accepted'?'accept':'decline';
    const groups={decide:(a,roomId,id,value)=>{
      assert.deepEqual([a,roomId,id,value],[actor,'planning','inv-1',action]);
      return {invite:response,changed,presented:false};
    }};
    const request={path:prefix+'/planning/invites/inv-1',method:'PATCH',input:{action},groups,calls};
    assert.deepEqual(await run(request),{status:200,payload:{invite:response}});
    changed=false;
    await run(request);
    assert.deepEqual(calls,[['invite','planning','owner',null],...(status==='accepted'?[['room','planning']]:[])]);
  }
});

test('leaving refreshes membership and withdrawn invitations without a write body',async()=>{
  const calls=[];
  const groups={leave:(a,id)=>{
    assert.deepEqual([a,id],[actor,'planning']);
    return {userId:'owner',withdrawn:[{...invitation,presented:true}]};
  }};
  const response=await run({path:prefix+'/planning/leave',method:'POST',groups,calls});
  assert.deepEqual(response,{status:200,payload:{roomId:'planning',userId:'owner'}});
  assert.deepEqual(calls,[['membership','owner','planning'],['invite','planning','owner','member'],['room','planning']]);
});
