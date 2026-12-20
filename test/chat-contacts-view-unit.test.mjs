import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const person={id:'bob',name:'Bob'};
const contactList=(friends=[])=>({friends,incoming:[],outgoing:[]});

async function fixture({api,post,readNavigation=()=>0,refreshRooms=()=>{}}){
  const {createChatContactsPanel}=await import('../frontend/public/chat-contacts-view.mjs');
  const {window}=new JSDOM();
  const {document}=window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(typeof value==='function'&&key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));
    return node;
  };
  const button=(label,action,attrs)=>el('button',{type:'button',...attrs,onclick:action},label);
  const opened=[];
  const contents=createChatContactsPanel({
    document,el,button,iconButton:(label,_glyph,action,attrs)=>button(label,action,attrs),
    notice:role=>el('div',{role}),field:(label,input)=>el('label',{},label,input),
    listRows:(items,row,empty)=>items.length?el('ul',{},...items.map(item=>el('li',{},row(item)))):el('p',{},empty),
    api,post,readNavigation,refreshRooms,active:()=>true,openDirect:room=>opened.push(room),
  });
  document.body.append(contents.toggle,contents.panel);
  return {...contents,document,window,opened,query:contents.panel.querySelector('input')};
}

test('opening and refreshing contacts restores the focused friend action; Escape returns to the toggle',async()=>{
  let list=contactList([person]);
  const f=await fixture({api:async()=>list});
  f.toggle.click();
  assert.equal(f.toggle.getAttribute('aria-expanded'),'true');
  assert.equal(f.document.activeElement,f.query);
  await tick();
  const before=f.panel.querySelector('[data-contact="bob"]');
  before.focus();
  list=contactList([{id:'alice',name:'Alice'},person]);
  await f.refresh();
  const after=f.panel.querySelector('[data-contact="bob"]');
  assert.notEqual(after,before);
  assert.equal(f.document.activeElement,after);
  after.dispatchEvent(new f.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(f.panel.hidden,true);
  assert.equal(f.toggle.getAttribute('aria-expanded'),'false');
  assert.equal(f.document.activeElement,f.toggle);
});

test('search results do not reappear after the contacts panel closes',async()=>{
  let fulfill;
  const f=await fixture({api:async path=>path==='/api/contacts'?contactList():
    new Promise(resolve=>{fulfill=resolve;})});
  f.toggle.click();
  await tick();
  f.query.value='Bob';
  f.query.dispatchEvent(new f.window.Event('input',{bubbles:true}));
  f.panel.querySelector('form').dispatchEvent(new f.window.Event('submit',{cancelable:true}));
  assert.equal(f.panel.querySelector('button[type="submit"]').disabled,true);
  f.close();
  fulfill({people:[{...person,status:'none'}]});
  await tick();
  assert.equal(f.query.value,'');
  assert.doesNotMatch(f.panel.textContent,/Bob|搜索结果/);
});

test('only the verified direct-chat receipt opens the selected friend conversation',async()=>{
  const room={id:'direct-1',kind:'direct',peer:person};
  let response={room:{...room,peer:{id:'other'}}};
  const calls=[];
  const f=await fixture({
    api:async()=>contactList([person]),
    post:async(path,body)=>{calls.push([path,body]);return response;},
  });
  f.toggle.click();
  await tick();
  const action=f.panel.querySelector('[data-contact="bob"]');
  action.click();
  await tick();
  assert.equal(f.opened.length,0);
  assert.match(f.panel.querySelector('[role="status"]').textContent,/回执/);
  response={room};
  action.click();
  await tick();
  assert.deepEqual(f.opened,[room]);
  assert.deepEqual(calls,[['/api/direct',{humanId:'bob'}],['/api/direct',{humanId:'bob'}]]);
});

for(const outcome of ['late response','late failure']){
  test(`reopening contacts ignores the previous view's ${outcome}`,async()=>{
    const requests=[];
    const f=await fixture({api:()=>new Promise((resolve,reject)=>requests.push({resolve,reject}))});
    f.toggle.click();
    assert.equal(requests.length,1);
    f.close();
    f.toggle.click();
    assert.equal(requests.length,2,'reopened panel must not wait on the retired request');
    const fresh={id:'alice',name:'Current friend'};
    requests[1].resolve(contactList([fresh]));
    await tick();
    assert.match(f.panel.textContent,/Current friend/);
    if(outcome==='late response') requests[0].resolve(contactList([{id:'old',name:'Former list'}]));
    else requests[0].reject(new Error('Old request failed'));
    await tick();
    assert.match(f.panel.textContent,/Current friend/);
    assert.doesNotMatch(f.panel.textContent,/Former list|Old request failed/);
  });
}

test('failed contact refresh preserves rows and a focused retry clears the stale warning',async()=>{
  let outcome=contactList([person]);
  let requests=0;
  const f=await fixture({api:async()=>{requests++;if(outcome instanceof Error)throw outcome;return outcome;}});
  f.toggle.click();
  await tick();
  f.query.value='keep this';
  outcome=new Error('temporary failure');
  await f.refresh();
  const retry=[...f.panel.querySelectorAll('button')].find(b=>b.textContent==='重试联系人列表');
  assert.ok(retry&&!retry.parentElement.hidden);
  assert.ok(f.panel.querySelector('[data-contact="bob"]'));
  assert.equal(f.query.value,'keep this');
  assert.equal(f.document.activeElement,f.query);
  outcome=contactList([person]);
  retry.focus();retry.click();retry.click();
  await tick();
  assert.equal(requests,3);
  assert.equal(retry.parentElement.hidden,true);
  assert.equal(f.document.activeElement,f.query);
  assert.equal(f.query.value,'keep this');
});

test('a relationship invalidation discards an older in-flight list before the replacement arrives',async()=>{
  const requests=[];
  const f=await fixture({api:()=>new Promise(resolve=>requests.push(resolve))});
  f.toggle.click();
  requests[0](contactList([person]));
  await tick();
  const previous=f.panel.querySelector('[data-contact="bob"]');
  previous.focus();

  const outdated=f.refresh();
  await f.refresh();
  await f.refresh();
  assert.equal(requests.length,2,'invalidations should coalesce while loading');
  requests[1](contactList([{id:'old',name:'Outdated friend'}]));
  await outdated;
  assert.equal(requests.length,3);
  assert.equal(f.panel.querySelector('[data-contact="bob"]'),previous);
  assert.equal(f.document.activeElement,previous);
  assert.doesNotMatch(f.panel.textContent,/Outdated friend/);

  requests[2](contactList([{id:'fresh',name:'Newly confirmed friend'},person]));
  await tick();
  assert.match(f.panel.textContent,/Newly confirmed friend/);
  assert.equal(f.document.activeElement.dataset.contact,'bob');
  assert.doesNotMatch(f.panel.textContent,/Outdated friend/);
});

for(const failed of [false,true]){
  test(`a delayed direct-chat ${failed?'failure':'receipt'} respects newer navigation`,async()=>{
    let navigation=0, refreshes=0;
    const pending=Promise.withResolvers();
    const room={id:'direct-1',kind:'direct',peer:person};
    const f=await fixture({
      api:async()=>contactList([person]),post:()=>pending.promise,
      readNavigation:()=>navigation,refreshRooms:()=>{refreshes++;},
    });
    f.toggle.click();
    await tick();
    const action=f.panel.querySelector('[data-contact="bob"]');
    action.click();
    assert.equal(action.disabled,true);
    navigation++;
    if(failed) pending.reject(new Error('Old direct request failed'));
    else pending.resolve({room});
    await tick();
    assert.deepEqual(f.opened,[]);
    assert.equal(refreshes,failed?0:1);
    assert.doesNotMatch(f.panel.textContent,/Old direct request failed/);
    assert.equal(action.disabled,false);
  });
}
