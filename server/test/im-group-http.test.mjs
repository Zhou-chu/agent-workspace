import assert from 'node:assert/strict';
import {test} from 'node:test';
import {handleGroupRequest} from '../im-group-http.mjs';

const root='/api/im/groups/group-one';
const actor={kind:'human',id:'alex'};
const invite={roomId:'group-one',inviterId:'alex',userId:'sam',status:'accepted'};

async function dispatch({path,method='GET',payload,groups,realtime={}}){
  const req={headers:{}},res={};
  return handleGroupRequest({req,res,method,path,actor,groups,realtime,
    body:async received=>{assert.equal(received,req);return payload;},
    json:(received,status,value)=>{assert.equal(received,res);return {status,value};},
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},
  });
}

test('lists the signed-in member inbox separately from the group invitation list',async()=>{
  const groups={
    personalInvites:subject=>{assert.equal(subject,actor);return [{id:'personal'}];},
    groupInvites:(subject,room)=>{assert.equal(subject,actor);assert.equal(room,'group-one');return [{id:'outgoing'}];},
  };
  assert.deepEqual(await dispatch({path:'/api/im/group-invites',groups}),{status:200,value:{invites:[{id:'personal'}]}});
  assert.deepEqual(await dispatch({path:root+'/invites',groups}),{status:200,value:{invites:[{id:'outgoing'}]}});
});

test('a repeated invitation returns the existing record without re-notifying',async()=>{
  const notices=[];
  for(const changed of [true,false]){
    const result=await dispatch({path:root+'/invites',method:'POST',payload:{userId:'sam'},
      groups:{invite:(subject,room,user)=>{assert.deepEqual([subject,room,user],[actor,'group-one','sam']);return {invite,changed,presented:false};}},
      realtime:{notifyGroupInvites:(...args)=>notices.push(args)}});
    assert.deepEqual(result,{status:changed?201:200,value:{invite}});
  }
  assert.deepEqual(notices,[['group-one','alex',null]]);
});

test('only a newly accepted invitation triggers room refresh',async()=>{
  for(const [status,changed,expected] of [
    ['accepted',true,[['invite','group-one','alex','sam'],['room','group-one']]],
    ['declined',true,[['invite','group-one','alex','sam']]],
    ['accepted',false,[]],
  ]){
    const notices=[],record={...invite,status};
    const result=await dispatch({path:root+'/invites/invite-one',method:'PATCH',payload:{action:status==='accepted'?'accept':'decline'},
      groups:{decide:(subject,room,id,action)=>{
        assert.deepEqual([subject,room,id,action],[actor,'group-one','invite-one',status==='accepted'?'accept':'decline']);
        return {invite:record,changed,presented:true};
      }},
      realtime:{notifyGroupInvites:(...args)=>notices.push(['invite',...args]),notifyRoom:(...args)=>notices.push(['room',...args])}});
    assert.deepEqual(result,{status:200,value:{invite:record}});
    assert.deepEqual(notices,expected);
  }
});

test('leaving a group refreshes the departed member, withdrawn invites and room once',async()=>{
  const notices=[];
  const result=await dispatch({path:root+'/leave',method:'POST',
    groups:{leave:(subject,room)=>{assert.deepEqual([subject,room],[actor,'group-one']);return {userId:'alex',withdrawn:[{...invite,presented:true}]};}},
    realtime:{
      notifyGroupMembership:(...args)=>notices.push(['membership',...args]),
      notifyGroupInvites:(...args)=>notices.push(['invite',...args]),
      notifyRoom:(...args)=>notices.push(['room',...args]),
    }});
  assert.deepEqual(result,{status:200,value:{roomId:'group-one',userId:'alex'}});
  assert.deepEqual(notices,[['membership','alex','group-one'],['invite','group-one','alex','sam'],['room','group-one']]);
});
