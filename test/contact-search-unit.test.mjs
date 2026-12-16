import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as chat from '../frontend/public/chat-model.mjs';

function setup() {
  const calls=[], rendered=[], errors=[], busy=[];
  let active=true, clears=0;
  const search=chat.createContactSearch({
    active:()=>active,
    lookup:keyword=>new Promise((resolve,reject)=>calls.push({keyword,resolve,reject})),
    render:people=>rendered.push(people),
    report:error=>errors.push(error.message),
    setBusy:value=>busy.push(value),
    clear:()=>clears++,
  });
  return {search,calls,rendered,errors,busy,clearCount:()=>clears,hide:()=>{active=false;}};
}

test('an edited keyword releases the form and retires the previous result and error',async()=>{
  const h=setup();
  const a=h.search.submit(' Alice  ');
  h.search.edit('Alice ');
  assert.equal(h.clearCount(),1);
  h.search.edit('Bob');
  assert.deepEqual(h.busy,[true,false]);
  const b=h.search.submit('Bob');
  h.calls[0].reject(new Error('obsolete'));
  await a;
  assert.deepEqual(h.errors,[]);
  assert.deepEqual(h.busy,[true,false,true]);
  h.calls[1].resolve(['Bob']);
  await b;
  assert.deepEqual(h.rendered,[['Bob']]);
  assert.deepEqual(h.busy,[true,false,true,false]);
});

test('refresh cannot repaint a closed panel or prevent the reopened panel from searching',async()=>{
  const h=setup();
  const initial=h.search.submit('Alice');
  h.calls[0].resolve(['Alice']);
  await initial;
  const refresh=h.search.refresh();
  h.search.reset();
  h.hide();
  h.calls[1].resolve(['stale']);
  await refresh;
  await h.search.refresh();
  await h.search.submit('  ');
  assert.deepEqual(h.calls.map(call=>call.keyword),['Alice','Alice']);
  assert.deepEqual(h.rendered,[['Alice']]);
  assert.equal(h.clearCount(),2);
});

test('current failures are visible and retryable',async()=>{
  const h=setup();
  const first=h.search.submit('Alice');
  h.calls[0].reject(new Error('retry me'));
  await first;
  const second=h.search.submit('Alice');
  h.calls[1].resolve([]);
  await second;
  assert.deepEqual(h.errors,['retry me']);
  assert.deepEqual(h.rendered,[[]]);
  assert.deepEqual(h.busy,[true,false,true,false]);
});

test('direct search receipt validates each contact and preserves distinct equal names',()=>{
  const first={id:'a',name:'同名',status:'none'}, second={id:'b',name:'同名',status:'friend'};
  assert.deepEqual(chat.readContactSearchReceipt({people:[first,second]}),[first,second]);
  assert.deepEqual(chat.readContactSearchReceipt({people:[]}),[]);
  for(const receipt of [null,{}, {people:'Bob'}, {people:[null]}, {people:[{...first,id:' '}]},
    {people:[{...first,name:12}]}, {people:[{...first,status:'unknown'}]}, {people:[first,{...second,id:'a'}]}]) {
    assert.throws(()=>chat.readContactSearchReceipt(receipt),/联系人搜索结果无法确认/);
  }
});

test('contact list receipt rejects missing or conflicting relationship groups',()=>{
  const first={id:'a',name:'同名'}, second={id:'b',name:'同名'};
  const lists={friends:[first],incoming:[second],outgoing:[]};
  assert.deepEqual(chat.readContactListReceipt(lists),lists);
  for(const receipt of [null,{}, {friends:[first],incoming:[]}, {...lists,outgoing:[null]},
    {...lists,outgoing:[first]}, {...lists,outgoing:[{id:'b',name:'不同名字'}]}]) {
    assert.throws(()=>chat.readContactListReceipt(receipt),/联系人列表无法确认/);
  }
});

test('a realtime refresh owns the search busy state after it supersedes a manual lookup',async()=>{
  const h=setup();
  const manual=h.search.submit('Alice');
  const refresh=h.search.refresh();
  assert.deepEqual(h.calls.map(call=>call.keyword),['Alice','Alice']);
  h.calls[0].resolve(['previous relationship']);
  await manual;
  assert.deepEqual(h.rendered,[]);
  assert.deepEqual(h.busy,[true]);
  h.calls[1].resolve(['current relationship']);
  await refresh;
  assert.deepEqual(h.busy,[true,false]);
  assert.deepEqual(h.rendered,[['current relationship']]);
});

test('a current refresh failure releases the form even while the obsolete manual request is pending',async()=>{
  const h=setup();
  const manual=h.search.submit('Alice');
  const refresh=h.search.refresh();
  h.calls[1].reject(new Error('current failure'));
  await refresh;
  assert.deepEqual(h.busy,[true,false]);
  assert.deepEqual(h.errors,['current failure']);
  h.calls[0].reject(new Error('obsolete failure'));
  await manual;
  assert.deepEqual(h.busy,[true,false]);
  assert.deepEqual(h.errors,['current failure']);
});
