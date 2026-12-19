import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

async function fixture({thread=null,replyTo=null}={}){
  const {createChatReplyView}=await import('../frontend/public/chat-reply-view.mjs');
  const {document}=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  const button=(label,action,attrs)=>{
    const node=el('button',attrs,label);
    node.addEventListener('click',action);
    return node;
  };
  const input=el('textarea',{}),heading=el('h1',{tabindex:'-1'},'Room');
  const draft={replyTo,body:'kept draft',mentions:new Set(['peer'])};
  let exits=0;
  const view=createChatReplyView({
    el,button,draft,thread,
    findMessage:id=>id==='known'?{id,authorName:'Peer'}:null,
    focusInput:()=>input.focus(),
    exitThread:()=>{exits++;heading.focus();},
  });
  document.body.append(heading,input,view.panel);
  return {view,draft,input,heading,document,get exits(){return exits;}};
}

test('selecting a reply focuses the composer without changing text or mentions',async()=>{
  const f=await fixture();
  f.view.paint();
  assert.equal(f.view.panel.children.length,0);
  f.view.select('known');
  assert.match(f.view.panel.textContent,/回复 Peer（不自动 @）/);
  assert.equal(f.draft.replyTo,'known');
  assert.equal(f.document.activeElement,f.input);
  f.view.panel.querySelector('button').click();
  assert.equal(f.draft.replyTo,null);
  assert.equal(f.draft.body,'kept draft');
  assert.deepEqual([...f.draft.mentions],['peer']);
  assert.equal(f.document.activeElement,f.input);
  assert.equal(f.view.panel.children.length,0);
});

test('only the exact thread anchor can supply the missing reply author',async()=>{
  const f=await fixture({thread:{id:'anchor',authorName:'Thread author'}});
  f.view.select('other');
  assert.match(f.view.panel.textContent,/回复 消息（不自动 @）/);
  f.view.select('anchor');
  assert.match(f.view.panel.textContent,/回复 Thread author/);
  f.view.panel.querySelector('button').click();
  assert.equal(f.exits,1);
  assert.equal(f.document.activeElement,f.heading);
  assert.equal(f.draft.body,'kept draft');
});
