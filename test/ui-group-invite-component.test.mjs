import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createGroupInvites} from '../frontend/public/managed-groups.mjs';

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
