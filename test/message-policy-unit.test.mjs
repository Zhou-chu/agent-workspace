import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as workspace from '../server/workspace.mjs';

const request={clientRequestId:'request-1',body:'你好',mentions:['b','a','a'],replyTo:'thread'};
const attachment={id:'blob-1',name:'notes.txt',mime:'text/plain',kind:'file',size:6,sha256:'a'.repeat(64)};
const send=(patch={}, file=null, room='room')=>workspace.normalizeMessageSend(room,{...request,...patch},file);

test('message retry keeps the persisted digest format and ignores mention order and repeated IDs',()=>{
  const normalized=send();
  assert.deepEqual(normalized,{
    attachment:null,clientRequestId:'request-1',body:'你好',replyTo:'thread',taskRef:null,mentions:['a','b'],
    fingerprint:workspace.digest(JSON.stringify(['room','你好',['a','b'],'thread',null])),
  });
  assert.equal(normalized.fingerprint,send({clientRequestId:'another',mentions:['a','b']}).fingerprint);
  for(const patch of [{body:'other'},{replyTo:'other'},{taskRef:'task'},{mentions:['b']}])
    assert.notEqual(normalized.fingerprint,send(patch).fingerprint);
  assert.notEqual(normalized.fingerprint,send({},null,'another-room').fingerprint);
});

test('attachment retries keep byte identity and permit only attachments to omit the body',()=>{
  const normalized=send({body:undefined},attachment);
  assert.equal(normalized.body,'');
  assert.equal(normalized.fingerprint,send({body:''},{...attachment,id:'blob-2'}).fingerprint);
  assert.notEqual(normalized.fingerprint,send({body:''},{...attachment,sha256:'b'.repeat(64)}).fingerprint);
  for(const patch of [{body:undefined},{body:' '},{clientRequestId:''},{replyTo:7},{mentions:{}},{mentions:['']},{mentions:Array(17).fill('a')}])
    assert.throws(()=>send(patch),{status:400});
  assert.throws(()=>send({}, {...attachment,size:0}),{status:400});
});

test('message pages use remembered positions only in the absence of an explicit cursor',()=>{
  const page=(input,previous=null)=>workspace.normalizeMessagePage(input,previous);
  assert.deepEqual(page({}),{cursor:'0',after:0,limit:50});
  assert.deepEqual(page({},42),{cursor:'42',after:42,limit:50});
  assert.deepEqual(page({after:'0007',limit:'100'},42),{cursor:'0007',after:7,limit:100});
  assert.deepEqual(page({after:4,limit:1}),{cursor:'4',after:4,limit:1});
  for(const input of [{after:'1.5'},{after:-1},{after:'9007199254740992'},{limit:0},{limit:101},{limit:2.5}])
    assert.throws(()=>page(input),{status:400,message:'Invalid pagination'});
});
