import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderDecisionCard} from '../frontend/public/decision-card-view.mjs';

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
