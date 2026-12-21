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

test('attachments without a declared media type still upload as original bytes',async()=>{
  const file=new File(['notes'],'notes.txt');
  const {uploadAttachment}=createApiClient({fetchImpl:async (_path,options)=>{
    assert.equal(options.headers['Content-Type'],'application/octet-stream');
    assert.equal(options.headers['X-AgentChat-File-Name'],'notes.txt');
    assert.equal(options.body,file);
    return Response.json({message:{id:'m1'}},{status:201});
  }});
  assert.deepEqual(await uploadAttachment('/api/rooms/general/attachments',file,'file','attachment-1'),{message:{id:'m1'}});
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
    for(const roomId of [undefined, null, 1, '', '   ']) {
      assert.equal(readRealtimeEvent(JSON.stringify({type,roomId})),null);
    }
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

test('realtime retries with backoff, reconciles once after open, and ignores stale events',async()=>{
  const {createImConnection}=await import('../public/api-client.mjs');
  const sockets=[], timers=new Map(), events=[];
  let sequence=0;
  const connection=createImConnection({
    location:'https://example.test/chat',
    connect(url) {
      assert.equal(url.href,'wss://example.test/ws');
      const socket=new EventTarget();
      socket.close=()=>socket.dispatchEvent(new Event('close'));
      sockets.push(socket);
      return socket;
    },
    schedule(run,delay){timers.set(++sequence,{run,delay});return sequence;},
    cancel(id){timers.delete(id);},
    onOpen(){events.push('open');},
    onEvent(event){events.push(event);},
  });
  const retry=delay=>{
    assert.equal(timers.size,1);
    const [id,timer]=[...timers][0]; assert.equal(timer.delay,delay);
    timers.delete(id); timer.run();
  };
  const message=(socket,type)=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type})}));
  connection.start();
  connection.start();
  assert.equal(sockets.length,1);
  assert.equal(connection.isConnected(),false);
  sockets[0].close(); retry(200);
  sockets[1].close(); retry(400);
  sockets[0].dispatchEvent(new Event('open'));
  message(sockets[0],'contacts.changed');
  assert.deepEqual(events,[]);
  sockets[2].dispatchEvent(new Event('open'));
  sockets[2].dispatchEvent(new Event('open'));
  message(sockets[2],'unknown');
  message(sockets[2],'contacts.changed');
  assert.deepEqual(events,['open',{type:'contacts.changed'}]);
  assert.equal(connection.isConnected(),true);
  sockets[2].close();
  assert.equal(connection.isConnected(),false);
  assert.equal([...timers.values()][0].delay,200);
  const stale=[...timers.values()][0].run;
  connection.stop(); stale();
  assert.equal(timers.size,0);
  assert.equal(sockets.length,3);
  connection.start();
  assert.equal(sockets.length,4);
  connection.stop();
  assert.equal(timers.size,0);
});

test('a failed WebSocket constructor retries without wedging the current session', async () => {
  const {createImConnection}=await import('../public/api-client.mjs');
  let attempts=0, retry=null, opens=0;
  const socket=new EventTarget();
  socket.close=()=>socket.dispatchEvent(new Event('close'));
  const connection=createImConnection({
    location:'https://example.test/chat',
    connect() {
      if (++attempts===1) throw new DOMException('Temporarily unavailable', 'NetworkError');
      return socket;
    },
    schedule(run,delay) { retry={run,delay}; return 1; },
    cancel(){ retry=null; },
    onOpen(){ opens++; },
    onEvent:assert.fail,
  });
  assert.doesNotThrow(()=>connection.start());
  assert.equal(retry.delay,200);
  retry.run();
  socket.dispatchEvent(new Event('open'));
  assert.equal(attempts,2);
  assert.equal(opens,1);
  connection.stop();
});

test('a stalled handshake is retired, retried, and cannot deliver events after replacement', async () => {
  const {createImConnection}=await import('../public/api-client.mjs');
  const sockets=[], timers=new Map(), events=[];
  let sequence=0;
  const connection=createImConnection({
    location:'https://example.test/chat',
    connect() {
      const socket=new EventTarget();
      socket.closed=0;
      socket.close=()=>{socket.closed++;socket.dispatchEvent(new Event('close'));};
      sockets.push(socket);
      return socket;
    },
    schedule(run,delay){timers.set(++sequence,{run,delay});return sequence;},
    cancel(id){timers.delete(id);},
    onOpen(){events.push('open');},
    onEvent(event){events.push(event);},
  });
  const next=delay=>{
    assert.equal(timers.size,1);
    const [id,timer]=[...timers][0];
    assert.equal(timer.delay,delay);
    timers.delete(id);
    timer.run();
    return timer.run;
  };
  connection.start();
  const expired=next(10000);
  assert.equal(sockets[0].closed,1);
  next(200);
  sockets[0].dispatchEvent(new Event('open'));
  assert.deepEqual(events,[]);
  const now=[...timers.values()][0].run;
  sockets[1].dispatchEvent(new Event('open'));
  expired(); now();
  assert.equal(sockets[1].closed,0);
  assert.equal(timers.size,0);
  assert.deepEqual(events,['open']);
  sockets[1].close(); next(200);
  const stopped=[...timers.values()][0].run;
  connection.stop(); stopped();
  assert.equal(sockets.length,3);
  assert.equal(sockets[2].closed,1);
  assert.equal(timers.size,0);
});

test('a successful HTTP status cannot turn a JSON scalar into a mutation receipt', async () => {
  for(const value of [true, false, 1, 0, 'accepted', '', null]) {
    const {post}=createApiClient({fetchImpl:async()=>Response.json(value)});
    await assert.rejects(post('/api/rooms/general/messages/example/retract',{}),{
      message:'服务返回了无法读取的内容',
    });
  }
  for(const value of [{ok:true}, []]) {
    const {api}=createApiClient({fetchImpl:async()=>Response.json(value)});
    assert.deepEqual(await api('/api/rooms'),value);
  }
});

test('repeated WebSocket constructor failures cap the retry delay and stop retires the retry', async () => {
  const {createImConnection}=await import('../public/api-client.mjs');
  let attempts=0, retry;
  const connection=createImConnection({
    location:'https://example.test/chat',
    connect(){attempts++; throw new Error('temporarily offline');},
    schedule(run,delay){retry={run,delay}; return attempts;},
    cancel(){retry=undefined;},
    onOpen:assert.fail,
    onEvent:assert.fail,
  });
  connection.start();
  for(const delay of [200,400,800,1600,3000]){
    assert.equal(retry.delay,delay);
    retry.run();
  }
  assert.equal(retry.delay,3000);
  const retired=retry.run;
  connection.stop();
  assert.equal(retry,undefined);
  retired();
  assert.equal(attempts,6);
  connection.start();
  assert.equal(retry.delay,200);
  connection.stop();
});

test('an array cannot acknowledge a write, but array reads remain compatible', async () => {
  const {api,post}=createApiClient({fetchImpl:async()=>Response.json([])});
  assert.deepEqual(await api('/api/rooms'),[]);
  await assert.rejects(post('/api/rooms/general/messages',{body:'纪要'}),{
    message:'服务返回了无法读取的内容',
  });
  for(const method of ['PUT','PATCH','DELETE']) {
    await assert.rejects(api('/api/rooms/general',{method}),{message:'服务返回了无法读取的内容'});
  }
});

test('HTTP errors retain their status when a proxy sends an empty or non-text description', async () => {
  for(const error of ['', '   ', ['maintenance'], {message:'maintenance'}, false]) {
    let calls=0;
    const {post}=createApiClient({fetchImpl:async()=>{calls++;return Response.json({error},{status:503});}});
    await assert.rejects(post('/api/rooms/general/messages',{body:'纪要'}),{status:503,message:'服务返回 503'});
    assert.equal(calls,1);
  }
});
