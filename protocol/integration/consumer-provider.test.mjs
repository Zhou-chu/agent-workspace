import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {WebSocket} from 'ws';
import {createWorkspaceServer} from '../../server/index.mjs';
import {openWorkspace} from '../../server/workspace.mjs';
import {createImRealtime} from '../../server/im-realtime.mjs';
import {createChatPayload} from '../../frontend/public/chat-model.mjs';
import {validate} from '../index.mjs';
import {createApiClient, imSocketUrl, readRealtimeEvent} from '../../frontend/public/api-client.mjs';

function conforms(schema,value){
  const result=validate(schema,value);
  assert.equal(result.valid,true,JSON.stringify(result.errors));
  return value;
}

test('actual frontend request, actual backend responses and actual realtime events share the message contract',{timeout:7000},async t=>{
  const store=openWorkspace(':memory:','Owner');
  const token=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:token,webDir:null,imObjects:{},createRealtime:createImRealtime});
  let socket;
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    socket?.terminate();
    server.stopImRealtime();
    await new Promise(resolve=>server.close(resolve));
    store.close();
  });
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie;
  async function call(path,body,expected){
    const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{
      Origin:origin,...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})
    },body:JSON.stringify(body)});
    assert.equal(response.status,expected);
    return {value:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const base='/api/rooms/general/messages';
  conforms('Error',(await call(base,undefined,401)).value);
  cookie=(await call('/api/login',{token},200)).cookie;
  assert.match(cookie,/^workspace_session=/);
  socket=new WebSocket(imSocketUrl(origin),{origin,headers:{Cookie:cookie}});
  await once(socket,'open');
  const payload=conforms('MessageSend',createChatPayload({body:'hello',mentions:[]},'contract1'));
  const event=once(socket,'message');
  const browser=createApiClient({fetchImpl:async(path,options)=>{
    const response=await fetch(origin+path,{...options,headers:{...options.headers,Origin:origin,Cookie:cookie}});
    assert.equal(response.status,201);
    return response;
  }});
  const sent=conforms('MessageReceipt',await browser.post(base,payload));
  const [wire]=await event;
  assert.deepEqual(readRealtimeEvent(String(wire)),conforms('RealtimeEvent',JSON.parse(String(wire))));
  const page=conforms('MessagePage',(await call(base,undefined,200)).value);
  assert.deepEqual(page.messages,[sent.message]);
  const read=conforms('ReadRequest',{cursor:page.nextCursor});
  conforms('ReadReceipt',(await call('/api/rooms/general/read',read,200)).value);
  const retracted=conforms('MessageReceipt',(await call(base+'/'+sent.message.id+'/retract',{},200)).value);
  assert.equal(typeof retracted.message.retractedAt,'string');
  const latest=conforms('MessagePage',(await call(base,undefined,200)).value);
  assert.deepEqual(latest.messages,[retracted.message]);
});
