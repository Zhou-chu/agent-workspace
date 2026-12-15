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
  assert.equal(h.clearCount(),0);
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
  assert.equal(h.clearCount(),1);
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
