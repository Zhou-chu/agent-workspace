import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {createLoginView,createWorkspaceShell} from '../frontend/public/workspace-shell.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const {window}=new JSDOM('<main></main>');
  const {document}=window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(typeof value==='function'&&key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children);
    return node;
  };
  const root=document.querySelector('main');
  return {root,document,el,brandMark:()=>el('span',{},'AgentChat'),
    iconButton:(label,_icon,action,attrs)=>el('button',{...attrs,onclick:action},label),
    notice:role=>el('p',{role}),field:(label,input)=>el('label',{},label,input),
    submit:()=>root.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}))};
}

test('login keeps only one submission in flight and clears the credential before bootstrapping',async()=>{
  const f=fixture(),pending=Promise.withResolvers(),tokens=[];
  let bootstraps=0;
  createLoginView({...f,readEpoch:()=>1,
    authenticate:token=>{tokens.push(token);return pending.promise;},
    bootstrap:()=>{assert.equal(f.root.querySelector('input').value,'');bootstraps++;},
  });
  const input=f.root.querySelector('input');
  assert.equal(input.type,'password');
  input.value='sample credential';
  f.submit();f.submit();
  assert.deepEqual(tokens,['sample credential']);
  assert.equal(f.root.querySelector('button').disabled,true);
  pending.resolve();
  await tick();
  assert.equal(bootstraps,1);
  assert.equal(f.root.querySelector('button').disabled,false);
});

test('expired login prompts focus and rejection keeps the current form available for retry',async()=>{
  const f=fixture();
  createLoginView({...f,text:'登录已失效',readEpoch:()=>1,
    authenticate:async()=>{throw Error('无法验证访问密钥');},
    bootstrap:()=>assert.fail('Must not bootstrap a failed login'),
  });
  const input=f.root.querySelector('input');
  assert.equal(f.document.activeElement,input);
  assert.equal(f.root.querySelector('[role="alert"]').textContent,'登录已失效');
  input.value='wrong fixture';f.submit();
  await tick();
  assert.equal(f.root.querySelector('[role="alert"]').textContent,'无法验证访问密钥');
  assert.equal(f.root.querySelector('button').disabled,false);
});

for(const settled of ['success','failure']){
  test('retired login '+settled+' cannot modify the new form or bootstrap',async()=>{
    const f=fixture(),pending=Promise.withResolvers();
    let epoch=0;
    const deps={...f,readEpoch:()=>epoch,authenticate:()=>pending.promise,
      bootstrap:()=>assert.fail('A retired login must not bootstrap')};
    createLoginView(deps);
    f.root.querySelector('input').value='prior fixture';f.submit();
    epoch++;
    createLoginView({...deps,text:'请重新登录'});
    f.root.querySelector('input').value='new fixture';
    if(settled==='success') pending.resolve();
    else pending.reject(Error('obsolete error'));
    await tick();
    assert.equal(f.root.querySelector('input').value,'new fixture');
    assert.equal(f.root.querySelector('[role="alert"]').textContent,'请重新登录');
  });
}

test('navigation exposes the active page, and a new signed-in member does not inherit owner controls',()=>{
  const f=fixture(), selected=[];
  let session={imRealtime:true,user:{id:'owner'}};
  const frame=createWorkspaceShell({...f,getSession:()=>session,navigate:id=>selected.push(id)});
  const chats=frame('chat');
  assert.equal(chats.dataset.page,'chat');
  assert.equal(chats.getAttribute('aria-label'),'群聊');
  assert.match(chats.textContent,/正在载入/);
  const nav=f.root.querySelector('nav');
  assert.equal(nav.querySelector('[aria-current]').textContent,'群聊');
  nav.querySelector('.rail-tasks').click();
  assert.deepEqual(selected,['tasks']);
  assert.equal(frame('tasks'),chats);
  assert.equal(nav.querySelector('[aria-current]').textContent,'项目任务');
  f.root.replaceChildren();
  session={imRealtime:true,user:{id:'member'}};
  assert.notEqual(frame('chat'),chats);
  assert.deepEqual([...f.root.querySelectorAll('nav button')].map(b=>b.textContent),['群聊','设置']);
});
