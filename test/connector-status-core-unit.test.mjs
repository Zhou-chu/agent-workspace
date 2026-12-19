import {test} from 'node:test';
import assert from 'node:assert/strict';

const host={id:'host-1'};
const check={id:'check-1',hostId:host.id,action:'report_status',status:'claimed',receiptId:'receipt-1'};
const saved={id:check.id,receiptId:check.receiptId,result:{platform:'linux',connectorVersion:'0.1.0'}};

function memoryJournal(initial=null) {
  let state=initial;
  const changes=[];
  return {
    changes,
    begin(id){if(!state) state={request_id:id,receipt:null};},
    get(){return state;},
    save(receipt,id){
      if(state?.request_id!==id||state?.receipt!=null) return false;
      state.receipt=receipt;
      changes.push('saved');
      return true;
    },
    clear(id){if(state?.request_id===id){state=null;changes.push('cleared');}},
  };
}

test('an unconfirmed status receipt retries the same durable item without another claim',async ()=>{
  const {createStatusPoller}=await import('../connector/status-core.mjs');
  const journal=memoryJournal();
  const calls=[];
  const tick=createStatusPoller({
    journal,newRequestId:()=> 'stable-request',platform:'linux',
    client:{
      heartbeat:async()=>({host}),
      claim:async id=>{calls.push(['claim',id]);return {check};},
      ack:async receipt=>{
        calls.push(['ack',receipt]);
        assert.equal(JSON.parse(journal.get().receipt).receiptId,receipt.receiptId);
        return {check:{...check,status:calls.length===2?'claimed':'completed'}};
      },
    },
  });
  await assert.rejects(tick(),/did not confirm/);
  assert.deepEqual(journal.changes,['saved']);
  assert.equal(await tick(),'completed');
  assert.deepEqual(calls,[['claim','stable-request'],['ack',saved],['ack',saved]]);
  assert.deepEqual(journal.changes,['saved','cleared']);
});

test('the status poller clears empty and completed claims without writing a receipt',async ()=>{
  const {createStatusPoller}=await import('../connector/status-core.mjs');
  for(const [value,expected] of [[null,'idle'],[{...check,status:'completed'},'completed']]){
    const journal=memoryJournal();
    const tick=createStatusPoller({journal,newRequestId:()=> 'request',platform:'linux',client:{
      heartbeat:async()=>({host}),
      claim:async()=>({check:value}),
      ack:async()=>assert.fail('an inactive claim must not be acknowledged'),
    }});
    assert.equal(await tick(),expected);
    assert.equal(journal.get(),null);
    assert.deepEqual(journal.changes,['cleared']);
  }
});

test('a poll waits for its own heartbeat and refuses to acknowledge a stale journal write',async ()=>{
  const {createStatusPoller}=await import('../connector/status-core.mjs');
  const journal=memoryJournal();
  journal.save=()=>false;
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const calls=[];
  const tick=createStatusPoller({journal,newRequestId:()=> 'request',platform:'other-test',client:{
    heartbeat:()=>pending,
    claim:async id=>{calls.push(id);return {check};},
    ack:async()=>assert.fail('no durable record'),
  }});
  const first=tick();
  await assert.rejects(tick(),/Only one poll/);
  assert.deepEqual(calls,[]);
  release({host});
  await assert.rejects(first,/journal changed/);
  await assert.rejects(tick(),/journal changed/);
  assert.deepEqual(calls,['request','request']);
});

test('status transport exposes only named operations and bounds ordinary coordinator failures',async()=>{
  const {createCoordinatorClient}=await import('../connector/status-core.mjs');
  const token='aw_host_'+'a'.repeat(43);
  const baseUrl='http://127.0.0.1:4320';
  const calls=[];
  const objects=[Response.json({host}),Response.json({check}),Response.json({check:{...check,status:'completed'}}),
    new Response(null,{status:503}),new Response(null,{status:403}),new Response(null,{status:200}),
    new Response('[]'),Response.json({notes:'n'.repeat(70_000)})];
  const client=createCoordinatorClient({baseUrl,token,requestTimeoutMs:900,fetchImpl:async(url,options)=>{
    calls.push([new URL(url).pathname,JSON.parse(options.body)]);
    assert.equal(options.redirect,'error');
    return objects.shift();
  }});
  assert.equal(client.origin,baseUrl);
  assert.deepEqual(await client.heartbeat(),{host});
  assert.deepEqual(await client.claim('r'),{check});
  assert.equal((await client.ack(saved)).check.status,'completed');
  assert.deepEqual(calls.slice(0,3),[
    ['/api/host/heartbeat',{}],['/api/host/status-checks/claim',{requestId:'r'}],
    ['/api/host/status-checks/check-1/ack',{receiptId:'receipt-1',result:saved.result}],
  ]);
  await assert.rejects(client.heartbeat(),e=>e.retryable&&/503/.test(e.message));
  await assert.rejects(client.heartbeat(),e=>!e.retryable&&/403/.test(e.message));
  await assert.rejects(client.heartbeat(),/empty response/);
  await assert.rejects(client.heartbeat(),e=>e.retryable&&/unreadable/.test(e.message));
  await assert.rejects(client.heartbeat(),/size limit/);
});

test('an uncertain valid claim resumes with a portable platform receipt',async()=>{
  const {createStatusPoller}=await import('../connector/status-core.mjs');
  const journal=memoryJournal();
  const tick=createStatusPoller({journal,newRequestId:()=> 'request',platform:'unrecognized-platform',client:{
    heartbeat:async()=>({host}),
    claim:async()=>({check:{...check,status:'uncertain'}}),
    ack:async receipt=>{
      assert.deepEqual(receipt.result,{platform:'other',connectorVersion:'0.1.0'});
      return {check:{...check,status:'completed'}};
    },
  }});
  assert.equal(await tick(),'completed');
});

test('the coordinator client classifies an interrupted request as retryable without exposing its input',async()=>{
  const {createCoordinatorClient}=await import('../connector/status-core.mjs');
  const token='aw_host_'+'a'.repeat(43);
  const signal=new AbortController().signal;
  const client=createCoordinatorClient({
    baseUrl:'https://coordinator.example',token,requestTimeoutMs:20,
    fetchImpl:async(_url,options)=>{
      assert.ok(options.signal instanceof AbortSignal);
      assert.notEqual(options.signal,signal);
      throw new Error('synthetic transport detail');
    },
  });
  await assert.rejects(client.heartbeat(signal),
    error=>error.retryable&&error.message==='Coordinator transport interrupted.');
});
