import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createGroupInvites,createManagedMemberPanel} from '../frontend/public/managed-groups.mjs';

test('invite component displays loading failure, retries and declines without opening a room',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const rows=[{id:'i1',roomId:'g1',roomName:'Group',inviterId:'owner',inviterName:'Owner',userId:'alice',userName:'Alice',status:'pending_acceptance'}];
  let failure=true,opened=0,declined=0;
  function el(tag,attrs={},...children){
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children.filter(child=>child!=null));return node;
  }
  function button(label,action,attrs={}){
    const node=el('button',attrs,label);node.addEventListener('click',action);return node;
  }
  const ui={el,button,iconButton:(label,glyph,action,attrs)=>button(label,action,attrs),
    notice:role=>el('div',{role}),listRows:(items,render,empty)=>el('ul',{},...(items.length?items.map(item=>el('li',{},render(item))):[empty])),
    async api(path,options){
      if(options?.method==='PATCH'){
        assert.equal(path,'/api/im/groups/g1/invites/i1');
        assert.equal(options.data.action,'decline');
        rows[0].status='declined';declined++;return {invite:rows[0]};
      }
      if(failure) throw new Error('暂时无法加载');
      return {invites:rows};
    }};
  const view=createGroupInvites(ui,{userId:'alice',active:()=>true,openRoom:()=>{opened++;}});
  doc.body.append(view.toggle,view.panel);
  view.toggle.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(view.panel.textContent,/暂时无法加载/);
  failure=false;await view.refresh();
  assert.match(view.panel.textContent,/加入后可以查看群聊历史消息与公告/);
  assert.doesNotMatch(view.panel.textContent,/暂时无法加载/);
  const decline=[...view.panel.querySelectorAll('button')].find(b=>b.textContent==='拒绝群聊邀请');
  assert.ok(decline);
  decline.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(declined,1);assert.equal(opened,0);
  assert.match(view.panel.textContent,/已拒绝/);
  assert.equal(view.toggle.hasAttribute('aria-description'),false);
  view.panel.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(view.panel.hidden,true);
});

test('an announcement receipt never erases text typed for the next announcement',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document, announcements=[], sendRequests=[];
  const owner={id:'owner',displayName:'Owner',role:'owner'};
  function el(tag,attrs={},...children){
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));return node;
  }
  const ui={el,button:(label,action,attrs)=>el('button',{...attrs,onclick:action},label),
    field:(label,node)=>el('label',{},label,node),notice:role=>el('div',{role}),humanTime:()=> '10:00',
    listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    async api(path) {
      if(path.endsWith('/announcements')) return {announcements:[...announcements]};
      if(path.endsWith('/invites')) return {invites:[]};
      return {role:'owner',members:[owner]};
    },
    post(path,{text}) {
      assert.equal(path,'/api/im/groups/g1/announcements');
      return new Promise(resolve=>sendRequests.push({text,complete(){
        announcements.unshift({id:'a'+announcements.length,authorId:'owner',text,createdAt:'2026-12-12T00:00:00Z'});
        resolve({});
      }}));
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'owner',active:()=>true,roomId:'g1',onLeave:()=>{}});
  doc.body.append(panel);panel.hidden=false;await refresh();
  const field=()=>panel.querySelector('textarea');
  const edit=text=>{field().value=text;field().dispatchEvent(new dom.window.Event('input',{bubbles:true}));};
  const submit=()=>field().closest('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  edit('第一条公告');submit();
  assert.equal(sendRequests[0].text,'第一条公告');
  edit('第二条尚未发送');
  sendRequests[0].complete();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(field().value,'第二条尚未发送');
  assert.equal(panel.querySelector('.group-announcement p').textContent,'第一条公告');
  submit();assert.equal(sendRequests[1].text,'第二条尚未发送');
  sendRequests[1].complete();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(field().value,'');
});
