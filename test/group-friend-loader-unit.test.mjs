import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGroupFriendLoader } from '../frontend/public/chat-model.mjs';

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const list=(...friends)=>({friends,incoming:[],outgoing:[]});
const alice={id:'alice',name:'Alice'}, bob={id:'bob',name:'Bob'};
function harness(){
  let open=true;
  const events=[], requests=[];
  const load=createGroupFriendLoader({
    active:()=>open, lookup:()=>{const request=deferred();requests.push(request);return request.promise;},
    loading:()=>events.push('loading'), show:people=>events.push(people), report:error=>events.push(error.message),
  });
  return {load,events,requests,setOpen:value=>{open=value;}};
}

test('only the newest open form may paint its friend choices',async()=>{
  const h=harness(), first=h.load();
  h.setOpen(false);
  h.setOpen(true);
  const second=h.load();
  h.requests[1].resolve(list(bob));
  await second;
  h.requests[0].resolve(list(alice));
  await first;
  assert.deepEqual(h.events,['loading','loading',[bob]]);
});

test('closed forms ignore in-flight failures and do not start hidden lookups',async()=>{
  const h=harness(), request=h.load();
  h.setOpen(false);
  h.requests[0].reject(new Error('late failure'));
  await request;
  await h.load();
  assert.equal(h.requests.length,1);
  assert.deepEqual(h.events,['loading']);
});

test('active forms report unreadable receipts and a manual retry shows valid choices',async()=>{
  const h=harness(), first=h.load();
  h.requests[0].resolve({friends:[alice]});
  await first;
  assert.match(h.events[1],/无法确认/);
  const retry=h.load();
  h.requests[1].resolve(list(alice,bob));
  await retry;
  assert.deepEqual(h.events.slice(2),['loading',[alice,bob]]);
});
