import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderTaskArtifacts} from '../frontend/public/task-artifact-view.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const artifact={id:'file 1',name:'说明.md',bytes:3};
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
  const view=renderTaskArtifacts(options.task??{id:'test task',assigneeId:'agent-1',status:'open'},{
    el,button:(label,handler)=>el('button',{type:'button',onclick:handler},label),
    field:(label,input)=>el('label',{},label,input),notice:role=>el('div',{role}),
    listRows:(items,render,empty)=>items.length?el('div',{},...items.map(render)):el('p',{},empty),
    api:async()=>({artifacts:[artifact]}),post:async()=>{},requestId:()=> 'request-test',live:()=>true,
    me:{id:'human-1',kind:'human'},...options,
  });
  document.querySelector('main').append(view);
  const open=()=>new Promise(resolve=>{view.addEventListener('toggle',resolve,{once:true});view.open=true;});
  const retry=()=>view.querySelector('button[type=button]');
  const name=view.querySelector('input');
  const body=view.querySelector('textarea');
  const submit=()=>view.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
  return {view,document,open,retry,name,body,submit};
}

test('task artifacts load on expansion and retain encoded downloadable paths',async()=>{
  const reads=[];
  const f=fixture({api:async path=>{reads.push(path);return {artifacts:[artifact]};}});
  assert.deepEqual(reads,[]);
  await f.open();await tick();
  assert.deepEqual(reads,['/api/tasks/test%20task/artifacts']);
  const link=f.view.querySelector('a');
  assert.equal(link.getAttribute('href'),'/api/tasks/test%20task/artifacts/file%201');
  assert.equal(link.hasAttribute('download'),true);
  assert.equal(link.textContent,'说明.md');
});

test('initial failure retries once and returns focus to summary for an empty list',async()=>{
  let reads=0;
  const recovery=Promise.withResolvers();
  const f=fixture({api:async()=>{if(++reads===1) throw Error('暂时不可用');return recovery.promise;}});
  await f.open();await tick();
  assert.match(f.view.textContent,/暂时不可用/);
  const retry=f.retry();
  retry.focus();retry.click();retry.click();
  assert.equal(reads,2);
  assert.equal(retry.getAttribute('aria-disabled'),'true');
  recovery.resolve({artifacts:[]});await tick();
  assert.equal(retry.parentElement.hidden,true);
  assert.equal(f.document.activeElement,f.view.querySelector('summary'));
  assert.match(f.view.textContent,/暂无产物/);
});

test('confirmed artifact write preserves a newer draft and a failed refresh retains older links',async()=>{
  let reads=0;
  const receipt=Promise.withResolvers(), writes=[];
  const f=fixture({
    api:async()=>{if(++reads===2) throw Error('列表暂不可读');return {artifacts:[artifact]};},
    post:(path,payload)=>{writes.push([path,payload]);return receipt.promise;},
  });
  await f.open();await tick();
  f.name.value=' first.txt ';f.body.value='第一份';f.submit();f.submit();
  f.body.value='第二份草稿';receipt.resolve();await tick();
  assert.deepEqual(writes,[['/api/tasks/test%20task/artifacts',{
    name:'first.txt',kind:'text',text:'第一份',clientRequestId:'request-test',
  }]]);
  assert.equal(f.body.value,'第二份草稿');
  assert.equal(f.view.querySelector('a').textContent,'说明.md');
  assert.match(f.view.textContent,/产物列表未刷新：列表暂不可读/);
  assert.equal(f.view.querySelector('[role=status]').textContent,'产物已提交。');
});

test('write failures retain the draft and reuse the id only for the same submission',async()=>{
  const ids=[];
  let count=0;
  const f=fixture({requestId:()=>String(++count),post:async(_path,payload)=>{
    ids.push(payload.clientRequestId);
    if(ids.length<3) throw Error('暂未写入');
  }});
  await f.open();await tick();
  f.name.value='review.txt';f.body.value='正文';
  f.submit();await tick();
  assert.match(f.view.textContent,/暂未写入/);
  assert.equal(f.body.value,'正文');
  f.submit();await tick();
  f.body.value='另一份';f.submit();await tick();
  assert.deepEqual(ids,['1','1','2']);
  assert.equal(f.body.value,'');
});

test('retired artifact panel discards a late read and agent forms follow existing task assignment',async()=>{
  let live=true;
  const pending=Promise.withResolvers();
  const f=fixture({live:()=>live,api:()=>pending.promise,me:{id:'agent-1',kind:'agent'}});
  assert.ok(f.view.querySelector('form'));
  await f.open();live=false;
  pending.resolve({artifacts:[artifact]});await tick();
  assert.equal(f.view.querySelector('a'),null);
  for(const options of [
    {me:{id:'agent-2',kind:'agent'}},
    {me:{id:'agent-1',kind:'agent'},task:{id:'a',assigneeId:'agent-1',status:'accepted'}},
  ]) assert.equal(fixture(options).view.querySelector('form'),null);
});
