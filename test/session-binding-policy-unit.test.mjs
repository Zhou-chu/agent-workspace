import assert from 'node:assert/strict';
import test from 'node:test';
import {openSessionBindings} from '../server/session-bindings.mjs';

const owner={id:'owner'};
const room={roomId:'room-a',agentId:'agent-a'};
const request={...room,hostId:'desktop',harness:'codex',sessionId:'study-session',generation:2,expectedBindingId:null};
function fixture({prior, latest, task, candidate, receipt, enrolled=true, member=true}={}){
  const writes=[];
  const checks=[];
  const db={
    exec(){},
    prepare(sql){
      return {
        get(...args){
          if(sql.includes('FROM session_route_receipts')) return receipt;
          if(sql.includes('JOIN workspace_hosts')) return candidate;
          if(sql.includes('FROM tasks')) return task;
          if(sql.includes('FROM actors a')) return member?{id:'agent-a'}:undefined;
          if(sql.includes('FROM workspace_hosts')) return enrolled?{id:'desktop'}:undefined;
          if(sql.includes('ORDER BY generation')) return latest;
          if(sql.includes('WHERE room_id=? AND agent_id=?')) return prior;
          assert.fail('Unexpected session binding read');
        },
        run(...args){writes.push([sql,...args]);},
      };
    },
  };
  const bindings=openSessionBindings(db,{
    requireOwner:a=>assert.equal(a.id,owner.id),
    requireMembership:(a,r)=>checks.push([a.id,r]),
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},
    tx:fn=>fn(),
  });
  return {bindings,writes,checks};
}

test('replacing a room session retires the exact prior binding then records the new generation',()=>{
  const prior={id:'old-binding',owner_id:'owner',generation:1};
  const latest={...prior,room_id:'room-a',agent_id:'agent-a',active:1};
  const {bindings,writes,checks}=fixture({prior,latest});
  assert.deepEqual(bindings.owner.inspect(owner,room),{id:'old-binding',generation:1});
  const next=bindings.owner.set(owner,{...request,expectedBindingId:'old-binding'});
  assert.equal(next.generation,2);
  assert.match(writes[0][0],/^UPDATE session_bindings/);
  assert.equal(writes[0][1],'old-binding');
  assert.match(writes[1][0],/^INSERT INTO session_bindings/);
  assert.deepEqual(writes[1].slice(1),[next.id,'owner','room-a','agent-a',null,'desktop','codex','study-session',2]);
  assert.deepEqual(checks,[['owner','room-a'],['owner','room-a']]);
});

test('a stale room binding is preserved when a concurrent replacement was already saved',()=>{
  const {bindings,writes}=fixture({prior:{id:'current-binding',owner_id:'owner'}});
  assert.throws(()=>bindings.owner.set(owner,{...request,expectedBindingId:'older-binding'}),
    {status:409,message:'Session binding changed'});
  assert.deepEqual(writes,[]);
});

test('task reminders freeze a selection only while the task is active',()=>{
  for(const [status,expected] of [['in_progress','task-binding'],['done',null]]){
    const {bindings,writes}=fixture({task:{status},candidate:{id:'task-binding'}});
    bindings.freeze('reminder','owner','room-a','agent-a','task-a');
    assert.match(writes[0][0],/^INSERT INTO session_route_receipts/);
    assert.deepEqual(writes[0].slice(1),['reminder',expected]);
  }
});

test('the receipt distinguishes blocked from selected and never claims dispatch',()=>{
  for(const [stored,expected] of [
    [undefined,null],
    [{binding_id:null,generation:null},{status:'blocked_no_binding',bindingId:null,generation:null}],
    [{binding_id:'picked',generation:3},{status:'selected_not_dispatched',bindingId:'picked',generation:3}],
  ]){
    const {bindings}=fixture({receipt:stored});
    assert.deepEqual(bindings.owner.receipt(owner,{...room,messageId:'message-a'}),expected);
  }
});

test('ordinary unready selections leave the current scope untouched with a specific reason',()=>{
  const cases=[
    [{member:false},{},404,'Owned room agent not found'],
    [{enrolled:false},{},404,'Enrolled host not found'],
    [{task:{status:'done'}},{taskId:'already-done'},400,'Task must be active and assigned to this room agent'],
    [{latest:{id:'old',room_id:room.roomId,agent_id:room.agentId,generation:2,active:0}},{},409,'Native session generation or active scope conflicts'],
    [{latest:{id:'active',room_id:room.roomId,agent_id:room.agentId,generation:1,active:1}},{},409,'Native session generation or active scope conflicts'],
  ];
  for(const [options,input,status,message] of cases){
    const {bindings,writes}=fixture(options);
    assert.throws(()=>bindings.owner.set(owner,{...request,...input}),{status,message});
    assert.deepEqual(writes,[]);
  }
});

test('retiring a binding requires its current identifier and returns the retired state',()=>{
  const {bindings,writes}=fixture({prior:{id:'active',owner_id:owner.id}});
  assert.throws(()=>bindings.owner.retire(owner,{...room,expectedBindingId:'old'}),{status:409});
  assert.deepEqual(writes,[]);
  assert.deepEqual(bindings.owner.retire(owner,{...room,expectedBindingId:'active'}),{id:'active',status:'retired'});
  assert.deepEqual(writes,[['UPDATE session_bindings SET active=0 WHERE id=?','active']]);
  const absent=fixture();
  assert.equal(absent.bindings.owner.inspect(owner,room),null);
  assert.throws(()=>absent.bindings.owner.retire(owner,{...room,expectedBindingId:null}),{status:404});
});

test('session provider and generation must be valid before considering any replacement',()=>{
  const {bindings,writes}=fixture();
  for(const input of [{harness:'unknown'},{generation:0},{generation:1.5}]){
    assert.throws(()=>bindings.owner.set(owner,{...request,...input}),{status:400,message:'Invalid native session identity'});
  }
  assert.deepEqual(writes,[]);
});
