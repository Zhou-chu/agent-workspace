import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import * as model from '../frontend/public/chat-model.mjs';

function fixture(send=async()=>{}){
  let active=true;
  const submit={disabled:false},input={value:'Hello'},draft={body:'old draft'},info={dataset:{},textContent:''};
  const logins=[];
  const handler=model.createTextComposerSubmit({
    submit,input,draft,info,isActive:()=>active,send,login:text=>logins.push(text),
  });
  return {submit,input,draft,info,logins,leave:()=>{active=false;},run:()=>handler({preventDefault(){}})};
}

test('blank drafts show a prompt without starting a request',async()=>{
  const f=fixture(()=>assert.fail('blank draft sent'));
  f.input.value='  ';
  await f.run();
  assert.equal(f.info.textContent,'请输入消息');
  assert.equal(f.draft.body,'  ');
  assert.equal(f.submit.disabled,false);
});

test('an outstanding submit is not duplicated and a departed composer does not send',async()=>{
  let finish,calls=0;
  const f=fixture(()=>{calls++;return new Promise(resolve=>{finish=resolve;});});
  const pending=f.run();
  assert.equal(f.submit.disabled,true);
  assert.equal(f.draft.body,'Hello');
  f.input.value='Next draft';
  await f.run();
  assert.equal(f.draft.body,'Hello');
  finish();
  await pending;
  assert.equal(f.submit.disabled,false);
  f.leave();
  await f.run();
  assert.equal(calls,1);
});

test('failed receipt preserves the draft and leaves retry enabled',async()=>{
  const f=fixture(async()=>{throw new Error('Connection lost');});
  await f.run();
  assert.equal(f.info.dataset.error,'post');
  assert.match(f.info.textContent,/未确认发送：Connection lost.*不会重复创建消息/);
  assert.equal(f.draft.body,'Hello');
  assert.equal(f.input.value,'Hello');
  assert.equal(f.submit.disabled,false);
});

test('expired session asks for login only while the originating composer is active',async()=>{
  const expired=Object.assign(new Error('Expired'),{status:401});
  const f=fixture(async()=>{throw expired;});
  await f.run();
  assert.deepEqual(f.logins,['登录已失效，请重新登录。']);
  assert.equal(f.info.textContent,'');
  let rejectSend;
  const stale=fixture(()=>new Promise((_resolve,reject)=>{rejectSend=reject;}));
  const pending=stale.run();
  stale.leave();
  rejectSend(expired);
  await pending;
  assert.deepEqual(stale.logins,[]);
  assert.equal(stale.info.textContent,'');
});

test('text controls preserve typed input and do not send during IME composition',async()=>{
  const {window}=new JSDOM(),{document}=window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children);
    return node;
  };
  const draft={body:'存下的草稿'},info=el('div',{}),sent=[];
  const {input,submit,onSubmit}=model.createChatTextControls({
    el,icon:()=>el('span',{}),draft,info,isActive:()=>true,login:()=>assert.fail(),
    send:()=>sent.push(draft.body),
  });
  document.body.append(el('form',{onsubmit:onSubmit},input,submit));
  assert.equal(input.value,'存下的草稿');
  input.value='新的草稿';
  input.dispatchEvent(new window.Event('input'));
  assert.equal(draft.body,'新的草稿');
  const key=(overrides={})=>new window.KeyboardEvent('keydown',{
    key:'Enter',ctrlKey:true,cancelable:true,...overrides,
  });
  input.dispatchEvent(key({isComposing:true}));
  assert.deepEqual(sent,[]);
  submit.disabled=true;
  input.dispatchEvent(key());
  assert.deepEqual(sent,[]);
  submit.disabled=false;
  const event=key();
  input.dispatchEvent(event);
  assert.equal(event.defaultPrevented,true);
  assert.deepEqual(sent,['新的草稿']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(submit.disabled,false);
});
