import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

async function fixture({managed=true,lookup=async()=>({incoming:[],outgoing:[],friends:[{id:'peer',name:'Peer',status:'friend'}]}),post}={}){
  const {createChatGroupForm}=await import('../frontend/public/chat-group-form.mjs');
  const {window}=new JSDOM(),{document}=window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(value=>value!=null));
    return node;
  };
  const button=(label,action,attrs)=>el('button',{type:'button',...attrs,onclick:action},label);
  const mount=el('div',{}),cached=[],selected=[];
  let epoch=0,refreshes=0,paints=0;
  const {toggle}=createChatGroupForm({
    el,button,iconButton:(label,_icon,action,attrs)=>button(label,action,attrs),
    field:(label,input)=>el('label',{},label,input),notice:role=>el('div',{role}),
    mount,managed,inviterId:'owner',api:lookup,post,
    active:()=>true,readEpoch:()=>epoch,rememberRoom:room=>cached.push(room),
    selectRoom:id=>selected.push(id),refreshRooms:()=>{refreshes++;},paintRooms:()=>{paints++;},
  });
  document.body.append(toggle,mount);
  return {document,toggle,mount,cached,selected,nextEpoch:()=>{epoch++;},
    get refreshes(){return refreshes;},get paints(){return paints;},
    input:mount.querySelector('input'),submit:mount.querySelector('[type=submit]'),
    send:()=>mount.querySelector('form').dispatchEvent(new window.Event('submit',{cancelable:true})),
  };
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const receipt=name=>({room:{id:'group-1',name,kind:'group',managed:true}});

test('legacy group form validates, displays an error, then creates and selects a confirmed room',async()=>{
  const calls=[];
  const f=await fixture({managed:false,post:async(path,body)=>{calls.push([path,body]);return receipt(body.name);}});
  f.toggle.click();
  assert.equal(f.document.activeElement,f.input);
  assert.equal(f.input.maxLength,80);
  f.input.value='   ';f.send();await settle();
  assert.match(f.mount.textContent,/请输入群聊名称/);
  assert.equal(calls.length,0);
  f.input.value='  Design  ';f.send();await settle();
  assert.deepEqual(calls,[['/api/rooms',{name:'Design'}]]);
  assert.deepEqual(f.selected,['group-1']);
  assert.equal(f.toggle.getAttribute('aria-expanded'),'false');
  assert.equal(f.refreshes,1);
});

test('double submission is ignored and a late receipt leaves the newer room selection alone',async()=>{
  let resolve,calls=0;
  const f=await fixture({managed:false,post:async()=>{calls++;return new Promise(r=>{resolve=r;});}});
  f.toggle.click();f.input.value='Late';f.send();f.send();
  assert.equal(calls,1);
  assert.equal(f.submit.disabled,true);
  f.nextEpoch();resolve(receipt('Late'));await settle();
  assert.deepEqual(f.cached,[receipt('Late').room]);
  assert.deepEqual(f.selected,[]);
  assert.equal(f.paints,1);
  assert.equal(f.refreshes,1);
  assert.equal(f.submit.disabled,false);
});

test('a failed invite does not send a second create and leaves actionable status',async()=>{
  const writes=[];
  const f=await fixture({post:async(path,body)=>{
    writes.push(path);
    if(writes.length===1) return receipt(body.name);
    throw new Error('synthetic invite failure');
  }});
  f.toggle.click();await settle();
  assert.equal(f.input.maxLength,120);
  const invite=f.mount.querySelector('[name=group-friend]');
  assert.ok(invite);
  invite.checked=true;f.input.value='Managed';f.send();await settle();
  assert.equal(writes.length,2);
  assert.equal(f.cached.length,1);
  assert.equal(f.selected.length,0);
  assert.match(f.mount.textContent,/群聊已创建，1 个邀请未确认/);
  assert.equal(invite.checked,false);
  assert.equal(f.input.value,'');
});
