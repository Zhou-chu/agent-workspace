import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

const alice={id:'alice',name:'Alice'},bob={id:'bob',name:'Bob'};
async function fixture(initial=[]){
  const {createChatMentionView}=await import('../frontend/public/chat-mention-view.mjs');
  const {document}=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  const button=(label,action,attrs)=>{const node=el('button',attrs,label);node.addEventListener('click',action);return node;};
  const draft={mentions:new Set(initial)};
  let refreshes=0;
  const view=createChatMentionView({
    document,el,button,iconButton:(label,_glyph,action,attrs)=>button(label,action,attrs),
    draft,knownActors:[alice],refreshMembers:()=>{refreshes++;},
  });
  document.body.append(view.toggle,view.selected,view.choices);
  return {...view,document,draft,get refreshes(){return refreshes;}};
}

test('opening the mention list requests members and selected chips remove the exact reminder',async()=>{
  const f=await fixture();
  f.setMembers([alice,bob]);
  f.toggle.click();
  assert.equal(f.refreshes,1);
  assert.equal(f.toggle.getAttribute('aria-expanded'),'true');
  assert.equal(f.document.activeElement.dataset.member,'alice');
  const person=f.choices.querySelector('[data-member=bob]');
  person.click();
  assert.deepEqual([...f.draft.mentions],['bob']);
  assert.equal(person.getAttribute('aria-pressed'),'true');
  f.selected.querySelector('button').click();
  assert.deepEqual([...f.draft.mentions],[]);
  assert.equal(f.document.activeElement,f.toggle);
});

test('membership refresh prunes departed people and repairs keyboard focus',async()=>{
  const f=await fixture(['bob']);
  f.setMembers([alice,bob]);
  f.setOpen(true);
  f.choices.querySelector('[data-member=bob]').focus();
  f.setMembers([alice]);
  assert.deepEqual([...f.draft.mentions],[]);
  assert.equal(f.document.activeElement.dataset.member,'alice');
  f.setMembers([]);
  assert.equal(f.document.activeElement,f.toggle);
  assert.match(f.choices.textContent,/暂无可提及/);
  f.setOpen(false,true);
  assert.equal(f.choices.hidden,true);
  assert.equal(f.toggle.getAttribute('aria-expanded'),'false');
});

test('known labels render before membership refresh and retained focus survives repaint',async()=>{
  const f=await fixture(['alice']);
  f.paint();
  assert.match(f.selected.textContent,/@Alice/);
  assert.equal(f.actorName('unknown'),'unknown');
  f.setMembers([alice,bob]);
  f.setOpen(true);
  f.choices.querySelector('[data-member=bob]').focus();
  f.setMembers([bob,alice]);
  assert.equal(f.document.activeElement.dataset.member,'bob');
});
