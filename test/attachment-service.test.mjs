import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {attachmentService} from '../server/im-attachments.mjs';

const actor={id:'alice'};
function harness({send, remove, attachmentError}={}) {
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
      if(attachmentError) throw attachmentError;
      return {id:'stored',name:'notes.txt',size:2,sha256:createHash('sha256').update('ok').digest('hex')};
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

// Header fixtures exercise media recognition without image decoding or external I/O.
for (const [name,kind,mime,bytes] of [
  ['版面.png','image','image/png',Buffer.from('89504e470d0a1a0a','hex')],
  ['活动.jpg','image','image/jpeg',Buffer.from('ffd8ff','hex')],
  ['插图.webp','image','image/webp',Buffer.from('RIFF0000WEBP')],
  ['动图.gif','image','image/gif',Buffer.from('GIF87a')],
  ['动画.gif','image','image/gif',Buffer.from('GIF89a')],
  ['语音.webm','voice','audio/webm',Buffer.from('1a45dfa3','hex')],
]) {
  test('records ordinary '+name+' attachment metadata without changing the supplied bytes',async()=>{
    const {service,blobs}=harness();
    const message=await service.send(actor,'general',request(name,kind,mime,bytes));
    const attachment=message.attachment;
    assert.deepEqual([attachment.name,attachment.kind,attachment.mime,attachment.size],[name,kind,mime,bytes.length]);
    assert.deepEqual(blobs.get(attachment.id),bytes);
  });
}

test('an empty selection does not leave a file or a message in the room',async()=>{
  const {service,calls,blobs}=harness();
  await assert.rejects(service.send(actor,'general',request('notes.txt','file','text/plain')),{status:400});
  assert.deepEqual(calls.map(([step])=>step),['member']);
  assert.equal(blobs.size,0);
});

test('an interrupted ordinary attachment stream leaves no partial object or chat message',async()=>{
  const {service,calls,blobs}=harness();
  const req=request('会议记录.txt','file','text/plain');
  const interruption=Error('synthetic stream interrupted');
  const broken=Readable.from((async function*(){
    yield Buffer.from('first chunk');
    throw interruption;
  })());
  broken.headers=req.headers;
  await assert.rejects(service.send(actor,'general',broken),error=>error===interruption);
  assert.deepEqual(calls.map(([step])=>step),['member']);
  assert.equal(blobs.size,0);
});

test('a voice upload accepts a media type with optional whitespace around its parameters',async()=>{
  const {service,blobs}=harness();
  const bytes=Buffer.from('1a45dfa3','hex');
  const message=await service.send(actor,'general',request('口述.webm','voice','Audio/WebM ; codecs=opus',bytes));
  assert.equal(message.attachment.mime,'audio/webm');
  assert.equal(message.attachment.kind,'voice');
  assert.deepEqual(blobs.get(message.attachment.id),bytes);
});

test('a same-size corrupted attachment is not returned as a successful download',async()=>{
  const {service,blobs}=harness();
  blobs.set('stored',Buffer.from('no'));
  await assert.rejects(service.get(actor,'general','message-1'),{status:404});
  blobs.set('stored',Buffer.from('ok'));
  assert.deepEqual((await service.get(actor,'general','message-1')).bytes,Buffer.from('ok'));
});

test('oversized ordinary uploads are rejected before a message or object is stored',async()=>{
  const announced=harness(), streamed=harness();
  const declared=request('large-notes.txt','file','text/plain',Buffer.from('ignored'));
  declared.headers['content-length']=String(10*1024*1024+1);
  await assert.rejects(announced.service.send(actor,'general',declared),{status:413});
  const unknown=request('large-notes.txt','file','text/plain',Buffer.alloc(10*1024*1024),Buffer.from('over'));
  await assert.rejects(streamed.service.send(actor,'general',unknown),{status:413});
  for(const h of [announced,streamed]){
    assert.deepEqual(h.calls.map(([step])=>step),['member']);
    assert.equal(h.blobs.size,0);
  }
});

test('an ordinary file at the exact attachment limit is stored intact',async()=>{
  const {service,blobs}=harness();
  const bytes=Buffer.alloc(10*1024*1024,1);
  const req=request('会议资料.zip','file','application/zip',bytes);
  req.headers['content-length']=String(bytes.length);
  const {attachment}=await service.send(actor,'general',req);
  assert.equal(attachment.size,bytes.length);
  assert.equal(attachment.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(blobs.get(attachment.id),bytes);
});

test('unsupported camera and microphone formats leave no object or message',async()=>{
  for(const [name,kind,type,bytes] of [
    ['照片.heic','image','image/heic',Buffer.from('camera file')],
    ['扫描.webp','image','image/webp',Buffer.from('RIFF0000WAVE')],
    ['录音.m4a','voice','audio/mp4',Buffer.from('recording')],
  ]){
    const {service,calls,blobs}=harness();
    await assert.rejects(service.send(actor,'general',request(name,kind,type,bytes)),{status:415});
    assert.deepEqual(calls,[['member','alice','general']]);
    assert.equal(blobs.size,0);
  }
});

test('text-only retraction writes the message state without touching media storage',async()=>{
  const {service,calls}=harness({attachmentError:Object.assign(Error('no attachment'),{status:404})});
  assert.deepEqual(await service.retract(actor,'general','text-1'),{id:'text-1',retracted:true});
  assert.deepEqual(calls,[['lookup','alice','general','text-1'],['retract','alice','general','text-1']]);
});

test('a temporary metadata failure does not retract or delete the attachment',async()=>{
  const problem=Object.assign(Error('synthetic metadata outage'),{status:503});
  const {service,calls}=harness({attachmentError:problem});
  await assert.rejects(service.retract(actor,'general','media-1'),error=>error===problem);
  assert.deepEqual(calls,[['lookup','alice','general','media-1']]);
});

test('closing an incomplete attachment never stores partial bytes or leaves the request pending',async()=>{
  const {service,calls,blobs}=harness();
  const req=new Readable({read(){}});
  req.headers=request('笔记.txt','file','text/plain').headers;
  const uploading=service.send(actor,'general',req);
  req.emit('data',Buffer.from('first chunk only'));
  req.destroy();
  let timer;
  try {
    await assert.rejects(Promise.race([
      uploading,
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('upload remained pending after close')),100);}),
    ]),{status:400,message:'Attachment upload interrupted'});
  } finally {clearTimeout(timer);}
  assert.deepEqual(calls.map(([step])=>step),['member']);
  assert.equal(blobs.size,0);
});
