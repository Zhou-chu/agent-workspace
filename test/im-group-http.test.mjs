import assert from 'node:assert/strict';
import {test} from 'node:test';
import {handleGroupRequest,isGroupPath} from '../server/im-group-http.mjs';

const base='/api/im/groups', room=base+'/group-1', inbox='/api/im/group-invites';
const actor={id:'alice',kind:'human'};
const invite={id:'invite-1',roomId:'group-1',inviterId:'alice',userId:'bob'};
const notice={id:'announcement-1',text:'Meeting at 10'};

function dispatch(method,path,{input,answer={},push=true}={}){
  const request={headers:{}},response={},calls=[];
  const groups=Object.fromEntries(Object.entries(answer).map(([name,value])=>[name,(...args)=>{
    calls.push([name,...args]);
    return value;
  }]));
  const realtime={
    notifyRoom:id=>calls.push(['room',id]),
    ...(push?{
      notifyGroupInvites:(...args)=>calls.push(['invites',...args]),
      notifyGroupMembership:(...args)=>calls.push(['membership',...args]),
    }:{}),
  };
  const result=handleGroupRequest({
    req:request,res:response,method,path,actor,groups,realtime,
    body:async actual=>{assert.equal(actual,request);calls.push(['body']);return input;},
    json:(actual,status,value)=>{assert.equal(actual,response);return {status,value};},
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},
  });
  return {result,calls};
}

test('routes group collection, nested rooms and personal inbox separately from other IM paths',()=>{
  for(const path of [base,room,inbox]) assert.equal(isGroupPath(path),true);
  for(const path of ['/api/im/messages',base+'-archive','/api/im/group-invites-old']) assert.equal(isGroupPath(path),false);
});

test('serves normal group reads without parsing a body or emitting realtime writes',async()=>{
  for(const [path,name,args,value] of [
    [inbox,'personalInvites',[actor],{invites:[invite]}],
    [room,'detail',[actor,'group-1'],{room:{id:'group-1'}}],
    [room+'/invites','groupInvites',[actor,'group-1'],{invites:[invite]}],
    [room+'/announcements','announcements',[actor,'group-1'],{announcements:[notice]}],
  ]){
    const result=name==='detail'?value:Object.values(value)[0];
    const h=dispatch('GET',path,{answer:{[name]:result}});
    assert.deepEqual(await h.result,{status:200,value});
    assert.deepEqual(h.calls,[[name,...args]]);
  }
});

test('creates a room and publishes its announcement only after calling the domain service',async()=>{
  const input={name:'Reading group'};
  const created={id:'group-1'};
  const first=dispatch('POST',base,{input,answer:{create:created}});
  assert.deepEqual(await first.result,{status:201,value:{room:created}});
  assert.deepEqual(first.calls,[['body'],['create',actor,input],['room','group-1']]);
  const body={text:notice.text};
  const second=dispatch('POST',room+'/announcements',{input:body,answer:{announce:notice}});
  assert.deepEqual(await second.result,{status:201,value:{announcement:notice}});
  assert.deepEqual(second.calls,[['body'],['announce',actor,'group-1',body],['room','group-1']]);
});

test('new and replayed invitations have different status and never notify on a replay',async()=>{
  for(const [changed,presented,status,notifications] of [
    [true,true,201,[['invites','group-1','alice','bob']]],
    [true,false,201,[['invites','group-1','alice',null]]],
    [false,true,200,[]],
  ]){
    const h=dispatch('POST',room+'/invites',{input:{userId:'bob'},answer:{invite:{invite,changed,presented}}});
    assert.deepEqual(await h.result,{status,value:{invite}});
    assert.deepEqual(h.calls,[['body'],['invite',actor,'group-1','bob'],...notifications]);
  }
});

test('acceptance refreshes the room, while declined and unchanged decisions do not',async()=>{
  for(const [action,status,changed,notifications] of [
    ['accept','accepted',true,[['invites','group-1','alice','bob'],['room','group-1']]],
    ['decline','declined',true,[['invites','group-1','alice','bob']]],
    ['accept','accepted',false,[]],
  ]){
    const decided={...invite,status};
    const h=dispatch('PATCH',room+'/invites/invite-1',{input:{action},answer:{decide:{invite:decided,changed,presented:true}}});
    assert.deepEqual(await h.result,{status:200,value:{invite:decided}});
    assert.deepEqual(h.calls,[['body'],['decide',actor,'group-1','invite-1',action],...notifications]);
  }
});

test('leaving updates membership, clears affected invites, and works without optional notification methods',async()=>{
  for(const push of [true,false]){
    const h=dispatch('POST',room+'/leave',{push,answer:{leave:{userId:'alice',withdrawn:[{...invite,presented:true}]}}});
    assert.deepEqual(await h.result,{status:200,value:{roomId:'group-1',userId:'alice'}});
    assert.deepEqual(h.calls,[['leave',actor,'group-1'],...(push?[['membership','alice','group-1'],['invites','group-1','alice','bob']]:[]),['room','group-1']]);
  }
});

test('removing a member notifies membership, while changing a role refreshes only the room',async()=>{
  for(const action of ['remove','promote']){
    const h=dispatch('PATCH',room+'/members/bob',{input:{action},answer:{member:{userId:'bob',withdrawn:[]}}});
    assert.deepEqual(await h.result,{status:200,value:{roomId:'group-1',userId:'bob'}});
    assert.deepEqual(h.calls,[['body'],['member',actor,'group-1','bob',action],...(action==='remove'?[['membership','bob','group-1']]:[]),['room','group-1']]);
  }
});

test('unsupported methods never consume a body or issue a group notification',async()=>{
  for(const [method,path] of [
    ['GET',base], ['GET',room+'/leave'], ['PUT',room+'/announcements'],
    ['GET',room+'/members/bob'], ['PUT',room+'/invites/invite-1'],
  ]){
    const h=dispatch(method,path);
    await assert.rejects(h.result,{status:404,message:'Group route not found'});
    assert.deepEqual(h.calls,[]);
  }
});
