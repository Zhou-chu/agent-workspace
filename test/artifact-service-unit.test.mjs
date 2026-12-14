import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openArtifacts} from '../server/artifacts.mjs';

const actor={id:'h1',kind:'human'};
const taskId='task1';
const input={clientRequestId:'save1',name:'会议纪要.md',kind:'markdown',text:'会议记录\n'};
function fixture({task={room_id:'room1',status:'open'},prior,count=0,list=[],found}={}){
  const calls=[];
  const read=(name,value)=>(...args)=>{calls.push([name,...args]);return value;};
  const db={
    exec:()=>{},
    prepare(sql){
      if(sql.startsWith('SELECT room_id')) return {get:read('task',task)};
      if(sql.includes('ORDER BY')) return {all:read('list',list)};
      if(sql.includes('AND id=?')) return {get:read('find',found)};
      if(sql.includes('AND author_id=?')) return {get:read('prior',prior)};
      if(sql.includes('count(*)')) return {get:read('count',{total:count})};
      if(sql.startsWith('INSERT')) return {run:read('insert')};
      assert.fail('Unexpected artifact query');
    },
  };
  const artifacts=openArtifacts(db,{tx:fn=>fn(),requireMembership:read('member'),
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});}});
  return {artifacts,calls};
}

test('save preserves Unicode content and measures the stored UTF-8 bytes',()=>{
  const {artifacts,calls}=fixture();
  const item=artifacts.create(actor,taskId,input);
  assert.equal(item.bytes,Buffer.byteLength(input.text));
  assert.equal(item.name,input.name);
  assert.ok(item.id&&Number.isFinite(Date.parse(item.createdAt)));
  assert.deepEqual(calls,[['task',taskId],['member',actor,'room1'],['prior',taskId,actor.id,input.clientRequestId],
    ['count',taskId],['insert',item.id,taskId,actor.id,input.clientRequestId,input.name,input.kind,input.text,item.bytes,item.createdAt]]);
});

test('retrying the same request returns the existing receipt without adding another artifact',()=>{
  const prior={id:'saved',task_id:taskId,author_id:actor.id,name:input.name,kind:input.kind,text:input.text,bytes:13,created_at:'2026-12-14T12:00:00Z'};
  const {artifacts,calls}=fixture({prior,count:20});
  assert.equal(artifacts.create(actor,taskId,input).id,prior.id);
  assert.throws(()=>artifacts.create(actor,taskId,{...input,text:'修订稿'}),{status:409});
  assert.ok(calls.every(([action])=>!['count','insert'].includes(action)));
});

test('UTF-8 limits and task quota are checked before storage',()=>{
  const first=fixture();
  const text='字'.repeat((24*1024)/3);
  assert.equal(first.artifacts.create(actor,taskId,{...input,text}).bytes,24*1024);
  assert.throws(()=>first.artifacts.create(actor,taskId,{...input,text:text+'字'}),{status:413});
  const full=fixture({count:20});
  assert.throws(()=>full.artifacts.create(actor,taskId,input),{status:409});
  assert.ok(full.calls.every(([action])=>action!=='insert'));
});

test('task listing returns metadata; the detail operation returns the selected text',()=>{
  const row={id:'saved',task_id:taskId,author_id:actor.id,name:input.name,kind:input.kind,text:input.text,bytes:13,created_at:'2026-12-14T12:00:00Z'};
  const {artifacts,calls}=fixture({list:[row],found:row});
  const info={id:row.id,taskId,authorId:actor.id,name:input.name,kind:input.kind,bytes:row.bytes,createdAt:row.created_at};
  assert.deepEqual(artifacts.list(actor,taskId),[info]);
  assert.deepEqual(artifacts.get(actor,taskId,row.id),{...info,text:input.text});
  assert.deepEqual(calls,[['task',taskId],['member',actor,'room1'],['list',taskId],['task',taskId],['member',actor,'room1'],['find',taskId,row.id]]);
});

test('invalid draft fields return actionable validation before checking storage',()=>{
  for(const [change,message] of [
    [{format:'markdown'},'Unrecognized artifact fields'],
    [{clientRequestId:''},'Invalid artifact request ID'],
    [{kind:'pdf'},'Unsupported artifact kind'],
    [{name:'会议纪要.txt'},'Invalid artifact name'],
    [{text:'  '},'Invalid artifact text'],
  ]){
    const {artifacts,calls}=fixture();
    assert.throws(()=>artifacts.create(actor,taskId,{...input,...change}),{status:400,message});
    assert.deepEqual(calls,[['task',taskId],['member',actor,'room1']]);
  }
});

test('asking for a deleted task or a missing artifact reports which record is absent',()=>{
  const missingTask=fixture({task:null});
  assert.throws(()=>missingTask.artifacts.list(actor,taskId),{status:404,message:'Task not found'});
  const missingFile=fixture();
  assert.throws(()=>missingFile.artifacts.get(actor,taskId,'archived'),{status:404,message:'Artifact not found'});
});
