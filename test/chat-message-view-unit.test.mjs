import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

async function fixture(entry, pending=false) {
  const {renderChatMessage}=await import('../frontend/public/chat-message-view.mjs');
  const { document }=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    node.append(...children.filter(child=>child!=null));
    return node;
  };
  const button=(label,action,attrs={})=>{
    const node=el('button',attrs,label);
    node.addEventListener('click',action);
    return node;
  };
  const calls=[];
  const row=renderChatMessage({
    el,button,iconButton:(label,_glyph,action,attrs)=>button(label,action,attrs),
    messageId:'m1',presentation:{time:'09:20',datetime:'2026-12-19T00:20:00Z',author:'Alice',agent:true,avatar:'A'},
    entry:{mentions:[],...entry},actorName:id=>id==='bob'?'Bob':id,
    onReply:id=>calls.push(['reply',id]),onThread:()=>calls.push(['thread']),
    onRetract:control=>calls.push(['retract',control.dataset.retract]),pending,
  });
  return {row,calls};
}

test('withdrawn messages show no stale body, media, mention, or actionable controls',async()=>{
  const {row}=await fixture({tombstone:true,body:'stale text',mentions:['bob'],replyTo:'m0',
    attachment:{kind:'image',name:'hidden.png',src:'/hidden'},threadAction:true,retractPath:'/retract'});
  assert.equal(row.dataset.message,'m1');
  assert.match(row.textContent,/消息已撤回/);
  assert.doesNotMatch(row.textContent,/stale text|Bob|回复消息/);
  assert.equal(row.querySelector('img, a, audio, button, .avatar'),null);
});

test('visible media, reply, thread and retract controls retain their message identity',async()=>{
  const {row,calls}=await fixture({body:'Hello',mentions:['bob'],replyTo:'root',
    attachment:{kind:'image',name:'photo.png',src:'/photo'},threadAction:true,retractPath:'/retract'});
  assert.match(row.textContent,/AliceAgent09:20/);
  assert.equal(row.querySelector('time').dateTime,'2026-12-19T00:20:00Z');
  assert.equal(row.querySelector('.avatar').getAttribute('aria-hidden'),'true');
  assert.match(row.textContent,/回复消息@BobHello/);
  assert.equal(row.querySelector('img').alt,'photo.png');
  assert.equal(row.querySelector('img').getAttribute('loading'),'lazy');
  for(const node of row.querySelectorAll('button')) node.click();
  assert.deepEqual(calls,[['reply','root'],['thread'],['retract','m1']]);
});

test('file and voice controls expose usable media attributes and pending retraction stays disabled',async()=>{
  const file=await fixture({attachment:{kind:'file',name:'notes.txt',src:'/file'},retractPath:'/retract'},true);
  assert.equal(file.row.querySelector('a[download]').textContent,'下载 notes.txt');
  assert.equal(file.row.querySelector('a').getAttribute('href'),'/file');
  const retract=file.row.querySelector('[data-retract]');
  assert.equal(retract.disabled,true);
  retract.click();
  file.row.querySelector('button.reply').click();
  assert.deepEqual(file.calls,[['reply','m1']]);
  const voice=await fixture({attachment:{kind:'voice',name:'memo.webm',src:'/memo'}});
  const audio=voice.row.querySelector('audio[controls]');
  assert.equal(audio.getAttribute('aria-label'),'语音消息');
  assert.equal(audio.preload,'metadata');
  assert.equal(voice.row.querySelectorAll('button').length,1);
});
