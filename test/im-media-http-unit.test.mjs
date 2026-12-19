import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as http from '../server/index.mjs';

const actor={id:'alice',kind:'human'};
const roomId='study', messageId='m1';
const root='/api/rooms/study/';

function run(route,attachments,{calls=[],identity=actor,input={}}={}){
  const req={headers:{}};
  const res={
    writeHead:(...args)=>calls.push(['headers',...args]),
    end:bytes=>calls.push(['end',bytes]),
  };
  return http.handleMediaRequest({req,res,route,actor:identity,attachments,
    realtime:{notifyRoom:id=>calls.push(['notify',id])},body:()=>input,
    json:(_res,status,payload)=>({status,payload}),publicSecurity:{'Cache-Control':'no-store'},
  });
}

test('attachment dispatch preserves modern-only routes and supported methods',()=>{
  const match=(method,path,modern=true)=>http.matchMediaRequest(method,root+path,modern);
  assert.deepEqual(match('POST','attachments'),{kind:'upload',roomId});
  assert.deepEqual(match('GET','messages/m1/attachment'),{kind:'download',roomId,messageId,head:false});
  assert.deepEqual(match('HEAD','messages/m1/attachment'),{kind:'download',roomId,messageId,head:true});
  assert.deepEqual(match('POST','messages/m1/retract'),{kind:'retract',roomId,messageId});
  for(const [method,path,modern] of [
    ['GET','attachments'],['POST','attachments',false],['POST','messages/m1/attachment'],
    ['GET','messages/m1/retract'],['HEAD','messages/m1/attachment',false],
  ]) assert.equal(match(method,path,modern),null);
});

test('upload notifies only when persistence returns a message',async()=>{
  const calls=[], route={kind:'upload',roomId}, message={id:messageId};
  const attachments={async send(a,id,req){
    assert.deepEqual([a,id,req.headers],[actor,roomId,{}]);
    calls.push(['stored']);
    return message;
  }};
  assert.deepEqual(await run(route,attachments,{calls}),{status:201,payload:{message}});
  await assert.rejects(run(route,{send(){throw new Error('Storage unavailable');}},{calls}),/Storage unavailable/);
  assert.deepEqual(calls,[['stored'],['notify',roomId]]);
});

test('retraction validates input and notifies after the receipt',async()=>{
  const calls=[], route={kind:'retract',roomId,messageId}, message={id:messageId,retracted:true};
  const attachments={async retract(...args){
    assert.deepEqual(args,[actor,roomId,messageId]);
    calls.push(['retracted']);
    return message;
  }};
  await assert.rejects(run(route,attachments,{calls,input:{unexpected:true}}),{status:400});
  assert.deepEqual(await run(route,attachments,{calls}),{status:200,payload:{message}});
  assert.deepEqual(calls,[['retracted'],['notify',roomId]]);
});

test('GET and HEAD keep consistent media headers, with no HEAD response body',async()=>{
  const bytes=Buffer.from('note');
  const attachments={async get(...args){
    assert.deepEqual(args,[actor,roomId,messageId]);
    return {attachment:{kind:'file',mime:'text/plain',name:'note.txt'},bytes};
  }};
  const route={kind:'download',roomId,messageId};
  const get=[],head=[];
  await run({...route,head:false},attachments,{calls:get});
  await run({...route,head:true},attachments,{calls:head});
  assert.deepEqual(get[0],head[0]);
  assert.equal(get[0][1],200);
  assert.equal(get[0][2]['Content-Type'],'text/plain');
  assert.equal(get[0][2]['Content-Length'],bytes.length);
  assert.equal(get[0][2]['Cache-Control'],'no-store');
  assert.match(get[0][2]['Content-Disposition'],/^attachment;/);
  assert.deepEqual(get[1],['end',bytes]);
  assert.deepEqual(head[1],['end',undefined]);
});
