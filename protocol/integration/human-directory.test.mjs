import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createWorkspaceServer} from '../../server/index.mjs';
import {openWorkspace} from '../../server/workspace.mjs';
import {createImRealtime} from '../../server/im-realtime.mjs';
import {validate} from '../index.mjs';

test('actual human session, contacts and group responses conform to protocol',{timeout:7000},async t=>{
  const store=openWorkspace(':memory:','Owner');
  const ownerToken=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function call(path,method,cookie,body,code,schema){
    const response=await fetch(origin+path,{method,headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},body:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,code,JSON.stringify(data));
    const result=validate(schema,data);assert.equal(result.valid,true,JSON.stringify(result.errors));
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const {cookie:owner}=await call('/api/login','POST',null,{token:ownerToken},200,'Session');
  const {data:provision}=await call('/api/humans','POST',owner,{name:'Alice'},201,'HumanProvision');
  const {cookie:alice}=await call('/api/login','POST',null,{token:provision.token},200,'Session');
  await call('/api/session','GET',alice,undefined,200,'Session');
  await call('/api/contacts/search?q=Alice','GET',owner,undefined,200,'People');
  await call('/api/contacts','GET',owner,undefined,200,'ContactList');
  await call('/api/contacts/request','POST',owner,{humanId:provision.human.id},200,'PersonReceipt');
  await call('/api/contacts/accept','POST',alice,{humanId:'owner'},200,'PersonReceipt');
  await call('/api/direct','POST',owner,{humanId:provision.human.id},200,'RoomReceipt');
  const {data:{room}}=await call('/api/im/groups','POST',owner,{name:'Demo group'},201,'RoomReceipt');
  const base='/api/im/groups/'+room.id;
  await call(base,'GET',owner,undefined,200,'GroupDetail');
  const {data:{invite}}=await call(base+'/invites','POST',owner,{userId:provision.human.id},201,'GroupInviteReceipt');
  await call(base+'/invites','GET',owner,undefined,200,'GroupInvites');
  await call('/api/im/group-invites','GET',alice,undefined,200,'GroupInvites');
  await call(base+'/invites/'+invite.id,'PATCH',alice,{action:'accept'},200,'GroupInviteReceipt');
  await call('/api/rooms','GET',alice,undefined,200,'Rooms');
  await call(base+'/announcements','POST',owner,{text:'Welcome'},201,'AnnouncementReceipt');
  await call(base+'/announcements','GET',alice,undefined,200,'Announcements');
  await call(base+'/members/'+provision.human.id,'PATCH',owner,{action:'promote'},200,'GroupMemberReceipt');
  await call(base+'/leave','POST',alice,{},200,'GroupMemberReceipt');
  await call('/api/logout','POST',alice,{},200,'Ok');
});
