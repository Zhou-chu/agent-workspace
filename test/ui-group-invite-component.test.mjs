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
  rows.push({...rows[0],id:'i2',roomName:'Planning',status:'pending_acceptance'});
  await view.refresh();
  assert.equal(view.toggle.getAttribute('aria-description'),'1 个待确认群聊邀请');
  failure=true;
  view.toggle.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(view.panel.textContent,/Planning/,'show the invitation already known before reopening');
  assert.match(view.panel.textContent,/暂时无法加载/,'show the refresh error separately');
});

test('a malformed background invite list leaves the last good invitation usable on reopen',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const invite={id:'i1',roomId:'g1',roomName:'Planning',inviterName:'Owner',userId:'alice',userName:'Alice',status:'pending_acceptance'};
  let payload={invites:[invite]};
  const el=(tag,attrs={},...children)=>{
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children.filter(child=>child!=null));return node;
  };
  const button=(label,action,attrs)=>{const node=el('button',attrs,label);node.addEventListener('click',action);return node;};
  const ui={el,button,iconButton:(label,glyph,action,attrs)=>button(label,action,attrs),
    notice:role=>el('div',{role}),listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    api:async()=>payload};
  const view=createGroupInvites(ui,{userId:'alice',active:()=>true,openRoom:()=>{}});
  doc.body.append(view.toggle,view.panel);
  await view.refresh();
  payload={invites:[null]};
  await view.refresh();
  view.toggle.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(view.panel.textContent,/Planning/);
  assert.match(view.panel.textContent,/未确认群聊邀请列表/);
  assert.equal(view.toggle.getAttribute('aria-description'),'1 个待确认群聊邀请');
  payload={invites:[]};
  await view.refresh();
  assert.match(view.panel.textContent,/暂无群聊邀请/);
  assert.doesNotMatch(view.panel.textContent,/未确认群聊邀请列表/);
});

test('an announcement receipt never erases text typed for the next announcement',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document, announcements=[], sendRequests=[];
  let newsOverride, membersOverride;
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
      if(path.endsWith('/announcements')) return newsOverride??{announcements:[...announcements]};
      if(path.endsWith('/invites')) return {invites:[]};
      return {role:'owner',members:membersOverride??[owner]};
    },
    post(path,{text}) {
      assert.equal(path,'/api/im/groups/g1/announcements');
      return new Promise(resolve=>sendRequests.push({text,complete(wrongText){
        if(wrongText) return resolve({announcement:{id:'different',authorId:'owner',text:wrongText,createdAt:'2026-12-12T00:00:00Z'}});
        announcements.unshift({id:'a'+announcements.length,authorId:'owner',text,createdAt:'2026-12-12T00:00:00Z'});
        resolve({announcement:announcements[0]});
      }}));
    }};
  const {panel,refresh,open}=createManagedMemberPanel(ui,{userId:'owner',active:()=>true,roomId:'g1',onLeave:()=>{}});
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
  edit('应该保留的草稿');submit();
  sendRequests[2].complete('不同的公告');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(field().value,'应该保留的草稿');
  assert.match(panel.textContent,/未确认群公告/);

  newsOverride={}; // HTTP success, but the service omitted the announcements.
  await refresh();
  assert.match(panel.textContent,/群聊信息未刷新/);
  panel.hidden=true;
  panel.hidden=false;
  await open();
  assert.equal(field().value,'应该保留的草稿');
  assert.match(panel.textContent,/第一条公告/);
  newsOverride=undefined;
  membersOverride=[null];
  await refresh();
  assert.match(panel.textContent,/未确认群成员列表/);
  panel.hidden=true;
  panel.hidden=false;
  await open();
  assert.equal(field().value,'应该保留的草稿');
  assert.match(panel.textContent,/Owner/);
  membersOverride=undefined;
  newsOverride={announcements:[]};
  await refresh();
  assert.doesNotMatch(panel.textContent,/群聊信息未刷新|第一条公告/);
  assert.match(panel.textContent,/暂无公告/);
});

test('a wrong invite receipt does not open a room, and a confirmed decision cannot be repeated',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const invite={id:'i1',roomId:'g1',roomName:'Group',inviterName:'Owner',userId:'alice',userName:'Alice',status:'pending_acceptance'};
  let writes=0,opens=0;
  function el(tag,attrs={},...children){
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    node.append(...children.filter(child=>child!=null));return node;
  }
  function button(label,action,attrs={}){
    const node=el('button',attrs,label);node.addEventListener('click',action);return node;
  }
  const ui={el,button,iconButton:(label,glyph,action,attrs)=>button(label,action,attrs),
    notice:role=>el('div',{role}),listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    async api(path,options){
      if(options?.method==='PATCH'){writes++;return {invite:{...invite,id:writes===1?'another-invite':invite.id,status:'accepted'}};}
      // A delayed read can still expose the old pending state.
      return {invites:[invite]};
    }};
  const view=createGroupInvites(ui,{userId:'alice',active:()=>true,async openRoom(){opens++;throw Error('暂时打不开');}});
  doc.body.append(view.toggle,view.panel);
  view.toggle.click();
  await new Promise(resolve=>setImmediate(resolve));
  const control=label=>[...view.panel.querySelectorAll('button')].find(b=>b.textContent===label);
  const accept=control('接受群聊邀请'),decline=control('拒绝群聊邀请');
  accept.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(opens,0);
  assert.match(view.panel.textContent,/未确认群聊邀请操作/);
  assert.ok(control('接受群聊邀请'));
  accept.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.panel.hidden,false);
  assert.match(view.panel.textContent,/已加入群聊，但未能打开/);
  assert.equal(control('接受群聊邀请'),undefined);
  assert.equal(control('拒绝群聊邀请'),undefined);
  accept.click();decline.click();
  await view.refresh();
  assert.equal(control('接受群聊邀请'),undefined);
  assert.equal(writes,2);assert.equal(opens,1);
});

test('a published announcement remains confirmed when refreshing the group fails',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const owner={id:'owner',displayName:'Owner',role:'owner'};
  let writes=0, failRead=false;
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
    async api(path){
      if(failRead) throw Error('连接中断');
      if(path.endsWith('/announcements')) return {announcements:writes?[{id:'a1',authorId:'owner',text:'今天集合'}]:[]};
      if(path.endsWith('/invites')) return {invites:[]};
      return {role:'owner',members:[owner]};
    },
    async post(path,data){
      assert.equal(path,'/api/im/groups/g1/announcements');
      assert.deepEqual(data,{text:'今天集合'});
      writes++;failRead=true;
      return {announcement:{id:'a1',authorId:'owner',text:'今天集合'}};
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'owner',active:()=>true,roomId:'g1',onLeave:()=>{}});
  doc.body.append(panel);panel.hidden=false;await refresh();
  const input=panel.querySelector('textarea');
  input.value='今天集合';
  input.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  input.closest('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(panel.textContent,/已发布公告。/);
  assert.match(panel.textContent,/群聊信息未刷新：连接中断/);
  assert.equal(input.value,'');
  const retry=[...panel.querySelectorAll('button')].find(control=>control.textContent==='重试加载');
  assert.equal(retry.hidden,false);
  failRead=false;
  retry.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(retry.hidden,true);
  assert.doesNotMatch(panel.textContent,/群聊信息未刷新/);
  assert.match(panel.querySelector('.group-announcement').textContent,/今天集合/);
  assert.equal(writes,1);
});

for(const failure of ['network','incomplete']) test('invite form retries a '+failure+' contacts response and ignores a retired request',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const el=(tag,attrs={},...children)=>{
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));
    return node;
  };
  let reads=0, invites=0;
  const contacts=(friends=[])=>({friends,incoming:[],outgoing:[]});
  const stale=Promise.withResolvers(), fresh=Promise.withResolvers();
  t.after(()=>{stale.resolve(contacts());fresh.resolve(contacts());});
  const ui={el,button:(label,action,attrs)=>el('button',{...attrs,onclick:action},label),
    field:(label,node)=>el('label',{},label,node),notice:role=>el('div',{role}),humanTime:()=> '',
    listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    async api(path){
      if(path==='/api/contacts'){
        if(++reads===1) {
          if(failure==='network') throw Error('连接中断');
          return {incoming:[],outgoing:[]}; // An incomplete HTTP success is not an empty friend list.
        }
        if(reads===3) return stale.promise;
        if(reads===4) return fresh.promise;
        return contacts([{id:'bob',name:'Bob'}]);
      }
      if(path.endsWith('/announcements')) return {announcements:[]};
      return {role:'member',members:[]};
    },
    async post(path,data){
      assert.equal(path,'/api/im/groups/g1/invites');
      assert.deepEqual(data,{userId:'carol'});
      return {invite:{id:'i1',roomId:'g1',inviterId:'alice',userId:++invites===1?'bob':'carol',status:'pending_review'}};
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'alice',active:()=>true,roomId:'g1',onLeave:()=>{}});
  doc.body.append(panel);panel.hidden=false;await refresh();
  const control=label=>[...panel.querySelectorAll('button')].find(button=>button.textContent===label);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  control('邀请好友').click();
  await settle();
  assert.match(panel.textContent,failure==='network'?/好友列表未加载：连接中断/:/好友列表未加载：联系人列表无法确认/);
  assert.doesNotMatch(panel.textContent,/正在载入好友/);
  control('重试加载好友').click();
  await settle();
  assert.equal(panel.querySelector('option[value="bob"]').textContent,'Bob');
  assert.equal(control('重试加载好友'),undefined);
  assert.equal(reads,2);

  control('邀请好友').click(); // close
  control('邀请好友').click(); // start an older read
  control('邀请好友').click(); // discard that request from this view
  control('邀请好友').click(); // start the current read
  assert.equal(reads,4);
  fresh.resolve(contacts([{id:'carol',name:'Carol'}]));
  await settle();
  assert.equal(panel.querySelector('option[value="carol"]').textContent,'Carol');
  stale.resolve(contacts([{id:'bob',name:'Bob'}]));
  await settle();
  assert.equal(panel.querySelector('option[value="carol"]').textContent,'Carol');
  assert.equal(panel.querySelector('option[value="bob"]'),null);
  const select=panel.querySelector('select');
  select.value='carol';
  select.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  const submit=()=>panel.querySelector('select').closest('form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  submit();
  await settle();
  assert.match(panel.textContent,/未确认邀请/);
  assert.equal(panel.querySelector('select').value,'carol');
  assert.equal(invites,1,'no automatic resend');
  submit();
  await settle();
  assert.match(panel.textContent,/已发出邀请/);
  assert.equal(panel.querySelector('select'),null);
  assert.equal(invites,2);
});

test('does not leave the current group view until the receipt confirms this room and user',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const el=(tag,attrs={},...children)=>{
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));return node;
  };
  const left=[];
  const receipts=[{roomId:'g2',userId:'alice'},{roomId:'g1',userId:'bob'},{roomId:'g1',userId:'alice'}];
  const ui={el,button:(label,action,attrs)=>el('button',{...attrs,onclick:action},label),
    field:(label,node)=>el('label',{},label,node),notice:role=>el('div',{role}),humanTime:()=> '',
    listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    async api(path){
      if(path.endsWith('/announcements')) return {announcements:[]};
      return {role:'member',members:[]};
    },
    async post(path,data){
      assert.equal(path,'/api/im/groups/g1/leave');
      assert.deepEqual(data,{});
      return receipts.shift();
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'alice',active:()=>left.length===0,roomId:'g1',onLeave:room=>left.push(room)});
  doc.body.append(panel);panel.hidden=false;await refresh();
  const control=label=>[...panel.querySelectorAll('button')].find(button=>button.textContent===label);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  control('退出群聊').focus();
  control('退出群聊').click();
  assert.equal(doc.activeElement,control('取消'));
  control('取消').click();
  assert.equal(doc.activeElement,control('退出群聊'));
  assert.equal(control('确认退出'),undefined);
  assert.equal(receipts.length,3,'cancellation does not send a request');
  control('退出群聊').click();
  for(let i=0;i<2;i++){
    control('确认退出').click();
    await settle();
    assert.deepEqual(left,[]);
    assert.match(panel.textContent,/未确认退出群聊/);
    assert.equal(receipts.length,2-i);
  }
  control('确认退出').click();
  await settle();
  assert.deepEqual(left,['g1']);
  assert.equal(receipts.length,0);
});

test('group role changes require a matching member receipt before the UI confirms success',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const el=(tag,attrs={},...children)=>{
    const node=doc.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));return node;
  };
  const receipts=[undefined,{roomId:'other',userId:'bob'},{roomId:'g1',userId:'carol'},{roomId:'g1',userId:'bob'}];
  const ui={el,button:(label,action,attrs)=>el('button',{...attrs,onclick:action},label),
    field:(label,node)=>el('label',{},label,node),notice:role=>el('div',{role}),humanTime:()=> '',
    listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    async api(path,options){
      if(options?.method==='PATCH'){
        assert.equal(path,'/api/im/groups/g1/members/bob');
        assert.deepEqual(options.data,{action:'promote'});
        return receipts.shift();
      }
      if(path.endsWith('/announcements')) return {announcements:[]};
      if(path.endsWith('/invites')) return {invites:[]};
      return {role:'owner',members:[{id:'bob',displayName:'Bob',role:receipts.length?'member':'admin'}]};
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'alice',active:()=>true,roomId:'g1',onLeave:()=>{}});
  doc.body.append(panel);panel.hidden=false;await refresh();
  const control=label=>[...panel.querySelectorAll('button')].find(button=>button.textContent===label);
  for(let i=0;i<4;i++){
    control('设为管理员').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(receipts.length,3-i,'no automatic resend');
    if(i<3){
      assert.match(panel.textContent,/未确认群成员变更/);
      assert.doesNotMatch(panel.textContent,/群成员角色已更新/);
    }
  }
  assert.match(panel.textContent,/群成员角色已更新/);
  assert.ok(control('取消管理员'));
});

test('a superseded group read cannot show an error while the replacement snapshot loads',async t=>{
  const dom=new JSDOM('<body></body>');
  t.after(()=>dom.window.close());
  const owner={id:'owner',displayName:'Owner',role:'owner'};
  const reads=[];
  function el(tag,attrs={},...children){
    const node=dom.window.document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)){
      if(key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(child=>child!=null));return node;
  }
  const ui={el,button:(label,action,attrs)=>el('button',{...attrs,onclick:action},label),
    field:(label,node)=>el('label',{},label,node),notice:role=>el('div',{role}),humanTime:()=> '',
    listRows:(items,render,empty)=>el('div',{},...(items.length?items.map(render):[empty])),
    api(path){
      if(path.endsWith('/announcements')) return Promise.resolve({announcements:[]});
      if(path.endsWith('/invites')) return Promise.resolve({invites:[]});
      return new Promise((resolve,reject)=>reads.push({resolve,reject}));
    }};
  const {panel,refresh}=createManagedMemberPanel(ui,{userId:'owner',active:()=>true,roomId:'g1',onLeave:()=>{}});
  dom.window.document.body.append(panel);
  panel.hidden=false;
  const first=refresh();
  await refresh();
  reads[0].reject(new Error('旧请求失败'));
  await first;
  assert.equal(reads.length,2);
  assert.doesNotMatch(panel.textContent,/旧请求失败/);
  assert.equal([...panel.querySelectorAll('button')].find(b=>b.textContent==='重试加载').hidden,true);
  reads[1].resolve({role:'owner',members:[owner]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(panel.textContent,/你的角色：群主/);
});
