import test from 'node:test';
import assert from 'node:assert/strict';
import {createApiClient, imSocketUrl, readRealtimeEvent} from '../public/api-client.mjs';

test('GET and JSON POST share browser session and do not use cached responses', async () => {
  const requests=[];
  const {api,post}=createApiClient({fetchImpl:async (...args)=>{
    requests.push(args);
    return Response.json({ok:true});
  }});
  assert.deepEqual(await api('/api/rooms'),{ok:true});
  assert.deepEqual(await post('/api/rooms/general/messages',{body:'notes'}),{ok:true});
  assert.deepEqual(requests,[
    ['/api/rooms',{credentials:'same-origin',cache:'no-store',method:'GET',headers:{Accept:'application/json'},body:undefined}],
    ['/api/rooms/general/messages',{credentials:'same-origin',cache:'no-store',method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:'{"body":"notes"}'}],
  ]);
});

test('raw attachment keeps original bytes, media type, filename and request identity',async()=>{
  const bytes=new File(['draft'],'笔记.txt',{type:'text/plain'});
  const {uploadAttachment}=createApiClient({fetchImpl:async (path,options)=>{
    assert.equal(path,'/api/rooms/general/attachments');
    assert.equal(options.method,'POST');
    assert.equal(options.body,bytes);
    assert.deepEqual(options.headers,{
      'Content-Type':'text/plain','X-AgentChat-Media-Kind':'file',
      'X-AgentChat-File-Name':encodeURIComponent('笔记.txt'),'X-AgentChat-Request-Id':'original-request',
    });
    return Response.json({message:{id:'m1'}},{status:201});
  }});
  assert.deepEqual(await uploadAttachment('/api/rooms/general/attachments',bytes,'file','original-request'),{message:{id:'m1'}});
});

test('errors preserve login status and never automatically repeat an uncertain send',async()=>{
  const responses=[
    Response.json({error:'登录已失效'},{status:401}),
    new Response('maintenance',{status:503}),
    new Response('malformed',{status:200}),
    new TypeError('temporarily offline'),
  ];
  let calls=0;
  const {post}=createApiClient({fetchImpl:async()=>{
    const result=responses[calls++];
    if(result instanceof Error) throw result;
    return result;
  }});
  const send=()=>post('/api/rooms/general/messages',{body:'notes'});
  await assert.rejects(send(),{status:401,message:'登录已失效'});
  await assert.rejects(send(),{status:503,message:'服务返回 503'});
  await assert.rejects(send(),{message:'服务返回了无法读取的内容'});
  await assert.rejects(send(),{message:'temporarily offline'});
  assert.equal(calls,4);
});

test('realtime accepts five published notifications and ignores other frames without syncing',()=>{
  for(const type of ['room.changed','read.changed','group-membership.changed']) {
    assert.deepEqual(readRealtimeEvent(JSON.stringify({type,roomId:'general'})),{type,roomId:'general'});
    assert.equal(readRealtimeEvent(JSON.stringify({type})),null);
  }
  for(const type of ['contacts.changed','group-invites.changed']) {
    assert.deepEqual(readRealtimeEvent(JSON.stringify({type})),{type});
  }
  for(const body of ['garbled','null','[]','{"type":"future.changed"}',new Blob()]) {
    assert.equal(readRealtimeEvent(body),null);
  }
  assert.equal(imSocketUrl('https://example.test/workspace/chat').href,'wss://example.test/ws');
  assert.equal(imSocketUrl('http://127.0.0.1:1234/').href,'ws://127.0.0.1:1234/ws');
});
