import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createWorkspaceServer } from '../server/index.mjs';
import { openWorkspace } from '../server/workspace.mjs';

test('modern IM UI handles invitations, lost upload replies, and realtime retractions', {timeout:9000}, async t=>{
  const ownerToken=randomBytes(32).toString('hex');
  const store=openWorkspace(':memory:','Alice');
  const objects=new Map();
  const invalidations=[];
  const server=createWorkspaceServer({store,ownerToken,
    imObjects:{
      async put(id,bytes){objects.set(id,bytes);},
      async get(id){return objects.get(id)??null;},
      async delete(id){objects.delete(id);},
    },
    createRealtime:()=>({notifyRoom:roomId=>invalidations.push(roomId),close(){}}),
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const nativeFetch=globalThis.fetch;
  const dom=new JSDOM(await (await nativeFetch(origin)).text(),{url:origin,pretendToBeVisual:true});
  t.after(async()=>{
    dom.window.close();
    server.stopImRealtime();
    await new Promise(resolve=>server.close(resolve));
    store.close();
  });

  // A controllable browser event source; real WebSocket delivery/decoding is
  // tested separately. All application API requests below use HTTP and SQLite.
  const sockets=[];
  class TestSocket extends EventTarget {
    constructor(url){super();this.url=url;sockets.push(this);}
    emit(value){this.dispatchEvent(new MessageEvent('message',{data:value}));}
    close(){this.dispatchEvent(new Event('close'));}
  }
  function substitute(name,value) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
    t.after(()=>original?Object.defineProperty(globalThis,name,original):delete globalThis[name]);
  }
  substitute('document',dom.window.document);
  substitute('localStorage',dom.window.localStorage);
  substitute('setInterval',()=>0);
  substitute('WebSocket',TestSocket);
  let microphoneAllowed=false, recordingSupported=true, stopFails=false;
  let tracksStopped=0;
  let recordedBytes=new Uint8Array([0x1a,0x45,0xdf,0xa3,0x00]);
  const mockStream={getTracks:()=>[{stop(){tracksStopped++;}}]};
  class TestRecorder extends EventTarget {
    static isTypeSupported(type){return recordingSupported&&type==='audio/webm';}
    constructor(stream,options){super();assert.equal(stream,mockStream);assert.equal(options.mimeType,'audio/webm');this.state='inactive';}
    start(){this.state='recording';}
    stop(){
      if(stopFails) throw new Error('Browser stopped responding to the recorder');
      this.state='inactive';
      const dataEvent=new Event('dataavailable');
      Object.defineProperty(dataEvent,'data',{value:new Blob([recordedBytes],{type:'audio/webm'})});
      this.dispatchEvent(dataEvent);
      this.dispatchEvent(new Event('stop'));
    }
  }
  substitute('navigator',{mediaDevices:{getUserMedia:async()=>{if(!microphoneAllowed)throw new Error('Microphone denied by fixture');return mockStream;}}});
  substitute('MediaRecorder',TestRecorder);
  let cookie, dropUploadReceipt=true, incompleteInviteReceipt=true;
  const inviteRequests=[];
  const uploads=[];
  let historyCalls=0, expireNextTextSend=false, expiredTextSends=0;
  substitute('fetch', async (path,options)=>{
    const headers={...options.headers,Origin:origin,...(cookie?{Cookie:cookie}:{})};
    if(path==='/api/humans'&&options.method==='POST') {
      inviteRequests.push(JSON.parse(options.body));
      if(incompleteInviteReceipt) {
        incompleteInviteReceipt=false;
        return Response.json({}, {status:201});
      }
    }
    if(path.startsWith('/api/rooms/general/messages?')) historyCalls++;
    const expired=expireNextTextSend&&options.method==='POST'&&path==='/api/rooms/general/messages';
    if(expired) {expireNextTextSend=false;delete headers.Cookie;}
    const response=await nativeFetch(origin+path,{...options,headers});
    if(expired) {assert.equal(response.status,401);expiredTextSends++;}
    const nextCookie=response.headers.get('set-cookie');
    if(nextCookie) cookie=nextCookie.split(';')[0];
    if(path.endsWith('/attachments')) {
      assert.equal(response.status,201);
      uploads.push(headers['X-AgentChat-Request-Id']);
      if(dropUploadReceipt) {
        dropUploadReceipt=false;
        await response.body.cancel();
        return new Response(JSON.stringify({error:'fixture reply lost'}),{status:503});
      }
    }
    return response;
  });

  const doc=dom.window.document;
  const text=()=>doc.body.textContent;
  const named=(selector,label)=>[...doc.querySelectorAll(selector)].find(node=>node.textContent.trim()===label);
  async function waitFor(predicate,label) {
    const end=Date.now()+3000;
    do {
      const value=predicate();
      if(value) return value;
      await delay(10);
    } while(Date.now()<end);
    assert.fail('DOM condition not reached: '+label);
  }
  async function click(label){(await waitFor(()=>named('button',label),label)).click();}
  function event(node,name){node.dispatchEvent(new dom.window.Event(name,{bubbles:true,cancelable:true}));}
  await import('../frontend/public/app.mjs');
  const login=await waitFor(()=>doc.querySelector('#login-token'),'login');
  login.value=ownerToken;
  event(login.form,'submit');
  await waitFor(()=>named('h1','General'),'general room');
  await waitFor(()=>historyCalls>0,'initial history');
  const initialSocket=sockets[0];
  assert.equal(String(initialSocket.url),'ws://'+new URL(origin).host+'/ws');
  const beforeOpen=historyCalls;
  initialSocket.dispatchEvent(new Event('open'));
  await waitFor(()=>historyCalls>beforeOpen,'resync on open');
  const afterOpen=historyCalls;
  initialSocket.emit('unrecognized frame');
  initialSocket.emit(JSON.stringify({type:'room.changed',roomId:'different'}));
  assert.equal(historyCalls,afterOpen);
  initialSocket.emit(JSON.stringify({type:'room.changed',roomId:'general'}));
  await waitFor(()=>historyCalls>afterOpen,'resync on matching invalidation');
  initialSocket.close();
  const replacement=await waitFor(()=>sockets[1],'socket replaced after closure');
  replacement.dispatchEvent(new Event('open'));

  await click('设置');
  await click('添加真人成员');
  const name=[...doc.querySelectorAll('label')].find(label=>label.textContent==='真人显示名称').querySelector('input');
  event(name.form,'submit');
  await waitFor(()=>text().includes('请输入 1 至 80 个字符的显示名称'),'empty invitation denied');
  assert.deepEqual(inviteRequests,[],'empty name must not contact the server');
  name.value='Bob';
  event(name.form,'submit');
  await waitFor(()=>text().includes('未确认成员密钥'),'incomplete invitation response');
  assert.equal(doc.querySelector('[data-testid=human-invitation]'),null);
  assert.equal(name.value,'Bob');
  assert.deepEqual(inviteRequests,[{name:'Bob'}],'no automatic retry on an incomplete response');
  event(name.form,'submit');
  event(name.form,'submit');
  await waitFor(()=>doc.querySelector('[data-testid=human-invitation]'),'invitation shown');
  assert.deepEqual(inviteRequests,[{name:'Bob'},{name:'Bob'}],'repeat submit must not create another account');
  await click('隐藏成员密钥');
  assert.equal(doc.querySelector('[data-testid=human-invitation]'),null);
  await click('群聊');
  const picker=await waitFor(()=>doc.querySelector('[aria-label="发送文件"]'),'media picker');
  Object.defineProperty(picker,'files',{configurable:true,value:[new File(['local test bytes'],'proof.txt',{type:'text/plain'})]});
  event(picker,'change');
  await waitFor(()=>text().includes('未确认附件发送'),'lost receipt indicated');
  Object.defineProperty(picker,'files',{value:[new File(['independent bytes'],'other.txt',{type:'text/plain'})]});
  event(picker,'change');
  const other=await waitFor(()=>named('a','下载 other.txt'),'second upload shown');
  assert.ok(text().includes('未确认附件发送'));
  await click('重试附件');
  await waitFor(()=>uploads.length===3&&!text().includes('正在发送：proof.txt'),'retry confirmed');
  const link=await waitFor(()=>named('a','下载 proof.txt'),'persisted upload');
  assert.equal(uploads.length,3);
  assert.equal(uploads[0],uploads[2]);
  assert.notEqual(uploads[0],uploads[1]);
  assert.equal(objects.size,2);
  assert.equal([...doc.querySelectorAll('[download]')].length,2);
  assert.equal(await (await nativeFetch(link.href,{headers:{Cookie:cookie}})).text(),'local test bytes');
  link.closest('[data-message]').querySelector('[data-retract]').click();
  await waitFor(()=>!named('a','下载 proof.txt'),'first file retracted');
  assert.equal(await (await nativeFetch(other.href,{headers:{Cookie:cookie}})).text(),'independent bytes');
  named('a','下载 other.txt').closest('[data-message]').querySelector('[data-retract]').click();
  await waitFor(()=>!named('a','下载 other.txt'),'second file retracted');
  assert.equal(doc.querySelector('[download]'),null);
  assert.equal(objects.size,0);
  assert.deepEqual(invalidations,['general','general','general','general','general']);
  await click('录制语音');
  await waitFor(()=>text().includes('无法录音，请检查浏览器麦克风权限。'),'microphone permission feedback');
  recordingSupported=false;
  await click('录制语音');
  await waitFor(()=>text().includes('此浏览器或连接不支持语音录制。'),'unsupported browser feedback');
  recordingSupported=true;
  microphoneAllowed=true;
  stopFails=true;
  await click('录制语音');
  await waitFor(()=>text().includes('正在录音'),'recording before stop failure');
  const uploadsBeforeVoice=uploads.length;
  await click('停止并发送语音');
  await waitFor(()=>text().includes('录音未完成。'),'stop failure feedback');
  assert.equal(tracksStopped,1);
  assert.equal(uploads.length,uploadsBeforeVoice);
  stopFails=false;
  await click('录制语音');
  await waitFor(()=>text().includes('正在录音'),'recording indicator');
  await click('停止并发送语音');
  const audio=await waitFor(()=>doc.querySelector('audio[aria-label="语音消息"]'),'voice message player');
  assert.equal(tracksStopped,2);
  assert.deepEqual(new Uint8Array(await (await nativeFetch(audio.src,{headers:{Cookie:cookie}})).arrayBuffer()),recordedBytes);
  recordedBytes=new Uint8Array();
  await click('录制语音');
  await waitFor(()=>named('button','停止并发送语音'),'empty recording started');
  await click('停止并发送语音');
  await waitFor(()=>text().includes('录音太短，请重试。'),'empty recording feedback');
  assert.equal(tracksStopped,3);
  assert.equal(objects.size,1);
  expireNextTextSend=true;
  const composer=doc.querySelector('textarea[aria-label="消息正文"]');
  composer.value='普通会话过期测试';
  event(composer.form,'submit');
  await waitFor(()=>expiredTextSends===1,'expired send rejected by server');
  const loginAfterExpiry=await waitFor(()=>doc.querySelector('#login-token'),'expired text send returns to login');
  assert.ok(text().includes('登录已失效，请重新登录。'));
  assert.equal(expiredTextSends,1);
  loginAfterExpiry.value=ownerToken;
  event(loginAfterExpiry.form,'submit');
  await waitFor(()=>named('h1','General'),'general after renewed login');
  assert.equal(doc.querySelector('textarea[aria-label="消息正文"]').value,'');
  await click('设置');
  await click('退出登录');
  await waitFor(()=>doc.querySelector('#login-token'),'logout returns to login');
});
