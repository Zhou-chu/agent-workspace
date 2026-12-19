import assert from 'node:assert/strict';
import {test} from 'node:test';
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
