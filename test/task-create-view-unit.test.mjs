import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderTaskCreate} from '../frontend/public/task-create-view.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const task={id:'t-1',title:'任务',description:'',assigneeId:null,roomId:'general',status:'open',version:1,createdAt:'2026-12-01T00:00:00Z'};
function fixture(options={}){
  const {window}=new JSDOM('<main></main>');
  const {document}=window;
  const el=(tag,attrs={},...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(typeof value==='function'&&key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children);
    return node;
  };
  const created=[];
  const view=renderTaskCreate({
    el,field:(label,node)=>el('label',{},label,node),notice:role=>el('p',{role}),
    rooms:[{id:'general',name:'群聊'}],preferredRoom:'general',
    session:{user:{id:'owner',name:'负责人',kind:'human'},agents:[
      {id:'on',name:'在线 Agent',enabled:true},{id:'off',name:'停用 Agent',enabled:false},
    ]},active:()=>true,onCreated:task=>created.push(task),send:async()=>({task}),...options,
  });
  if(view) document.querySelector('main').append(view);
  const send=()=>view.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
  const title=view?.querySelector('input'), goal=view?.querySelector('textarea');
  return {view,created,send,title,goal};
}

test('only a human with rooms gets a task form; disabled agents are not offered',()=>{
  for(const options of [{rooms:[]},{session:{user:{kind:'agent'}}}]) assert.equal(fixture(options).view,null);
  const f=fixture();
  assert.deepEqual([...f.view.querySelectorAll('select:nth-of-type(1)')].map(x=>x.value),['general','']);
  assert.deepEqual([...f.view.querySelectorAll('option')].map(x=>x.value),['general','','owner','on']);
});

test('task creation submits once, appends a confirmed receipt and preserves a newer draft',async()=>{
  const result=Promise.withResolvers(), sends=[];
  const f=fixture({send:payload=>{sends.push(payload);return result.promise;}});
  f.title.value=' 任务 ';f.goal.value=' 原目标 ';f.send();f.send();
  f.title.value='下一份';f.goal.value='下一个目标';
  const confirmed={...task,description:'原目标'};
  result.resolve({task:confirmed});await tick();
  assert.deepEqual(sends,[{title:'任务',description:'原目标',roomId:'general'}]);
  assert.deepEqual(f.created,[confirmed]);
  assert.equal(f.title.value,'下一份');
  assert.equal(f.goal.value,'下一个目标');
});

test('task validation errors preserve input and retry, and a confirmed unchanged form resets',async()=>{
  let calls=0;
  const f=fixture({send:async payload=>{if(++calls===1)throw Error('群聊暂不可用');return {task:{...task,description:payload.description}};}});
  f.title.value='任务';f.goal.value='目标';f.send();await tick();
  assert.match(f.view.querySelector('[role=alert]').textContent,/群聊暂不可用/);
  assert.equal(f.title.value,'任务');
  f.send();await tick();
  assert.equal(f.title.value,'');
  assert.equal(f.goal.value,'');
  assert.equal(f.view.querySelector('[role=alert]').textContent,'');
  assert.deepEqual(f.created,[{...task,description:'目标'}]);
});

test('unconfirmed success leaves the draft and a retired form ignores a late receipt',async()=>{
  let active=true,calls=0;
  const pending=Promise.withResolvers();
  const f=fixture({active:()=>active,send:async()=>{
    if(++calls===1) return {task:{...task,roomId:'different'}};
    return pending.promise;
  }});
  f.title.value='任务';f.send();await tick();
  assert.match(f.view.querySelector('[role=alert]').textContent,/任务回执未确认/);
  assert.equal(f.title.value,'任务');
  f.send();active=false;pending.resolve({task});await tick();
  assert.deepEqual(f.created,[]);
  assert.equal(f.title.value,'任务');
});

test('a whitespace-only task title is explained before sending',async()=>{
  let sends=0;
  const f=fixture({send:async()=>{sends++;return {task};}});
  f.title.value='   ';f.goal.value='保留目标';f.send();await tick();
  assert.equal(sends,0);
  assert.equal(f.goal.value,'保留目标');
  assert.equal(f.view.querySelector('[role=alert]').textContent,'请输入任务标题。');
});

test('a create receipt must match the submitted goal and assignee',async()=>{
  let calls=0;
  const f=fixture({send:async payload=>{
    calls++;
    return {task:{...task,description:calls===1?'其他目标':payload.description,
      assigneeId:calls===2?'owner':payload.assigneeId}};
  }});
  f.title.value='任务';f.goal.value='原目标';
  f.view.querySelectorAll('select')[1].value='on';
  f.send();await tick();
  assert.equal(f.created.length,0);
  f.send();await tick();
  assert.equal(f.created.length,0);
  assert.equal(f.goal.value,'原目标');
  assert.match(f.view.querySelector('[role=alert]').textContent,/任务回执未确认/);
  f.send();await tick();
  assert.equal(f.created.length,1);
  assert.equal(f.created[0].assigneeId,'on');
});
