import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {createChatFeedView,createChatHistoryLoader} from '../frontend/public/chat-feed-view.mjs';

function fixture(saved=null) {
  const {document}=new JSDOM().window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children);
    return node;
  };
  const button=(label,action)=>{const node=el('button',{},label);node.onclick=action;return node;};
  const feed=el('ol',{tabindex:'0'});
  const outside=button('写消息',()=>{});
  document.body.append(feed,outside);
  let height=600, requests=0;
  Object.defineProperties(feed,{scrollHeight:{get:()=>height},clientHeight:{value:200}});
  const view=createChatFeedView({document,feed,el,button,icon:()=>el('span',{}),
    direct:true,thread:null,managed:false,readScroll:()=>saved,loadMore:()=>requests++,
    renderMessage:message=>el('li',{'data-message':message.id},
      ...(message.retractedAt?[]:[el('button',{'aria-label':'回复'},'回复')]))});
  return {document,feed,outside,view,requests:()=>requests,height:value=>{height=value;}};
}
const a={id:'a',createdAt:'2026-12-19T08:00:00Z'};
const b={id:'b',createdAt:'2026-12-19T09:00:00Z'};

test('feed restores load-more focus and falls back to the feed when pagination ends',()=>{
  const f=fixture();
  f.view.paint([a],true);
  f.feed.querySelector('.load-more button').focus();
  f.document.activeElement.click();
  assert.equal(f.requests(),1);
  f.view.paint([a,b],true);
  assert.equal(f.document.activeElement,f.feed.querySelector('.load-more button'));
  f.view.paint([a,b],false);
  assert.equal(f.document.activeElement,f.feed);
  assert.equal(f.feed.querySelector('.load-more'),null);
});

test('timeline refresh restores the same message action and never takes composer focus',()=>{
  const f=fixture();
  f.view.paint([a,b],false);
  const select=()=>f.feed.querySelector('[data-message="a"] button');
  select().focus();
  f.view.paint([b,a],false);
  assert.equal(f.document.activeElement,select());
  f.view.paint([b,{...a,retractedAt:'2026-12-19T10:00:00Z'}],false);
  assert.equal(f.document.activeElement,f.feed);
  f.outside.focus();
  f.view.paint([],false);
  assert.equal(f.document.activeElement,f.outside);
  assert.ok(f.feed.querySelector('.chat-empty h2').textContent);
});

test('initial scroll uses the saved position and later paint follows only near the end',()=>{
  const f=fixture(120);
  f.view.paint([a,b],false);
  assert.equal(f.feed.scrollTop,120);
  assert.equal(f.feed.querySelectorAll('.day-divider').length,1);
  f.height(700);
  f.view.paint([a,b],false);
  assert.equal(f.feed.scrollTop,120);
  f.feed.scrollTop=480;
  f.view.paint([a,b],false);
  assert.equal(f.feed.scrollTop,700);
});

test('history refresh keeps the visible feed on failure and clears the error after recovery',async()=>{
  const {document}=new JSDOM().window, info=document.createElement('div');
  const state={items:[a],cursor:'1',hasMore:false};
  const painted=[], observed=[];
  let fail=true;
  const load=createChatHistoryLoader({
    state,info,active:()=>true,catchUp:false,threadId:'topic',
    load:async query=>{
      assert.equal(query.get('after'),'1');
      assert.equal(query.get('thread'),'topic');
      if(fail) throw Error('暂不可用');
      return {messages:[b],nextCursor:'2',hasMore:false};
    },
    renderedCursor:()=> '1',paint:(items,hasMore)=>painted.push([items,hasMore]),
    markRendered:()=>observed.push(state.cursor),onExpired:()=>assert.fail(),
  });
  await load(false,false);
  assert.deepEqual(state.items,[a]);
  assert.deepEqual(painted,[]);
  assert.deepEqual(observed,[]);
  assert.equal(info.dataset.error,'refresh');
  assert.match(info.textContent,/消息未刷新：暂不可用/);
  fail=false;
  await load(false,false);
  assert.deepEqual(painted,[[[a,b],false]]);
  assert.deepEqual(observed,['2']);
  assert.equal(info.textContent,'');
  assert.equal(info.dataset.error,undefined);
});

test('only expiration of the current history view asks for login',async()=>{
  const {document}=new JSDOM().window, info=document.createElement('div');
  const state={items:[a],cursor:'1',hasMore:false};
  let active=true, expired=0;
  const receipt=Promise.withResolvers();
  const load=createChatHistoryLoader({
    state,info,active:()=>active,catchUp:false,load:()=>receipt.promise,
    renderedCursor:()=> '1',paint:()=>assert.fail(),markRendered:()=>assert.fail(),
    onExpired:()=>expired++,
  });
  const pending=load(true,false);
  active=false;
  receipt.reject(Object.assign(Error('expired'),{status:401}));
  await pending;
  assert.equal(expired,0);
  active=true;
  await load(true,false);
  assert.equal(expired,1);
  assert.equal(info.textContent,'');
});

test('background history failures announce once until the view recovers',async()=>{
  let current='', writes=0, fail=true;
  const info={dataset:{},get textContent(){return current;},set textContent(value){current=value;writes++;}};
  const state={items:[a],cursor:'1',hasMore:false};
  let renders=0;
  const load=createChatHistoryLoader({
    state,info,active:()=>true,catchUp:true,
    load:async()=>{
      if(fail) throw Error('暂不可用');
      return {messages:[a],nextCursor:'1',hasMore:false};
    },
    renderedCursor:()=> '1',paint:()=>assert.fail('unchanged view'),markRendered:()=>renders++,
    onExpired:()=>assert.fail('unexpected login'),
  });
  await load(true,true);
  await load(true,true);
  assert.equal(writes,1);
  assert.equal(info.dataset.error,'refresh');
  fail=false;
  await load(true,true);
  await load(true,true);
  assert.equal(renders,2);
  assert.equal(writes,2);
  assert.equal(info.textContent,'');
});
