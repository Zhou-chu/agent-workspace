import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

async function fixture(){
  const {createAttachmentStatusView}=await import('../frontend/public/chat-attachment-status-view.mjs');
  const {document}=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  const button=(label,action,attrs)=>{const node=el('button',attrs,label);node.onclick=action;return node;};
  const composer=el('textarea',{}), panel=el('div',{});
  document.body.append(composer,panel);
  const view=createAttachmentStatusView({document,el,button,panel,focusComposer:()=>composer.focus()});
  return {document,composer,panel,view,retry:()=>panel.querySelector('button')};
}

test('keyboard focus follows retries, a second failure, and the confirmed send',async()=>{
  const f=await fixture();let attempts=0;
  const again=()=>{attempts++;f.view.pending('a','笔记.txt');};
  f.view.pending('a','笔记.txt');
  f.view.unconfirmed(new Error('未收到回执'),again,'a','笔记.txt');
  assert.equal(f.retry().getAttribute('aria-label'),'重试附件：笔记.txt');
  f.retry().focus();f.retry().click();
  assert.equal(f.document.activeElement,f.panel.firstElementChild);
  f.view.unconfirmed(new Error('仍未收到回执'),again,'a','笔记.txt');
  assert.equal(f.document.activeElement,f.retry());
  f.retry().click();
  f.view.confirmed('a');
  assert.equal(f.document.activeElement,f.composer);
  assert.equal(f.panel.children.length,0);
  assert.equal(attempts,2);
});

test('parallel uploads remain separate and background updates never steal focus',async()=>{
  const f=await fixture();
  f.view.pending('a','一.txt');f.view.pending('b','二.txt');
  f.view.unconfirmed(new Error('未收到回执'),()=>{},'a','一.txt');
  f.retry().focus();
  f.view.confirmed('b');
  assert.equal(f.document.activeElement,f.retry());
  f.composer.focus();f.view.pending('a','一.txt');f.view.confirmed('a');
  f.view.confirmed('missing');
  assert.equal(f.document.activeElement,f.composer);
  assert.equal(f.panel.children.length,0);
});
