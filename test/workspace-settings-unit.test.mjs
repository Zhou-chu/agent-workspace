import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {renderWorkspaceSettings} from '../frontend/public/workspace-settings.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(options={}){
  const {window}=new JSDOM('<main></main>');
  const {document}=window;
  const root=document.querySelector('main');
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(typeof value==='function'&&key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children);
    return node;
  };
  const actions=[],themes=[];
  const button=(label,action,attrs={})=>el('button',{type:'button',...attrs,onclick:action},label);
  renderWorkspaceSettings(root,{
    el,button,notice:role=>el('p',{role}),field:(label,input)=>el('label',{},label,input),
    pageFrame:(target,title)=>{target.append(el('h1',{},title));return target;},
    session:{imRealtime:true,user:{id:'owner',name:'测试账户'}},
    active:()=>true,sessionCurrent:()=>true,
    theme:{get:()=> 'light',set:value=>themes.push(value)},
    signOut:async()=>{},showLogin:()=>actions.push('login'),inviteHuman:async()=>null,...options,
  });
  const find=label=>[...root.querySelectorAll('button')].find(b=>b.textContent===label);
  const invite=()=>{find('添加真人成员').click();return root.querySelector('input');};
  const submit=()=>root.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true}));
  return {root,document,window,actions,themes,find,invite,submit};
}

test('regular members can set a local theme, but do not receive an invite form',()=>{
  const f=fixture({session:{imRealtime:true,user:{id:'human',name:'普通成员'}}});
  assert.equal(f.find('添加真人成员'),undefined);
  assert.match(f.root.textContent,/普通成员/);
  const select=f.root.querySelector('select');
  assert.equal(select.value,'light');
  select.value='dark';select.dispatchEvent(new f.window.Event('change'));
  assert.deepEqual(f.themes,['dark']);
});

test('logout deduplicates clicks and only opens login after the current receipt',async()=>{
  const pending=Promise.withResolvers();
  let calls=0,active=true;
  const f=fixture({active:()=>active,signOut:()=>{calls++;return pending.promise;}});
  const button=f.find('退出登录');
  button.click();button.click();
  assert.equal(calls,1);
  assert.equal(button.disabled,true);
  assert.deepEqual(f.actions,[]);
  active=false;
  pending.resolve();
  await tick();
  assert.deepEqual(f.actions,['login']);
});

test('logout failure keeps settings usable; retired session success does not sign out a replacement',async()=>{
  let call=0,current=true;
  const pending=Promise.withResolvers();
  const f=fixture({sessionCurrent:()=>current,signOut:async()=>{
    if(++call===1) throw Error('暂时无法退出');
    return pending.promise;
  }});
  f.find('退出登录').click();
  await tick();
  assert.match(f.root.textContent,/暂时无法退出/);
  assert.equal(f.find('退出登录').disabled,false);
  f.find('退出登录').click();
  current=false;
  pending.resolve();
  await tick();
  assert.deepEqual(f.actions,[]);
});

test('member invitation preserves a newer draft and displays only the confirmed credential',async()=>{
  const pending=Promise.withResolvers(), submitted=[];
  const f=fixture({inviteHuman:name=>{submitted.push(name);return pending.promise;}});
  const name=f.invite();
  assert.equal(f.document.activeElement,name);
  name.value='第一位成员';f.submit();f.submit();
  name.value='下一位成员';
  pending.resolve('synthetic-credential');
  await tick();
  assert.deepEqual(submitted,['第一位成员']);
  assert.equal(name.value,'下一位成员');
  assert.equal(f.root.querySelector('code').textContent,'synthetic-credential');
  f.find('隐藏成员密钥').click();
  assert.equal(f.root.querySelector('code'),null);
});

test('failed or retired invitation cannot clear the current draft or show unavailable credentials',async()=>{
  let active=true, count=0;
  const pending=Promise.withResolvers();
  const f=fixture({active:()=>active,inviteHuman:async()=>{
    if(++count===1) throw Error('暂时无法生成成员密钥');
    return pending.promise;
  }});
  const name=f.invite();
  name.value='保留输入';f.submit();
  await tick();
  assert.match(f.root.textContent,/暂时无法生成/);
  assert.equal(name.value,'保留输入');
  f.submit();
  active=false;pending.resolve('retired-test-credential');
  await tick();
  assert.equal(f.root.querySelector('code'),null);
});
