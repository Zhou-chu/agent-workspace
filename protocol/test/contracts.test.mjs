import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const fixture=async name=>JSON.parse(await readFile(new URL(name,root),'utf8'));

test('message and event contracts accept real response shapes and reject incompatible shapes',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  for(const [schema,value] of Object.entries(examples)) assert.equal(validate(schema,value).valid,true,schema);
  assert.equal(validate('MessagePage',{...examples.MessagePage,nextCursor:12}).valid,false);
  assert.equal(validate('MessagePage',{...examples.MessagePage,messages:[{...examples.MessagePage.messages[0],authorKind:'bot'}]}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'room.changed'}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'message.created',roomId:'general'}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'read.changed',roomId:'general'}).valid,true);
  assert.equal(validate('MessageSend',{clientRequestId:'abc',body:'hello'}).valid,true);
  assert.equal(validate('MessageSend',{clientRequestId:'abc',body:23}).valid,false);
  assert.equal(validate('Error',{error:'Session required'}).valid,true);
  assert.equal(validate('Error',{message:'Session required'}).valid,false);
});
test('OpenAPI references shared schemas for the first independently verified slice',async()=>{
  const api=await fixture('openapi.json');
  const base='/api/rooms/{roomId}/messages';
  assert.equal(api.openapi,'3.1.0');
  assert.equal(api.paths[base].get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/MessagePage');
  assert.equal(api.paths[base].post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/MessageSend');
  assert.equal(api.paths[base].post.responses['201'].content['application/json'].schema.$ref,'./schemas.json#/$defs/MessageReceipt');
});
test('human session and contact/group contracts share real fields',async()=>{
  const {validate}=await import('../index.mjs');
  assert.equal(validate('ContactList',{friends:[{id:'u',name:'Alice'}],incoming:[],outgoing:[]}).valid,true);
  assert.equal(validate('ContactList',{friends:[],incoming:[]}).valid,false);
  assert.equal(validate('GroupMemberAction',{action:'remove'}).valid,true);
  assert.equal(validate('GroupMemberAction',{action:'approve'}).valid,false);
  assert.equal(validate('GroupInviteAction',{action:'approve'}).valid,true);
  assert.equal(validate('GroupInviteAction',{action:'transfer'}).valid,false);
  const api=await fixture('openapi.json');
  for(const path of ['/api/login','/api/session','/api/contacts','/api/direct','/api/im/groups','/api/im/groups/{roomId}/invites/{inviteId}']) assert.ok(api.paths[path],path);
});
test('attachment contract describes raw bytes and explicit request headers',async()=>{
  const api=await fixture('openapi.json');
  const upload=api.paths['/api/rooms/{roomId}/attachments'].post;
  const headers=upload.parameters.filter(p=>p.in==='header');
  assert.deepEqual(headers.map(p=>p.name).sort(),['X-AgentChat-File-Name','X-AgentChat-Media-Kind','X-AgentChat-Request-Id']);
  assert.ok(headers.every(p=>p.required));
  assert.equal(upload.requestBody.content['application/octet-stream'].schema.format,'binary');
  const download=api.paths['/api/rooms/{roomId}/messages/{messageId}/attachment'];
  assert.equal(download.get.responses['200'].content['application/octet-stream'].schema.format,'binary');
  assert.equal(download.head.responses['200'].content,undefined);
});

test('task and decision contracts retain status, version and ordinary decision choices',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  assert.equal(validate('TaskUpdate',{status:'in_progress',expectedVersion:1}).valid,true);
  assert.equal(validate('TaskUpdate',{status:'in_progress'}).valid,false);
  assert.equal(validate('TaskReceipt',{task:{...examples.TaskReceipt.task,version:0}}).valid,false);
  assert.equal(validate('DecisionCreate',{roomId:'general',question:'Which outline?',options:['A','B']}).valid,true);
  assert.equal(validate('DecisionCreate',{roomId:'general',question:'Which outline?',options:['A']}).valid,false);
  const api=await fixture('openapi.json');
  for(const path of ['/api/tasks','/api/tasks/{taskId}','/api/decisions','/api/decisions/{decisionId}/resolve']) assert.ok(api.paths[path],path);
});

test('room members use the shared Actor shape and include real membership state',async()=>{
  const {validate}=await import('../index.mjs');
  const fixtures=await fixture('fixtures.json');
  const api=await fixture('openapi.json');
  const members=api.paths['/api/rooms/{roomId}/members'].get;
  assert.equal(members.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/RoomMembers');
  assert.equal(validate('RoomMembers',fixtures.RoomMembers).valid,true);
  assert.equal(validate('RoomMembers',{members:[{...fixtures.Session.user,enabled:1}]}).valid,false);
  assert.equal(validate('RoomMembers',{members:[]}).valid,true);
});

test('task artifact metadata is distinct from the UTF-8 download',async()=>{
  const {validate}=await import('../index.mjs');
  const fixtures=await fixture('fixtures.json');
  const api=await fixture('openapi.json');
  const group=api.paths['/api/tasks/{taskId}/artifacts'];
  assert.equal(group.get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/ArtifactList');
  assert.equal(group.post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/ArtifactCreate');
  assert.equal(group.post.responses['201'].content['application/json'].schema.$ref,'./schemas.json#/$defs/ArtifactReceipt');
  const item=api.paths['/api/tasks/{taskId}/artifacts/{artifactId}'];
  assert.equal(item.get.responses['200'].content['text/plain'].schema.type,'string');
  assert.equal(item.head.responses['200'].content,undefined);
  assert.equal(validate('ArtifactList',{artifacts:[]}).valid,true);
  assert.equal(validate('ArtifactCreate',{...fixtures.ArtifactCreate,name:'a.md'}).valid,true);
  assert.equal(validate('ArtifactCreate',{...fixtures.ArtifactCreate,kind:'pdf'}).valid,false);
  assert.equal(validate('ArtifactReceipt',{artifact:{...fixtures.ArtifactReceipt.artifact,text:'Notes'}}).valid,false);
  assert.equal(validate('ArtifactReceipt',{artifact:{...fixtures.ArtifactReceipt.artifact,bytes:0}}).valid,false);
});

test('agent registration credentials never belong to list or enable receipts',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  const api=await fixture('openapi.json');
  const routes=api.paths['/api/agents'];
  assert.equal(routes.get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/AgentIdentityList');
  assert.equal(routes.post.responses['201'].content['application/json'].schema.$ref,'./schemas.json#/$defs/AgentRegistration');
  assert.equal(api.paths['/api/agents/{agentId}/enabled'].post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/AgentEnabled');
  const {agent,token}=examples.AgentRegistration;
  assert.equal(validate('AgentRegister',{name:'   '}).valid,false);
  assert.equal(validate('AgentEnabled',{enabled:'false'}).valid,false);
  assert.equal(validate('AgentIdentityList',{agents:[{...agent,token}]}).valid,false);
  assert.equal(validate('AgentIdentityReceipt',{agent,token}).valid,false);
  assert.equal(validate('AgentRegistration',{agent,token:'wrong-format'}).valid,false);
  assert.equal(validate('AgentIdentityReceipt',{agent:{...agent,kind:'human'}}).valid,false);
});

test('workspace room creation and membership remain distinct from managed group operations',async()=>{
  const {validate}=await import('../index.mjs');
  const api=await fixture('openapi.json');
  assert.equal(api.paths['/api/rooms'].post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/WorkspaceRoomCreate');
  assert.equal(api.paths['/api/rooms/{roomId}/members'].post.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/WorkspaceMemberReceipt');
  assert.equal(validate('WorkspaceRoomCreate',{name:'  '}).valid,false);
  assert.equal(validate('WorkspaceRoomCreate',{name:'x'.repeat(121)}).valid,false);
  assert.equal(validate('WorkspaceMemberChange',{humanId:'collaborator',member:true}).valid,true);
  assert.equal(validate('WorkspaceMemberChange',{agentId:'helper',member:false}).valid,true);
  assert.equal(validate('WorkspaceMemberChange',{agentId:'helper',humanId:'collaborator',member:true}).valid,false);
  assert.equal(validate('WorkspaceMemberChange',{agentId:'helper',member:'false'}).valid,false);
  assert.equal(validate('WorkspaceMemberReceipt',{roomId:'general',member:false}).valid,false);
});

test('reminder responses distinguish a pending mention, a notification, a cancelled source and a blocked context',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  const api=await fixture('openapi.json');
  assert.equal(api.paths['/api/reminders'].get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/ReminderList');
  const reminder=examples.ReminderList.reminders[0];
  for(const status of ['pending','notification','cancelled','blocked_no_execution_context']){
    assert.equal(validate('ReminderList',{reminders:[{...reminder,status}]}).valid,true,status);
  }
  assert.equal(validate('ReminderList',{reminders:[]}).valid,true);
  assert.equal(validate('ReminderList',{reminders:[{...reminder,status:'running'}]}).valid,false);
  assert.equal(validate('ReminderList',{reminders:[{...reminder,message:{id:'m1'}}]}).valid,false);
});

test('host inventory is read-only and never includes credentials',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  const api=await fixture('openapi.json');
  const route=api.paths['/api/hosts'];
  assert.deepEqual(Object.keys(route).sort(),['get','post']);
  assert.deepEqual(route.get.security,[{humanSession:[]}]);
  assert.ok(route.get.security.every(entry=>Object.keys(entry).every(key=>api.components.securitySchemes[key])));
  assert.equal(route.get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/HostList');
  const host=examples.HostList.hosts[0];
  assert.equal(validate('HostList',{hosts:[]}).valid,true);
  for(const status of ['never_seen','online','offline','revoked']) {
    assert.equal(validate('HostList',{hosts:[{...host,status}]}).valid,true,status);
  }
  assert.equal(validate('HostList',{hosts:[{...host,status:'running'}]}).valid,false);
  for(const key of ['token','token_hash','ownerId']) {
    assert.equal(validate('HostList',{hosts:[{...host,[key]:'internal'}]}).valid,false,key);
  }
});

test('owner status history includes only the fixed report shape and no claim receipt',async()=>{
  const {validate}=await import('../index.mjs');
  const api=await fixture('openapi.json');
  const examples=await fixture('fixtures.json');
  const route=api.paths['/api/hosts/{hostId}/status-checks'];
  assert.deepEqual(Object.keys(route.get.responses).sort(),['200','401','403','404']);
  assert.equal(route.get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/HostCheckHistory');
  const [completed]=examples.HostCheckHistory.checks;
  assert.equal(validate('HostCheckHistory',{checks:[completed]}).valid,true);
  for(const status of ['pending','claimed','uncertain','cancelled','expired']) {
    assert.equal(validate('HostCheckHistory',{checks:[{...completed,status,result:null}]}).valid,true,status);
  }
  assert.equal(validate('HostCheckHistory',{checks:[{...completed,result:null}]}).valid,false);
  assert.equal(validate('HostCheckHistory',{checks:[{...completed,status:'pending'}]}).valid,false);
  assert.equal(validate('HostCheckHistory',{checks:[{...completed,receiptId:'internal'}]}).valid,false);
  assert.equal(validate('HostCheckHistory',{checks:[{...completed,result:{...completed.result,profile:'local'}}]}).valid,false);
});

test('device provisioning receipts keep the one-time token out of revocation and inventory', async () => {
  const {validate}=await import('../index.mjs');
  const {HostRegister, HostRegistrationReceipt, HostRevocationReceipt}=await fixture('fixtures.json');
  assert.equal(validate('HostRegister', HostRegister).valid,true);
  assert.equal(validate('HostRegister', {name:'  '}).valid,false);
  assert.equal(validate('HostRevoke', {}).valid,true);
  assert.equal(validate('HostRegistrationReceipt',{host:HostRegistrationReceipt.host}).valid,false);
  assert.equal(validate('HostRegistrationReceipt',{...HostRegistrationReceipt,host:{...HostRegistrationReceipt.host,status:'online'}}).valid,false);
  assert.equal(validate('HostRevocationReceipt',HostRevocationReceipt).valid,true);
  assert.equal(validate('HostRevocationReceipt',{...HostRevocationReceipt,token:HostRegistrationReceipt.token}).valid,false);
  const api=await fixture('openapi.json');
  for(const [path,request,status,response] of [
    ['/api/hosts','HostRegister',201,'HostRegistrationReceipt'],
    ['/api/hosts/{hostId}/revoke','HostRevoke',200,'HostRevocationReceipt'],
  ]) {
    const post=api.paths[path].post;
    assert.deepEqual(post.security,[{humanSession:[]}]);
    assert.equal(post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/'+request);
    assert.equal(post.responses[status].content['application/json'].schema.$ref,'./schemas.json#/$defs/'+response);
  }
});

test('owner can request only a fixed device status report using a stable request ID',async()=>{
  const {validate}=await import('../index.mjs');
  const {HostCheckRequest, HostCheckReceipt}=await fixture('fixtures.json');
  assert.equal(validate('HostCheckRequest',HostCheckRequest).valid,true);
  for(const input of [{},{clientRequestId:'two words'},{...HostCheckRequest,action:'restart'}])
    assert.equal(validate('HostCheckRequest',input).valid,false);
  assert.equal(validate('HostCheckReceipt',HostCheckReceipt).valid,true);
  assert.equal(validate('HostCheckReceipt',{check:{...HostCheckReceipt.check,receiptId:'internal'}}).valid,false);
  const api=await fixture('openapi.json');
  const post=api.paths['/api/hosts/{hostId}/status-checks'].post;
  assert.deepEqual(post.security,[{humanSession:[]}]);
  assert.equal(post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/HostCheckRequest');
  assert.equal(post.responses['201'].content['application/json'].schema.$ref,'./schemas.json#/$defs/HostCheckReceipt');
  assert.deepEqual(Object.keys(post.responses).sort(),['201','400','401','403','404','409']);
});
