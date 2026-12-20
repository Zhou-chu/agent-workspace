import assert from 'node:assert/strict';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {createGroupInvites,createManagedMemberPanel} from '../frontend/public/managed-groups.mjs';

const settle=()=>new Promise(resolve=>setImmediate(resolve));
const roomId='study group';
const base='/api/im/groups/'+encodeURIComponent(roomId);
const member=(id,role,displayName=id)=>({id,role,displayName});
const owner=member('owner','owner','群主示例');
const me=member('me','member','本人');
const invitation={id:'i-1',roomId,userId:'me',roomName:'课程小组',userName:'本人',inviterName:'群主示例',status:'pending_acceptance'};

function uiFixture({api,post}) {
  const window=new JSDOM().window;
  const {document}=window;
  const el=(tag,attrs,...children)=>{
    const node=document.createElement(tag);
    for(const [key,value] of Object.entries(attrs)) {
      if(typeof value==='function'&&key.startsWith('on')) node.addEventListener(key.slice(2),value);
      else node.setAttribute(key,value);
    }
    node.append(...children.filter(value=>value!=null));
    return node;
  };
  const button=(label,action,attrs={})=>el('button',{type:'button',...attrs,onclick:action},label);
  const ui={el,button,api,post,iconButton:(label,_glyph,action,attrs)=>button(label,action,attrs),
    field:(label,control)=>el('label',{},label,control),notice:role=>el('p',{role}),
    humanTime:()=>'',listRows:(rows,render,empty)=>rows.length
      ?el('ul',{},...rows.map(row=>el('li',{},render(row)))):el('p',{},empty)};
  const find=(panel,label)=>[...panel.querySelectorAll('button')].find(button=>button.textContent===label);
  const submit=form=>form.dispatchEvent(new window.Event('submit',{cancelable:true}));
  const type=(input,text)=>{input.value=text;input.dispatchEvent(new window.Event('input',{bubbles:true}));};
  return {ui,window,document,find,submit,type};
}

function memberFixture({role='member',api,post}={}) {
  const calls=[], leaves=[];
  const f=uiFixture({
    api:async(path,options)=>{
      calls.push([path,options]);
      const override=await api?.(path,options);
      if(override!==undefined) return override;
      if(path===base) return {role,members:[owner,me]};
      if(path===base+'/announcements') return {announcements:[]};
      if(path===base+'/invites') return {invites:[]};
      throw Error('Unexpected read: '+path);
    },
    post:async(path,payload)=>{calls.push([path,payload]);return post?.(path,payload);},
  });
  const view=createManagedMemberPanel(f.ui,{userId:role==='owner'?'owner':'me',roomId,
    active:()=>true,onLeave:id=>{leaves.push(id);view.panel.hidden=true;}});
  f.document.body.append(view.panel);
  view.panel.hidden=false;
  return {...f,...view,calls,leaves,findButton:label=>f.find(view.panel,label)};
}

for(const action of ['accept','decline']){
  test('confirmed invitation '+action+' is not undone by a stale refresh',async()=>{
    const writes=[],opens=[];
    const f=uiFixture({api:async(path,options)=>{
      if(!options) return {invites:[invitation]};
      writes.push([path,options]);
      return {invite:{...invitation,status:action==='accept'?'accepted':'declined'}};
    }});
    const view=createGroupInvites(f.ui,{userId:'me',active:()=>true,openRoom:async id=>{
      opens.push(id);
      if(action==='accept') throw Error('Temporary view failure');
    }});
    f.document.body.append(view.toggle,view.panel);
    await view.refresh();
    assert.equal(view.toggle.getAttribute('aria-description'),'1 个待确认群聊邀请');
    view.toggle.click();
    await settle();
    assert.match(view.panel.textContent,/加入后可以查看群聊历史/);
    f.find(view.panel,action==='accept'?'接受群聊邀请':'拒绝群聊邀请').click();
    await settle();
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0],[base+'/invites/i-1',{method:'PATCH',data:{action}}]);
    assert.equal(view.toggle.hasAttribute('aria-description'),false);
    assert.equal(f.find(view.panel,'接受群聊邀请'),undefined);
    assert.deepEqual(opens,action==='accept'?[roomId]:[]);
    assert.match(view.panel.textContent,action==='accept'?/已加入群聊，但未能打开/:/已拒绝群聊邀请/);
    view.panel.dispatchEvent(new f.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(f.document.activeElement,view.toggle);
    assert.equal(view.panel.hidden,true);
  });
}

test('late invitation confirmation keeps a newer conversation selected',async()=>{
  const answer=Promise.withResolvers();
  const opens=[], updates=[];
  let navigation=1;
  const f=uiFixture({api:async(path,options)=>options?answer.promise:{invites:[invitation]}});
  const view=createGroupInvites(f.ui,{userId:'me',active:()=>true,readNavigation:()=>navigation,
    openRoom:id=>{opens.push(id);return true;},refreshRooms:()=>updates.push('refresh')});
  f.document.body.append(view.toggle,view.panel);
  view.toggle.click();
  await settle();
  f.find(view.panel,'接受群聊邀请').click();
  navigation++;
  answer.resolve({invite:{...invitation,status:'accepted'}});
  await settle();
  assert.deepEqual(opens,[]);
  assert.deepEqual(updates,['refresh']);
  assert.equal(view.panel.hidden,false);
  assert.match(view.panel.textContent,/已加入群聊/);
  assert.equal(f.find(view.panel,'接受群聊邀请'),undefined);
});

test('member may cancel leaving and only a matching receipt removes the room',async()=>{
  let response={roomId:'another room',userId:'me'};
  const f=memberFixture({post:async()=>response});
  await f.open();
  assert.equal(f.findButton('发布公告'),undefined);
  assert.equal(f.findButton('移出群聊'),undefined);
  assert.equal(f.calls.some(([path])=>path===base+'/invites'),false);
  f.findButton('退出群聊').click();
  const cancel=f.findButton('取消');
  assert.equal(f.document.activeElement,cancel);
  cancel.click();
  assert.equal(f.document.activeElement,f.findButton('退出群聊'));
  assert.equal(f.calls.some(([path])=>path===base+'/leave'),false);
  f.findButton('退出群聊').click();
  f.findButton('确认退出').click();
  await settle();
  assert.deepEqual(f.leaves,[]);
  assert.match(f.panel.textContent,/未确认退出群聊/);
  response={roomId,userId:'me'};
  f.findButton('确认退出').click();
  await settle();
  assert.deepEqual(f.leaves,[roomId]);
  assert.equal(f.panel.hidden,true);
});

test('owner role refresh removes a stale transfer confirmation and preserves the new role',async()=>{
  let snapshot={role:'owner',members:[owner,me]};
  const f=memberFixture({role:'owner',api:async path=>path===base?snapshot:undefined});
  await f.open();
  assert.equal(f.findButton('退出群聊'),undefined);
  f.findButton('转让群主').click();
  assert.ok(f.findButton('确认转让'));
  snapshot={role:'member',members:[member('owner','member'),member('me','owner')]};
  await f.refresh();
  assert.equal(f.findButton('确认转让'),undefined);
  assert.equal(f.findButton('发布公告'),undefined);
  assert.match(f.panel.textContent,/你的角色：成员/);
  assert.equal(f.calls.some(([,options])=>options?.method==='PATCH'),false);
});

test('group announcement receipt clears only the sent draft, not newer typing',async()=>{
  const first=Promise.withResolvers();
  let attempt=0;
  const f=memberFixture({role:'owner',post:async(path,{text})=>{
    assert.equal(path,base+'/announcements');
    if(++attempt===1) return first.promise;
    return {announcement:{id:'news:second',authorId:'owner',text}};
  }});
  await f.open();
  const editor=()=>f.panel.querySelector('textarea');
  f.type(editor(),'第一条公告');
  f.submit(editor().form);
  f.type(editor(),'后续草稿');
  first.resolve({announcement:{id:'news:first',authorId:'owner',text:'第一条公告'}});
  await settle();
  assert.equal(editor().value,'后续草稿');
  f.submit(editor().form);
  await settle();
  assert.equal(editor().value,'');
  assert.deepEqual(f.calls.filter(([path,payload])=>path===base+'/announcements'&&payload),[
    [base+'/announcements',{text:'第一条公告'}],[base+'/announcements',{text:'后续草稿'}],
  ]);
});

test('a partial group snapshot never replaces the last roster and can be retried',async()=>{
  let snapshot={role:'member',members:[owner,me]};
  const f=memberFixture({api:async path=>path===base?snapshot:undefined});
  await f.open();
  snapshot={role:'member',members:null};
  await f.refresh();
  assert.match(f.panel.textContent,/群主示例/);
  assert.match(f.panel.textContent,/群聊信息未刷新/);
  assert.equal(f.findButton('重试加载').hidden,false);
  snapshot={role:'member',members:[owner,me,member('ella','member','新成员示例')]};
  f.findButton('重试加载').click();
  await settle();
  assert.match(f.panel.textContent,/新成员示例/);
  assert.doesNotMatch(f.panel.textContent,/群聊信息未刷新/);
  assert.equal(f.findButton('重试加载').hidden,true);
});

test('an acknowledged removal clears its confirmation even if the list has not caught up',async()=>{
  let writes=0;
  const f=memberFixture({role:'owner',api:async(path,options)=>{
    if(options?.method!=='PATCH') return undefined;
    assert.equal(path,base+'/members/me');
    assert.deepEqual(options.data,{action:'remove'});
    writes++;
    return {roomId,userId:'me'};
  }});
  await f.open();
  f.findButton('移出群聊').click();
  f.findButton('确认移出').click();
  await settle();
  assert.equal(writes,1);
  assert.equal(f.findButton('确认移出'),undefined);
  assert.match(f.panel.textContent,/已更新群成员/);
});
