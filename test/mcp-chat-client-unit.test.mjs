import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createChatBridge,serveStdio} from '../connector/mcp-chat.mjs';

const origin='https://workspace.invalid';
const token='aw_agent_'+'a'.repeat(43);
const consumerId='review-session';
const now='2026-12-16T00:00:00.000Z';
const message={id:'m1',roomId:'planning',authorId:'alice',authorName:'Alice',authorKind:'human',
  body:'下次讨论资料',mentions:[],replyTo:null,taskRef:null,createdAt:now};
const json=(value,init)=>Response.json(value,init);
const fixture=(answer,config={})=>{
  const requests=[];
  const bridge=createChatBridge({baseUrl:origin,token,consumerId,...config,fetchImpl:async(url,options)=>{
    const request={url:new URL(url),options};
    requests.push(request);
    return answer(request,requests.length);
  }});
  return {requests,call:(name,args)=>bridge.call({name,arguments:args})};
};
const unpack=result=>JSON.parse(result.content[0].text);
const errorText=result=>{
  assert.equal(result.isError,true);
  return result.content[0].text;
};

test('MCP explicitly pages an empty thread without consuming unrelated history',async()=>{
  const {call,requests}=fixture(()=>json({messages:[],nextCursor:'12',hasMore:false}));
  assert.deepEqual(unpack(await call('chat_read',{roomId:'planning',after:'12',thread:'thread-1'})),
    {messages:[],nextCursor:'12',hasMore:false});
  const [{url,options}]=requests;
  assert.equal(url.origin,origin);
  assert.equal(url.pathname,'/api/rooms/planning/messages');
  assert.deepEqual(Object.fromEntries(url.searchParams),{consumer:consumerId,limit:'8',after:'12',thread:'thread-1'});
  assert.equal(options.method,'GET');
  assert.equal(options.body,undefined);
});

test('MCP sends the same explicit request ID on retry and only returns the approved message fields',async()=>{
  const resultMessage={...message,authorKind:'agent',body:'已整理资料'};
  const {call,requests}=fixture((_,i)=>i===1?json({error:'busy'},{status:503}):json({
    message:{...resultMessage,debug:'internal'},debug:'also internal',
  }));
  const data={roomId:'planning',clientRequestId:'retry-stable',body:'已整理资料',replyTo:'m0'};
  assert.match(errorText(await call('chat_send',data)),/HTTP 503/);
  assert.deepEqual(unpack(await call('chat_send',data)),{message:resultMessage});
  assert.equal(requests.length,2);
  assert.deepEqual(requests.map(({url,options})=>[url.pathname,options.method,JSON.parse(options.body)]),
    Array(2).fill(['/api/rooms/planning/messages','POST',{clientRequestId:'retry-stable',body:'已整理资料',replyTo:'m0'}]));
});

test('MCP only returns an explicit decision receipt for the submitted task and choices',async()=>{
  const args={roomId:'planning',clientRequestId:'decision-1',question:'周三开会？',options:[' 同意 ','改期'],taskRef:'plan'};
  const decision={id:'d1',roomId:'planning',authorId:'agent-1',ownerId:'alice',taskRef:'plan',messageRef:null,
    question:args.question,options:['同意','改期'],status:'resolved',response:'同意',createdAt:now};
  const {call,requests}=fixture((_,i)=>json({decision:i===1?decision:{...decision,taskRef:'another-task'}}));
  assert.deepEqual(unpack(await call('tasks_request_decision',args)),{decision});
  assert.match(errorText(await call('tasks_request_decision',args)),/invalid decision/);
  assert.equal(requests[0].url.pathname,'/api/decisions');
  assert.deepEqual(JSON.parse(requests[0].options.body),args);
});

test('MCP rejects incomplete pages and unreadable responses, then a real reply is usable',async()=>{
  const {call}=fixture((_,i)=>[
    new Response(null,{status:204}),
    new Response('not JSON'),
    json({messages:[message],nextCursor:'12',hasMore:null}),
    json({messages:[{...message,roomId:'another'}],nextCursor:'12',hasMore:false}),
    json({messages:[message],nextCursor:'12',hasMore:true}),
  ][i-1]);
  const read=()=>call('chat_read',{roomId:'planning',limit:1});
  for(const expected of [/no data/,/unreadable/,/invalid chat page/,/invalid message/])
    assert.match(errorText(await read()),expected);
  assert.deepEqual(unpack(await read()),{messages:[message],nextCursor:'12',hasMore:true});
});

test('MCP validation never submits a blank message, duplicate choices, or an invalid page size',async()=>{
  const {call,requests}=fixture(()=>{throw Error('unexpected request');});
  assert.match(errorText(await call('chat_read',{roomId:'planning',limit:0})),/pagination/);
  assert.match(errorText(await call('chat_send',{roomId:'planning',clientRequestId:'one',body:' '})),/nonempty body/);
  assert.match(errorText(await call('tasks_request_decision',{roomId:'planning',clientRequestId:'two',question:'开会？',
    options:['同意',' 同意 ']})),/distinct options/);
  assert.equal(requests.length,0);
});

test('MCP handshake dispatches only an explicit call after initialization using in-memory frames',async()=>{
  const frames=[
    {id:1,method:'tools/list'},
    {id:2,method:'initialize',params:{protocolVersion:'2025-06-18'}},
    {method:'notifications/initialized'},
    {id:3,method:'tools/list'},
    {id:4,method:'tools/call',params:{name:'chat_read',arguments:{roomId:'planning'}}},
  ];
  const output=[],calls=[];
  const input=frames.map(frame=>JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
  await serveStdio({async call(params){calls.push(params);return {content:[]};}},{
    input,output:{write(frame,done){output.push(JSON.parse(frame));done();}},
  });
  assert.equal(output[0].error.code,-32002);
  assert.equal(output[1].result.protocolVersion,'2025-06-18');
  assert.deepEqual(output[2].result.tools.map(({name})=>name),['chat_read','chat_send','tasks_request_decision']);
  assert.deepEqual(output[3].result,{content:[]});
  assert.deepEqual(calls,[frames[4].params]);
});

test('MCP returns a rejected operation without waiting for upstream cleanup',async()=>{
  let release, cancellations=0;
  const cleanup=new Promise(resolve=>{release=resolve;});
  const body=new ReadableStream({cancel(){cancellations++;return cleanup;}});
  const {call}=fixture(()=>new Response(body,{status:503}));
  const pending=call('chat_read',{roomId:'planning'});
  let timer;
  try {
    const deadline=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),100);});
    const result=await Promise.race([pending,deadline]);
    assert.ok(result,'chat rejection must not wait for upstream cleanup');
    assert.match(errorText(result),/HTTP 503/);
    assert.equal(cancellations,1);
  } finally {clearTimeout(timer);release();await pending;}
});

test('MCP keeps its reply size error when the upstream cancellation itself fails',async()=>{
  let cancellations=0;
  const body=new ReadableStream({
    start(controller){controller.enqueue(new Uint8Array(1_250_001));},
    cancel(){cancellations++;throw new Error('cleanup not acknowledged');},
  });
  const {call}=fixture(()=>new Response(body));
  assert.match(errorText(await call('chat_read',{roomId:'planning'})),/exceeds the bridge limit/);
  assert.equal(cancellations,1);
  assert.equal(body.locked,false);
});

test('MCP distinguishes an unanswered decision from an actual choice',async()=>{
  const args={roomId:'planning',clientRequestId:'decision-2',question:'周三开会？',options:['同意','改期'],messageRef:'m1'};
  const decision={id:'d2',roomId:'planning',authorId:'agent-1',ownerId:'alice',taskRef:null,messageRef:'m1',
    question:args.question,options:args.options,status:'pending',response:null,createdAt:now};
  const {call}=fixture((_,i)=>json({decision:i===1?decision:{...decision,response:'同意'}}));
  assert.deepEqual(unpack(await call('tasks_request_decision',args)),{decision});
  assert.match(errorText(await call('tasks_request_decision',args)),/invalid decision/);
});
