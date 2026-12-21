import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderTaskStatus,createTaskList} from '../frontend/public/task-status-view.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const task={id:'task-1',status:'open',version:1};
function fixture(options={}){
  const {window}=new JSDOM('<main></main>');
  const {document}=window;
  const el=(tag,attrs={},...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  const view=renderTaskStatus(options.task??task,{
    el,notice:role=>el('p',{role}),button:(label,action,attrs)=>{
      const node=el('button',attrs,label);node.addEventListener('click',action);return node;
    },allowChanges:true,active:()=>true,update:async()=>({task}),...options,
  });
  document.querySelector('main').append(view.badge,view.actions,view.feedback);
  return {...view,labels:()=>[...view.actions.children].map(node=>node.textContent)};
}

test('task status only applies a matching newer receipt and next action uses its version',async()=>{
  const calls=[], receipt=Promise.withResolvers();
  const f=fixture({update:async(id,data)=>{
    calls.push([id,data]);return calls.length===1?receipt.promise:{task:{...task,status:data.status,version:3}};
  }});
  assert.deepEqual(f.labels(),['标记处理中','标记受阻','取消任务']);
  f.actions.firstChild.click();f.actions.lastChild.click();
  assert.equal(calls.length,1);
  receipt.resolve({task:{...task,status:'in_progress',version:2}});await tick();
  assert.equal(f.labels()[0],'请求验收');
  f.actions.firstChild.click();await tick();
  assert.equal(f.labels()[0],'验收通过');
  assert.equal(f.badge.getAttribute('aria-live'),'polite');
  assert.deepEqual(calls,[['task-1',{status:'in_progress',expectedVersion:1}],['task-1',{status:'review_requested',expectedVersion:2}]]);
});

test('stale or unconfirmed task status locks actions until a fresh snapshot is loaded',async()=>{
  for(const [update, message] of [
    [async()=>{throw Object.assign(Error('conflict'),{status:409});},/请刷新任务后重试/],
    [async()=>({task:{...task,status:'in_progress',id:'wrong',version:2}}),/状态回执未确认/],
  ]){
    let calls=0;
    const f=fixture({update:async()=>{calls++;return update();}});
    const badge=f.badge.textContent;
    const first=f.actions.firstChild;
    first.click();await tick();
    assert.match(f.feedback.textContent,message);
    assert.equal(f.badge.textContent,badge);
    assert.ok([...f.actions.children].every(button=>button.disabled));
    first.dispatchEvent(new first.ownerDocument.defaultView.Event('click'));
    assert.equal(calls,1);
    const refreshed=fixture({task:{...task,status:'blocked',version:2}});
    assert.equal(refreshed.actions.firstChild.disabled,false);
  }
});

test('readers and unsupported snapshots cannot transition; retired view discards its receipt',async()=>{
  for(const options of [
    {allowChanges:false},{task:{...task,status:'accepted'}},{task:{...task,version:0}},
  ]) assert.deepEqual(fixture(options).labels(),[]);
  let active=true;const receipt=Promise.withResolvers();
  const f=fixture({active:()=>active,update:()=>receipt.promise});
  f.actions.firstChild.click();active=false;
  receipt.resolve({task:{...task,status:'in_progress',version:2}});await tick();
  assert.equal(f.labels()[0],'标记处理中');
});

test('task list replaces its empty state only once and preserves existing rows on prepend',()=>{
  const {window:{document}}=new JSDOM('<main></main>');
  const host=document.querySelector('main');
  const el=(tag,attrs={},...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  let active=true;
  const first={id:'a',title:'第一个任务'},second={id:'b',title:'后续任务',dependencyIds:['a','missing']};
  const initial=[];
  const list=createTaskList(initial,{el,active:()=>active,render:(task,dependencies)=>
    el('div',{},task.title,...dependencies)});
  host.append(list.node);
  assert.equal(host.textContent,'暂无任务。');
  assert.equal(list.prepend(first),true);
  assert.equal(list.prepend(first),false);
  const original=host.querySelector('li');
  assert.equal(list.prepend(second),true);
  assert.equal(host.querySelectorAll('li').length,2);
  assert.equal(host.querySelector('li').textContent,'后续任务第一个任务missing');
  assert.equal(host.querySelector('li:last-child'),original);
  active=false;
  assert.equal(list.prepend({id:'c',title:'迟到的回执'}),false);
  assert.equal(host.querySelectorAll('li').length,2);
  assert.deepEqual(initial,[]);
});
