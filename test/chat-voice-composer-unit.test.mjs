import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as chat from '../frontend/public/chat-model.mjs';

function fixture({supported=true,denied=false,late=false}={}){
  const control={disabled:false,textContent:'录制语音'},status={textContent:''};
  const timers=new Set(), uploads=[];
  let active=true, ended=0, acquired=0, cancel, permission, rec;
  const stream={getTracks:()=>[{stop(){ended++;}}]};
  class Recorder extends EventTarget {
    state='inactive';
    start(){this.state='recording';}
    chunk(data){this.dispatchEvent(Object.assign(new Event('dataavailable'),{data}));}
    stop(){this.state='inactive';this.dispatchEvent(new Event('stop'));}
  }
  const toggle=chat.createVoiceComposerToggle({
    status,current:()=>active,supported:()=>supported,
    acquire:()=>{acquired++;if(denied) throw new Error('Permission denied');
      return late?new Promise(resolve=>{permission=()=>resolve(stream);}):Promise.resolve(stream);},
    createRecorder:()=>{rec=new Recorder();return rec;},
    schedule:()=>{const key={};timers.add(key);return key;},
    cancelTimer:key=>timers.delete(key),
    setCancel:next=>{cancel=next;},
    toVoice:chunks=>new File(chunks,'语音消息.webm',{type:'audio/webm'}),
    send:(file,kind)=>uploads.push({file,kind}),
  });
  return {run:()=>toggle({currentTarget:control}), control,status,uploads,timers,
    get rec(){return rec;},get ended(){return ended;},get acquired(){return acquired;},
    leave(){active=false;cancel?.();},grant(){permission();}};
}

test('unsupported and denied microphones show different recovery messages',async()=>{
  const unsupported=fixture({supported:false});
  await unsupported.run();
  assert.equal(unsupported.acquired,0);
  assert.match(unsupported.status.textContent,/不支持语音录制/);
  const denied=fixture({denied:true});
  await denied.run();
  assert.equal(denied.control.disabled,false);
  assert.match(denied.status.textContent,/麦克风权限/);
  assert.deepEqual(denied.uploads,[]);
});

test('stopping a recording submits one nonempty audio file and releases capture',async()=>{
  const f=fixture();
  await f.run();
  assert.equal(f.control.textContent,'停止并发送语音');
  assert.equal(f.status.textContent,'正在录音');
  f.rec.chunk(new Blob(['sample']));
  await f.run();
  assert.equal(f.ended,1);
  assert.equal(f.timers.size,0);
  assert.deepEqual(f.uploads.map(({file,kind})=>[file.name,file.type,file.size,kind]),
    [['语音消息.webm','audio/webm',6,'voice']]);
  assert.equal(f.control.textContent,'录制语音');
  assert.equal(f.control.disabled,false);
});

test('an empty or failed recording is not uploaded',async()=>{
  const empty=fixture();
  await empty.run();
  await empty.run();
  assert.match(empty.status.textContent,/录音太短/);
  assert.deepEqual(empty.uploads,[]);
  const failed=fixture();
  await failed.run();
  failed.rec.dispatchEvent(new Event('error'));
  assert.equal(failed.status.textContent,'录音未完成。');
  assert.equal(failed.ended,1);
  assert.deepEqual(failed.uploads,[]);
});

test('leaving the room cancels capture and a late permission grant never uploads',async()=>{
  const started=fixture();
  await started.run();
  started.rec.chunk(new Blob(['discard']));
  started.leave();
  assert.equal(started.ended,1);
  assert.deepEqual(started.uploads,[]);
  const late=fixture({late:true});
  const pending=late.run();
  late.leave();
  late.grant();
  await pending;
  assert.equal(late.ended,1);
  assert.equal(late.rec,undefined);
  assert.deepEqual(late.uploads,[]);
});

test('browser voice adapter declines unavailable capture before asking permission',async()=>{
  let requested=0;
  const status={textContent:''}, control={disabled:false,textContent:'录制语音'};
  const navigator={mediaDevices:{getUserMedia(){requested++;}}};
  for(const browser of [{navigator,File}, {navigator,File,MediaRecorder:class {}},
    {navigator,MediaRecorder:class {static isTypeSupported(){return true;}}},
    {navigator,File,MediaRecorder:class {static isTypeSupported(){return false;}}}]){
    const toggle=chat.createBrowserVoiceComposerToggle({browser,status,current:()=>true});
    await toggle({currentTarget:control});
    assert.match(status.textContent,/不支持语音录制/);
    assert.equal(control.disabled,false);
  }
  assert.equal(requested,0);
});

test('browser voice adapter requests audio only and supplies a playable WebM file',async()=>{
  const sent=[],requests=[];
  const status={textContent:''},control={disabled:false};
  const mediaDevices={getUserMedia(options){
    assert.equal(this,mediaDevices);
    requests.push(options);
    return Promise.resolve({getTracks:()=>[]});
  }};
  class Recorder extends EventTarget {
    static isTypeSupported(type){return type==='audio/webm';}
    state='inactive';
    constructor(stream,options){super();assert.equal(options.mimeType,'audio/webm');}
    start(){this.state='recording';}
    stop(){
      this.state='inactive';
      this.dispatchEvent(Object.assign(new Event('dataavailable'),{data:new Blob(['voice'])}));
      this.dispatchEvent(new Event('stop'));
    }
  }
  const toggle=chat.createBrowserVoiceComposerToggle({
    browser:{navigator:{mediaDevices},MediaRecorder:Recorder,File,setTimeout,clearTimeout},
    status,current:()=>true,setCancel(){},send:(file,kind)=>sent.push([file.type,file.size,kind]),
  });
  await toggle({currentTarget:control});
  await toggle({currentTarget:control});
  assert.deepEqual(requests,[{audio:true}]);
  assert.deepEqual(sent,[['audio/webm',5,'voice']]);
});
