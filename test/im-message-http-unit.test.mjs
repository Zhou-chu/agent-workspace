import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as http from '../server/index.mjs';

const actor={id:'alice',kind:'human'};
const roomId='study';
function run(kind, {store={},input={},calls=[],query='',realtime=true,authorization}={}){
  return http.handleMessageRequest({
    req:{headers:{authorization}},res:{},route:{kind,roomId},actor,store,
    url:new URL('http://localhost/'+query),
    realtime:realtime?{
      notifyRoom:(...args)=>calls.push(['message',...args]),
      notifyRoomRead:(...args)=>calls.push(['read',...args]),
    }:null,
    body:()=>kind==='list'?assert.fail('history read requested a body'):input,
    json:(_res,status,payload)=>({status,payload}),
  });
}

test('dispatch recognizes only supported methods and keeps legacy history and sending',()=>{
  const match=(method,tail,modern)=>http.matchMessageRequest(method,'/api/rooms/study/'+tail,modern);
  assert.deepEqual(match('GET','messages',false),{kind:'list',roomId});
  assert.deepEqual(match('POST','messages',false),{kind:'send',roomId});
  assert.deepEqual(match('POST','read',true),{kind:'read',roomId});
  assert.equal(match('POST','read',false),null);
  assert.equal(match('GET','read',true),null);
  assert.equal(match('HEAD','messages',true),null);
  assert.equal(match('GET','messages/m1/attachment',true),null);
});

test('message history forwards pagination and thread scope without notifying',async()=>{
  const calls=[];
  const page={messages:[{id:'m1'}],nextCursor:'4',hasMore:false};
  const store={listMessages(a,id,options){
    assert.deepEqual([a,id,options],[actor,roomId,{after:'3',limit:'20',thread:'root',consumer:null}]);
    return page;
  }};
  assert.deepEqual(await run('list',{store,calls,query:'?after=3&limit=20&thread=root'}),{status:200,payload:page});
  assert.deepEqual(calls,[]);
});

test('message creation returns its receipt after a successful write',async()=>{
  const calls=[];
  const input={body:'Hello',clientRequestId:'send-1'};
  const message={id:'m2',body:'Hello'};
  const store={send(a,id,value){assert.deepEqual([a,id,value],[actor,roomId,input]);return message;}};
  const expected={status:201,payload:{message}};
  assert.deepEqual(await run('send',{store,input,calls}),expected);
  assert.deepEqual(await run('send',{store,input,calls,realtime:false}),expected);
  const rejected={send(){throw new Error('No receipt');}};
  await assert.rejects(run('send',{store:rejected,input,calls}),/No receipt/);
  assert.deepEqual(calls,[['message',roomId]]);
});

test('read receipts notify only for an advanced cursor and keep internal state out of replies',async()=>{
  const calls=[];
  let advanced=true;
  const store={contacts:{markRead(a,id,cursor){
    assert.deepEqual([a,id,cursor],[actor,roomId,'9']);
    return {roomId,cursor,advanced};
  }}};
  const args={store,input:{cursor:'9'},calls};
  const expected={status:200,payload:{roomId,cursor:'9'}};
  assert.deepEqual(await run('read',args),expected);
  advanced=false;
  assert.deepEqual(await run('read',args),expected);
  await assert.rejects(run('read',{authorization:'Bearer example'}),{status:403});
  assert.deepEqual(calls,[['read','alice',roomId]]);
});
