import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createWorkspaceServer} from '../../server/index.mjs';
import {openWorkspace} from '../../server/workspace.mjs';
import {createImRealtime} from '../../server/im-realtime.mjs';
import {validate} from '../index.mjs';

test('actual human task and decision lifecycle conforms to shared contracts',{timeout:7000},async t=>{
  const store=openWorkspace(':memory:','Owner');
  const token=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:token,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  async function call(path,method,body,code,responseSchema,requestSchema){
    if(requestSchema) assert.equal(validate(requestSchema,body).valid,true);
    const res=await fetch(origin+path,{method,headers:{Origin:origin,Cookie:cookie,...(body===undefined?{}:{'Content-Type':'application/json'})},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,code,JSON.stringify(data));
    const result=validate(responseSchema,data);assert.equal(result.valid,true,JSON.stringify(result.errors));
    return data;
  }
  const members=await call('/api/rooms/general/members','GET',undefined,200,'RoomMembers');
  assert.deepEqual(members.members,[(await login.json()).user]);
  const anonymous=await fetch(origin+'/api/rooms/general/members');
  assert.equal(anonymous.status,401);
  assert.equal(validate('Error',await anonymous.json()).valid,true);
  const {task}=await call('/api/tasks','POST',{roomId:'general',title:'Review study notes',description:'Read the draft'},201,'TaskReceipt','TaskCreate');
  assert.equal(task.version,1);
  assert.equal(task.status,'open');
  assert.deepEqual((await call('/api/tasks','GET',undefined,200,'TaskList')).tasks,[task]);
  const {task:active}=await call('/api/tasks/'+task.id,'PATCH',{status:'in_progress',expectedVersion:task.version},200,'TaskReceipt','TaskUpdate');
  assert.equal(active.version,2);
  assert.equal(active.status,'in_progress');
  const artifacts='/api/tasks/'+task.id+'/artifacts';
  assert.deepEqual(await call(artifacts,'GET',undefined,200,'ArtifactList'),{artifacts:[]});
  const report={clientRequestId:'report-1',name:'阅读记录.md',kind:'markdown',text:'# 阅读记录\n周末完成初稿。'};
  const posted=await call(artifacts,'POST',report,201,'ArtifactReceipt','ArtifactCreate');
  const {artifact}=posted;
  assert.equal(artifact.taskId,task.id);
  assert.equal(artifact.bytes,Buffer.byteLength(report.text,'utf8'));
  assert.deepEqual(await call(artifacts,'POST',report,201,'ArtifactReceipt','ArtifactCreate'),posted);
  assert.deepEqual(await call(artifacts,'GET',undefined,200,'ArtifactList'),{artifacts:[artifact]});
  for(const method of ['GET','HEAD']){
    const download=await fetch(origin+artifacts+'/'+artifact.id,{method,headers:{Cookie:cookie}});
    assert.equal(download.status,200);
    assert.equal(download.headers.get('content-type'),'text/plain; charset=utf-8');
    assert.equal(download.headers.get('content-length'),String(artifact.bytes));
    assert.ok(download.headers.get('content-disposition').includes(encodeURIComponent(report.name)));
    assert.equal(await download.text(),method==='GET'?report.text:'');
  }
  const {decision}=await call('/api/decisions','POST',{roomId:'general',question:'Which outline?',options:['A','B'],taskRef:task.id},201,'DecisionReceipt','DecisionCreate');
  assert.equal(decision.status,'pending');
  assert.equal(decision.taskRef,task.id);
  assert.deepEqual((await call('/api/decisions','GET',undefined,200,'DecisionList')).decisions,[decision]);
  const {decision:resolved}=await call('/api/decisions/'+decision.id+'/resolve','POST',{response:'A'},200,'DecisionReceipt','DecisionResolve');
  assert.equal(resolved.status,'resolved');
  assert.equal(resolved.response,'A');
  assert.deepEqual((await call('/api/decisions','GET',undefined,200,'DecisionList')).decisions,[resolved]);
});

test('actual agent identity can be created, listed and disabled without echoing the credential',{timeout:7000},async t=>{
  const store=openWorkspace(':memory:','Owner');
  const ownerKey=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:ownerKey,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const req=(path,key,body)=>fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{
    Origin:origin,...(key?{Authorization:'Bearer '+key}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})
  },body:body===undefined?undefined:JSON.stringify(body)});
  async function call(path,key,body,status,schema){
    const res=await req(path,key,body);assert.equal(res.status,status);
    const data=await res.json();assert.equal(validate(schema,data).valid,true,schema);
    return data;
  }
  const route='/api/agents';
  assert.deepEqual(await call(route,ownerKey,undefined,200,'AgentIdentityList'),{agents:[]});
  await call(route,null,undefined,401,'Error');
  await call(route,ownerKey,{name:'   '},400,'Error');
  const {agent,token}=await call(route,ownerKey,{name:' 本地助手 '},201,'AgentRegistration');
  assert.equal(agent.name,'本地助手');
  assert.equal(agent.ownerId,'owner');
  assert.equal(agent.enabled,true);
  assert.deepEqual(await call(route,ownerKey,undefined,200,'AgentIdentityList'),{agents:[agent]});
  assert.deepEqual(await call(route,token,undefined,200,'AgentIdentityList'),{agents:[]});
  await call(route,token,{name:'Second agent'},403,'Error');
  const workspace='/api/rooms';
  const {room}=await call(workspace,ownerKey,{name:'  阅读小组  '},201,'RoomReceipt');
  assert.equal(room.name,'阅读小组');
  await call(workspace,ownerKey,{name:'  '},400,'Error');
  await call(workspace,token,{name:'No owner permission'},403,'Error');
  assert.equal((await call(workspace,ownerKey,undefined,200,'Rooms')).rooms.some(row=>row.id===room.id),true);
  const members=workspace+'/'+room.id+'/members';
  const collaborator=await req('/api/humans',ownerKey,{name:'Reader'});
  assert.equal(collaborator.status,201);
  const {human}=await collaborator.json();
  for(const identity of [{agentId:agent.id},{humanId:human.id}]){
    assert.equal(validate('WorkspaceMemberChange',{...identity,member:true}).valid,true);
    assert.deepEqual(await call(members,ownerKey,{...identity,member:true},200,'WorkspaceMemberReceipt'),{...identity,roomId:room.id,member:true});
  }
  assert.equal((await call(workspace,token,undefined,200,'Rooms')).rooms.some(row=>row.id===room.id),true);
  assert.deepEqual((await call(members,ownerKey,undefined,200,'RoomMembers')).members.map(row=>row.id).sort(),[agent.id,human.id,'owner'].sort());
  await call(members,token,{agentId:agent.id,member:false},403,'Error');
  assert.deepEqual(await call(members,ownerKey,{agentId:agent.id,member:false},200,'WorkspaceMemberReceipt'),{agentId:agent.id,roomId:room.id,member:false});
  assert.equal((await call(workspace,token,undefined,200,'Rooms')).rooms.some(row=>row.id===room.id),false);
  await call(members,token,undefined,404,'Error');
  const enabled=route+'/'+agent.id+'/enabled';
  await call(enabled,ownerKey,{enabled:'false'},400,'Error');
  await call(enabled,token,{enabled:false},403,'Error');
  assert.deepEqual(await call(enabled,ownerKey,{enabled:false},200,'AgentIdentityReceipt'),{agent:{...agent,enabled:false}});
  await call(route,token,undefined,401,'Error');
  assert.deepEqual(await call(route,ownerKey,undefined,200,'AgentIdentityList'),{agents:[{...agent,enabled:false}]});
});

test('actual reminder inbox distinguishes ordinary history from a retractable mention',{timeout:7000},async t=>{
  const store=openWorkspace(':memory:','Owner');
  const ownerKey=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:ownerKey,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function call(path,key,body,expected,schema){
    const res=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{
      Origin:origin,...(key?{Authorization:'Bearer '+key}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})
    },body:body===undefined?undefined:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,expected,JSON.stringify(data));
    const result=validate(schema,data);
    assert.equal(result.valid,true,JSON.stringify(result.errors));
    return data;
  }
  const {agent,token}=await call('/api/agents',ownerKey,{name:'Reading helper'},201,'AgentRegistration');
  const {room}=await call('/api/rooms',ownerKey,{name:'Reading group'},201,'RoomReceipt');
  const base='/api/rooms/'+room.id;
  await call(base+'/members',ownerKey,{agentId:agent.id,member:true},200,'WorkspaceMemberReceipt');
  const inbox='/api/reminders';
  await call(inbox,null,undefined,401,'Error');
  const ordinary={clientRequestId:'ordinary-1',body:'Reading list posted',mentions:[]};
  const {message:note}=await call(base+'/messages',ownerKey,ordinary,201,'MessageReceipt');
  const history=await call(base+'/messages',token,undefined,200,'MessagePage');
  assert.deepEqual(history.messages,[note]);
  assert.deepEqual(await call(inbox,token,undefined,200,'ReminderList'),{reminders:[]});
  const request={clientRequestId:'mention-1',body:'Please read page one',mentions:[agent.id]};
  const {message}=await call(base+'/messages',ownerKey,request,201,'MessageReceipt');
  assert.deepEqual(await call(base+'/messages',ownerKey,request,201,'MessageReceipt'),{message});
  const {reminders:[reminder,...extra]}=await call(inbox,token,undefined,200,'ReminderList');
  assert.equal(extra.length,0);
  assert.equal(reminder.status,'pending');
  assert.deepEqual(reminder.message,message);
  assert.deepEqual(await call(inbox,ownerKey,undefined,200,'ReminderList'),{reminders:[]});
  const {message:retracted}=await call(base+'/messages/'+message.id+'/retract',ownerKey,{},200,'MessageReceipt');
  assert.ok(retracted.retractedAt);
  assert.equal(retracted.body,'');
  assert.deepEqual(await call(inbox,token,undefined,200,'ReminderList'),{
    reminders:[{...reminder,message:retracted,status:'cancelled'}]
  });
  await call(base+'/members',ownerKey,{agentId:agent.id,member:false},200,'WorkspaceMemberReceipt');
  assert.deepEqual(await call(inbox,token,undefined,200,'ReminderList'),{reminders:[]});
});

test('actual host inventory exposes status only to its human owner',{timeout:7000},async t=>{
  let clock=Date.parse('2026-12-13T00:00:00.000Z');
  const store=openWorkspace(':memory:','Owner',{clock:()=>clock});
  const ownerKey=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:ownerKey,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const agent=store.createAgent(store.owner,{name:'Reader'});
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:ownerKey})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const list=(headers={})=>fetch(origin+'/api/hosts',{headers});
  for(const [key,code] of [[null,401],[agent.token,403]]){
    const res=await list(key?{Authorization:'Bearer '+key}:{});assert.equal(res.status,code);
    assert.equal(validate('Error',await res.json()).valid,true);
  }
  assert.deepEqual(await (await list({Cookie:cookie})).json(),{hosts:[]});
  async function hostMutation(path,input,requestSchema,status,responseSchema) {
    assert.equal(validate(requestSchema,input).valid,true);
    const response=await fetch(origin+path,{method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(input)});
    assert.equal(response.status,status);
    const result=await response.json();
    assert.equal(validate(responseSchema,result).valid,true);
    return result;
  }
  const {host:first}=await hostMutation('/api/hosts',{name:'First'},'HostRegister',201,'HostRegistrationReceipt');
  clock+=1000;
  const {host:second,token}=await hostMutation('/api/hosts',{name:'Second'},'HostRegister',201,'HostRegistrationReceipt');
  const heartbeat=(body,credential=token)=>fetch(origin+'/api/host/heartbeat',{method:'POST',headers:{
    Authorization:'Bearer '+credential,'Content-Type':'application/json'
  },body:JSON.stringify(body)});
  const anonymous=await heartbeat({},'');
  assert.equal(anonymous.status,401);
  assert.equal(validate('Error',await anonymous.json()).valid,true);
  const beat=await heartbeat({});
  assert.equal(beat.status,200);
  const beatResult=await beat.json();
  assert.deepEqual(Object.keys(beatResult),['host']);
  assert.equal(validate('HostList',{hosts:[beatResult.host]}).valid,true);
  assert.deepEqual(beatResult.host,{...second,status:'online',lastSeenAt:new Date(clock).toISOString()});
  const res=await list({Cookie:cookie});
  assert.equal(res.status,200);
  const data=await res.json();
  assert.equal(validate('HostList',data).valid,true);
  assert.deepEqual(data.hosts.map(h=>[h.id,h.status]),[[second.id,'online'],[first.id,'never_seen']]);
  assert.equal(data.hosts[0].lastSeenAt,new Date(clock).toISOString());
  assert.equal(data.hosts[1].lastSeenAt,null);
  const revoke='/api/hosts/'+second.id+'/revoke';
  const revoked=await hostMutation(revoke,{},'HostRevoke',200,'HostRevocationReceipt');
  assert.equal(revoked.host.id,second.id);
  assert.equal(revoked.host.status,'revoked');
  assert.equal((await heartbeat({})).status,401);
  assert.deepEqual(await hostMutation(revoke,{},'HostRevoke',200,'HostRevocationReceipt'),revoked);
  const after=await (await list({Cookie:cookie})).json();
  assert.equal(validate('HostList',after).valid,true);
  assert.deepEqual(after.hosts,[revoked.host,first]);
});

test('actual status report can be requested, claimed, acknowledged and read',{timeout:7000},async t=>{
  let time=Date.parse('2026-12-13T00:00:00.000Z');
  const store=openWorkspace(':memory:','Owner',{clock:()=>time});
  const ownerKey=randomBytes(32).toString('hex');
  const server=createWorkspaceServer({store,ownerToken:ownerKey,webDir:null,imObjects:{},createRealtime:createImRealtime});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.stopImRealtime();await new Promise(resolve=>server.close(resolve));store.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:ownerKey})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const {host,token}=store.hosts.register(store.owner,{name:'Synthetic test host'});
  const path='/api/hosts/'+host.id+'/status-checks';
  const read=(p=path,headers={Cookie:cookie})=>fetch(origin+p,{headers});
  const decode=async(response,code,schema)=>{
    assert.equal(response.status,code);
    const json=await response.json();
    assert.equal(validate(schema,json).valid,true);
    return json;
  };
  assert.deepEqual(await decode(await read(),200,'HostCheckHistory'),{checks:[]});
  await decode(await read(path,{}),401,'Error');
  const agent=store.createAgent(store.owner,{name:'Agent'});
  await decode(await read(path,{Authorization:'Bearer '+agent.token}),403,'Error');
  await decode(await read('/api/hosts/missing/status-checks'),404,'Error');
  const queue=(clientRequestId)=>fetch(origin+path,{method:'POST',
    headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({clientRequestId})});
  await decode(await queue('before-heartbeat'),409,'Error');
  const devicePost=(route,body)=>fetch(origin+'/api/host/'+route,{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await devicePost('heartbeat',{})).status,200);
  const poll=async requestId=>{
    const res=await devicePost('status-checks/claim',{requestId});
    assert.equal(res.status,200);
    const json=await res.json();
    assert.deepEqual(Object.keys(json),['check']);
    return json.check;
  };
  assert.equal(await poll('empty'),null);
  const {check:first}=await decode(await queue('first'),201,'HostCheckReceipt');
  assert.equal(first.status,'pending');
  assert.deepEqual(await decode(await queue('first'),201,'HostCheckReceipt'),{check:first});
  const claim=await poll('claim');
  assert.equal(claim.id,first.id);
  assert.equal(claim.action,'report_status');
  assert.equal(claim.status,'claimed');
  assert.equal(claim.result,null);
  assert.equal(typeof claim.receiptId,'string');
  assert.deepEqual(await poll('claim'),claim);
  assert.equal(await poll('other-poll'),null);
  const result={platform:'linux',connectorVersion:'1.2.3'};
  const ack=()=>devicePost('status-checks/'+first.id+'/ack',{receiptId:claim.receiptId,result});
  const completed=await decode(await ack(),200,'HostCheckReceipt');
  assert.deepEqual(completed,{check:{...first,status:'completed',result}});
  assert.deepEqual(await decode(await ack(),200,'HostCheckReceipt'),completed);
  time+=1000;
  assert.deepEqual((await decode(await queue('first'),201,'HostCheckReceipt')).check.result,result);
  const {check:second}=await decode(await queue('second'),201,'HostCheckReceipt');
  const {checks}=await decode(await read(),200,'HostCheckHistory');
  assert.deepEqual(checks.map(({id,status,result})=>({id,status,result})),[
    {id:second.id,status:'pending',result:null},{id:first.id,status:'completed',result},
  ]);
  assert.ok(checks.every(check=>check.hostId===host.id&&!Object.hasOwn(check,'receiptId')));
  assert.deepEqual(await decode(await read(),200,'HostCheckHistory'),{checks});
});
