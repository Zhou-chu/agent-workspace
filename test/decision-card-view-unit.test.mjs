import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderDecisionCard,renderDecisionCreate} from '../frontend/public/decision-card-view.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const record={id:'decision-1',question:'选择方案',status:'pending',options:['甲','乙'],taskRef:'task-1'};
function fixture(options={}){
  const {window}=new JSDOM('<main></main>');
  const {document}=window;
  const el=(tag,attrs={},...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children.filter(child=>child!=null));
    return node;
  };
  const card=renderDecisionCard(options.decision??record,{
    el,notice:role=>el('p',{role}),button:(label,action)=>{
      const node=el('button',{},label);
      node.addEventListener('click',action);return node;
    },roomName:'项目群',active:()=>true,submit:async()=>({decision:{...record,status:'resolved',response:'甲'}}),...options,
  });
  document.querySelector('main').append(card);
  return {card,buttons:()=>[...card.querySelectorAll('button')],alert:()=>card.querySelector('[role=alert]').textContent};
}
test('a decision stays interactive until an exact receipt confirms the selected option',async()=>{
  const pending=Promise.withResolvers(),calls=[];
  const f=fixture({submit:(id,response)=>{calls.push([id,response]);return pending.promise;}});
  const [first,second]=f.buttons();
  first.click();second.click();
  assert.deepEqual(calls,[['decision-1','甲']]);
  assert.equal(second.disabled,true);
  pending.resolve({decision:{...record,status:'resolved',response:'甲'}});await tick();
  assert.match(f.card.textContent,/已选：甲/);
  assert.match(f.card.textContent,/项目群 · 关联任务 task-1/);
  assert.equal(f.buttons().length,0);
});
test('failed and mismatched receipts keep the options and allow recovery',async()=>{
  let calls=0;
  const f=fixture({submit:async()=>{
    if(++calls===1)throw Error('暂时无法保存');
    return {decision:{...record,status:'resolved',response:calls===2?'乙':'甲'}};
  }});
  f.buttons()[0].click();await tick();
  assert.equal(f.alert(),'暂时无法保存');
  f.buttons()[0].click();await tick();
  assert.match(f.alert(),/决定回执未确认/);
  assert.equal(f.buttons()[0].disabled,false);
  f.buttons()[0].click();await tick();
  assert.equal(f.alert(),'');
  assert.match(f.card.textContent,/已选：甲/);
});
test('already resolved decisions and retired cards do not expose a new resolution',async()=>{
  const done=fixture({decision:{...record,status:'resolved',response:'乙'}});
  assert.match(done.card.textContent,/已选：乙/);
  assert.equal(done.buttons().length,0);
  const pending=Promise.withResolvers();
  let active=true;
  const f=fixture({active:()=>active,submit:()=>pending.promise});
  f.buttons()[0].click();active=false;
  pending.resolve({decision:{...record,status:'resolved',response:'甲'}});await tick();
  assert.doesNotMatch(f.card.textContent,/已选/);
});

function creationFixture(overrides={}) {
  const {window}=new JSDOM('<main></main>'),{document}=window;
  const el=(tag,attrs={},...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) {
      if(key==='onsubmit') node.addEventListener('submit',value);
      else node.setAttribute(key,value);
    }
    node.append(...children);
    return node;
  };
  const form=renderDecisionCreate({
    el,field:(label,input)=>el('label',{},label,input),notice:role=>el('p',{role}),
    rooms:[{id:'r1',name:'项目群'}],preferredRoom:'removed-room',active:()=>true,
    requestId:()=> 'request-1',submit:async()=>{},onCreated:()=>{},...overrides,
  });
  document.querySelector('main').append(form);
  form.querySelector('input').value='  选择方案  ';
  form.querySelector('textarea').value='甲\n乙\n甲';
  return {form,send:()=>form.dispatchEvent(new window.Event('submit',{cancelable:true})),
    alert:()=>form.querySelector('[role=alert]').textContent};
}
test('decision creation keeps the exact retry identity after a lost acknowledgement',async()=>{
  const calls=[],created=[],pending=Promise.withResolvers();
  const f=creationFixture({submit:data=>{
    calls.push(data);
    return calls.length===1?pending.promise:{decision:{...record,...data}};
  },onCreated:decision=>created.push(decision.id)});
  f.send();f.send();
  assert.equal(calls.length,1);
  pending.reject(Error('暂时无法确认'));await tick();
  assert.equal(f.alert(),'暂时无法确认');
  f.send();await tick();
  assert.deepEqual(calls,[{roomId:'r1',question:'选择方案',options:['甲','乙'],clientRequestId:'request-1'},
    {roomId:'r1',question:'选择方案',options:['甲','乙'],clientRequestId:'request-1'}]);
  assert.deepEqual(created,['decision-1']);
});
test('a mismatched create receipt cannot refresh a decision list and edited input gets its own identity',async()=>{
  let next=0;
  const calls=[],created=[];
  const f=creationFixture({requestId:()=> 'key-'+ ++next,submit:async data=>{
    calls.push(data);
    return {decision:{...record,...data,question:calls.length===1?'无关回执':data.question}};
  },onCreated:x=>created.push(x.question)});
  f.send();await tick();
  assert.match(f.alert(),/回执未确认/);
  f.form.querySelector('input').value='第二个决定';
  f.send();await tick();
  assert.deepEqual(calls.map(x=>x.clientRequestId),['key-1','key-2']);
  assert.deepEqual(created,['第二个决定']);
});

test('invalid option limits are explained before the frontend sends any request',()=>{
  let attempts=0;
  const f=creationFixture({submit:async()=>{attempts++;}});
  const options=f.form.querySelector('textarea');
  options.value=Array.from({length:13},(_,i)=>'选项 '+i).join('\n');
  f.send();
  assert.equal(f.alert(),'最多可填写 12 个不同选项。');
  options.value='甲'.repeat(121)+'\n乙';
  f.send();
  assert.equal(f.alert(),'每个选项最多 120 个字符。');
  assert.equal(attempts,0);
  assert.equal(options.value,'甲'.repeat(121)+'\n乙');
});

test('a retired decision form ignores a confirmed receipt without changing the draft or navigating',async()=>{
  let active=true, refreshes=0;
  const deferred=Promise.withResolvers();
  const f=creationFixture({
    rooms:[{id:'r1',name:'普通群'},{id:'r2',name:'项目群'}],preferredRoom:'r2',
    active:()=>active,submit:()=>deferred.promise,onCreated:()=>{refreshes++;},
  });
  assert.equal(f.form.querySelector('select').value,'r2');
  f.send();active=false;
  deferred.resolve({decision:{...record,roomId:'r2',question:'选择方案',options:['甲','乙']}});
  await tick();
  assert.equal(refreshes,0);
  assert.equal(f.form.querySelector('input').value,'  选择方案  ');
});

test('a decision resolved by another participant cannot be submitted from its stale card',async()=>{
  let calls=0;
  const f=fixture({submit:async()=>{
    calls++;
    throw Object.assign(Error('Decision is already resolved'),{status:409});
  }});
  const [first,second]=f.buttons();
  first.click();await tick();
  assert.match(f.alert(),/其他人已处理此事项，请刷新查看结果/);
  assert.ok(first.disabled&&second.disabled);
  second.dispatchEvent(new second.ownerDocument.defaultView.Event('click'));
  assert.equal(calls,1);
  assert.doesNotMatch(f.card.textContent,/已选/);
});
