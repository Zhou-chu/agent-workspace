import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

async function fixture(){
  const {createChatRoomListView}=await import('../frontend/public/chat-room-list-view.mjs');
  const {document}=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) if(value!=null) node.setAttribute(key,value);
    node.append(...children.filter(value=>value!=null));
    return node;
  };
  const iconButton=(label,_glyph,click,attrs)=>{
    const node=el('button',{'aria-label':label,...attrs},label);
    node.addEventListener('click',click);
    return node;
  };
  const rows=el('div',{}),selected=[];
  const fallback=el('button',{},'New group');
  document.body.append(rows,fallback);
  const view=createChatRoomListView({document,el,iconButton,rows,onSelect:id=>selected.push(id),onEmptyFocus:()=>fallback.focus()});
  const find=id=>[...rows.querySelectorAll('button')].find(item=>item.dataset.room===id);
  return {document,rows,selected,fallback,view,find};
}

const alpha={id:'a',name:'Alpha',unread:0},beta={id:'b',name:'Beta',unread:105};

test('room list exposes current room and full unread count and selects the clicked room',async()=>{
  const f=await fixture();
  f.view.paint([alpha,beta],'a',true);
  assert.equal(f.find('a').getAttribute('aria-current'),'true');
  const badge=f.find('b').querySelector('[data-unread]');
  assert.equal(badge.textContent,'99+');
  const description=f.document.getElementById(f.find('b').getAttribute('aria-describedby'));
  assert.match(description.textContent,/105/);
  f.find('b').click();
  assert.deepEqual(f.selected,['b']);
});

test('room list preserves keyboard focus by room ID across reordering',async()=>{
  const f=await fixture();
  f.view.paint([alpha,beta],'a',true);
  f.find('b').focus();
  f.view.paint([beta,alpha],'a',true);
  assert.equal(f.document.activeElement,f.find('b'));
});

test('removed focused room moves to current room, first remaining room, or the room action',async()=>{
  const f=await fixture();
  const gamma={id:'c',name:'Gamma'};
  f.view.paint([alpha,beta,gamma],'c',true);
  f.find('b').focus();
  f.view.paint([alpha,gamma],'c',true);
  assert.equal(f.document.activeElement,f.find('c'));
  f.view.paint([alpha],null,true);
  assert.equal(f.document.activeElement,f.find('a'));
  f.view.paint([],null,true);
  assert.equal(f.document.activeElement,f.fallback);
  assert.match(f.rows.textContent,/暂无会话/);
});

test('background room refresh never steals focus outside the list',async()=>{
  const f=await fixture();
  f.fallback.focus();
  f.view.paint([alpha],null,true);
  f.view.paint([],null,false);
  assert.equal(f.document.activeElement,f.fallback);
  assert.match(f.rows.textContent,/没有可访问的群聊/);
});
