import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attachmentService} from '../server/im-attachments.mjs';

const actor={id:'alice'};
function harness({send, remove}={}) {
  const calls=[];
  const blobs=new Map();
  const store={
    requireRoomMember(user,room) {calls.push(['member',user.id,room]);},
    send(user,room,input,attachment) {
      calls.push(['send',user.id,room,input]);
      return send?.(attachment) ?? {id:'message-1',attachment};
    },
    getMessageAttachment(user,room,id) {
      calls.push(['lookup',user.id,room,id]);
      return {id:'stored',name:'notes.txt',size:2};
    },
    retractMessage(user,room,id) {
      calls.push(['retract',user.id,room,id]);
      return {id,retracted:true};
    },
  };
  const objects={
    async put(id,bytes){calls.push(['put',id]);blobs.set(id,bytes);},
    async delete(id){calls.push(['delete',id]);if(remove) await remove(id);blobs.delete(id);},
    async get(id){calls.push(['get',id]);return blobs.get(id);},
  };
  return {service:attachmentService({store,objects}),calls,blobs};
}
function request(name,kind,type,...chunks) {
  const req=Readable.from(chunks);
  req.headers={'x-agentchat-file-name':encodeURIComponent(name),'x-agentchat-media-kind':kind,'x-agentchat-request-id':'test-1','content-type':type};
  return req;
}

test('stores and hashes a multi-chunk ordinary file before sending',async()=>{
  const {service,calls,blobs}=harness();
  const message=await service.send(actor,'general',request('会议记录.txt','file','text/plain',Buffer.from('a'),Buffer.from('b')));
  const id=message.attachment.id;
  assert.deepEqual(message.attachment,{id,name:'会议记录.txt',kind:'file',size:2,mime:'application/octet-stream',sha256:createHash('sha256').update('ab').digest('hex')});
  assert.deepEqual(blobs.get(id),Buffer.from('ab'));
  assert.deepEqual(calls.map(([step])=>step),['member','member','put','send']);
});

test('removes a temporary copy when a retry returns the existing message',async()=>{
  const done={id:'same-message',attachment:{id:'stored'}};
  const {service,calls,blobs}=harness({send:()=>done});
  blobs.set('stored',Buffer.from('ok'));
  assert.equal(await service.send(actor,'general',request('notes.txt','file','text/plain',Buffer.from('ok'))),done);
  const temporary=calls.find(([step])=>step==='put')[1];
  assert.notEqual(temporary,'stored');
  assert.deepEqual(calls.at(-1),['delete',temporary]);
  assert.deepEqual([...blobs.keys()],['stored']);
});

test('cleans up the object if message creation fails',async()=>{
  const failure=new Error('synthetic message transaction failure');
  const {service,calls,blobs}=harness({send:()=>{throw failure;}});
  await assert.rejects(service.send(actor,'general',request('notes.txt','file','text/plain',Buffer.from('ok'))),error=>error===failure);
  assert.deepEqual(calls.map(([step])=>step),['member','member','put','send','delete']);
  assert.equal(blobs.size,0);
});

test('loads the stored attachment and removes it after ordinary retraction',async()=>{
  const {service,calls,blobs}=harness();
  blobs.set('stored',Buffer.from('ok'));
  assert.deepEqual((await service.get(actor,'general','message-1')).bytes,Buffer.from('ok'));
  assert.deepEqual(await service.retract(actor,'general','message-1'),{id:'message-1',retracted:true});
  assert.deepEqual(calls.map(([step])=>step),['lookup','get','lookup','lookup','retract','delete']);
  assert.equal(blobs.size,0);
});

test('reports an unavailable stored attachment without pretending to download it',async()=>{
  const {service,blobs}=harness();
  await assert.rejects(service.get(actor,'general','message-1'),{status:404});
  blobs.set('stored',Buffer.from('o'));
  await assert.rejects(service.get(actor,'general','message-1'),{status:404});
});

test('preserves a successful retraction if object cleanup needs a later retry',async t=>{
  const warn=t.mock.method(console,'warn',()=>{});
  const {service,calls,blobs}=harness({remove:async()=>{throw new Error('synthetic storage outage');}});
  blobs.set('stored',Buffer.from('ok'));
  assert.deepEqual(await service.retract(actor,'general','message-1'),{id:'message-1',retracted:true});
  assert.deepEqual(calls.at(-1),['delete','stored']);
  assert.equal(warn.mock.callCount(),1);
});
