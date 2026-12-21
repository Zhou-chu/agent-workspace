import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRoomMembershipPolicy, reject } from '../server/workspace.mjs';

const owner = { id: 'owner' };
function fixture({direct=false, managed=false, target, memberAllowed=true}={}) {
  const calls=[];
  let inTransaction=false;
  const record=(name,...args)=>{
    assert.equal(inTransaction,true,`${name} must run in the transaction`);
    calls.push([name,...args]);
  };
  const change=createRoomMembershipPolicy({
    requireOwner(actor) {
      assert.equal(inTransaction,false);
      if(actor.id!==owner.id) reject(403,'Human owner required');
    },
    transaction(operation) {
      inTransaction=true;
      try { return operation(); } finally { inTransaction=false; }
    },
    requireMembership(actor,room) {
      record('room',actor.id,room);
      if(!memberAllowed) reject(404,'Room not found');
    },
    isDirect(room) {record('direct',room); return direct;},
    isManaged(room) {record('managed',room); return managed;},
    getActor(id) {record('lookup',id); return target;},
    addMember: (...args)=>record('add',...args),
    removeMember: (...args)=>record('remove',...args),
    retireAgent: (...args)=>record('retire',...args),
  });
  return {change,calls};
}

test('legacy membership validates the actor and boolean before room lookup',()=>{
  const {change,calls}=fixture();
  assert.throws(()=>change({id:'guest'},'room','peer',1,'human'),{status:403});
  assert.throws(()=>change(owner,'room','peer',1,'human'),{status:400});
  assert.deepEqual(calls,[]);
});

for(const [scenario,configuration,status,message] of [
  ['nonmember',{memberAllowed:false},404,'Room not found'],
  ['private conversation',{direct:true},409,'Direct conversation participants are fixed'],
  ['managed group',{managed:true},409,'Use managed group membership operations'],
]) {
  test(`${scenario} cannot use the legacy participant change route`,()=>{
    const {change,calls}=fixture(configuration);
    for(const kind of ['human','agent']) assert.throws(()=>change(owner,'room','peer',true,kind),{status,message});
    assert.equal(calls.some(([name])=>['lookup','add','remove','retire'].includes(name)),false);
  });
}

test('only the permitted participant kind can be changed, and the owner cannot be removed',()=>{
  for(const [target,kind] of [
    [null,'human'], [null,'agent'],
    [{id:'other',kind:'agent',ownerId:'other-owner',enabled:true},'agent'],
    [{id:'owner',kind:'human',enabled:true},'human'],
    [{id:'peer',kind:'human',enabled:true},'agent'],
    [{id:'peer',kind:'agent',ownerId:owner.id,enabled:true},'human'],
  ]) {
    const {change,calls}=fixture({target});
    assert.throws(()=>change(owner,'room','peer',false,kind),{status:404});
    assert.equal(calls.at(-1)[0],'lookup');
  }
});

for(const kind of ['human','agent']) test(`${kind} receipts stay stable and only agent removal retires bindings`,()=>{
  const target={id:'peer',kind,ownerId:owner.id,enabled:true};
  const {change,calls}=fixture({target});
  const key=kind==='agent'?'agentId':'humanId';
  assert.deepEqual(change(owner,'room','peer',true,kind),{roomId:'room',[key]:'peer',member:true});
  assert.deepEqual(calls.at(-1),['add','room','peer']);
  target.enabled=false;
  assert.throws(()=>change(owner,'room','peer',true,kind),{status:409});
  assert.equal(calls.at(-1)[0],'lookup');
  assert.deepEqual(change(owner,'room','peer',false,kind),{roomId:'room',[key]:'peer',member:false});
  assert.deepEqual(calls.slice(-1)[0],kind==='agent'?['retire','room','peer']:['remove','room','peer']);
  if(kind==='agent') assert.deepEqual(calls.at(-2),['remove','room','peer']);
});
