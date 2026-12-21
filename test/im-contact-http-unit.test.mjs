import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as http from '../server/index.mjs';

const human={id:'alice',kind:'human'};
function dispatch(path, {
  method='GET',actor=human,authorization,contacts={},calls=[],content={humanId:'bob'},
}={}) {
  const url=new URL(path,'http://localhost');
  return http.handleContactRequest({
    req:{headers:{authorization}},res:{},method,path:url.pathname,url,actor,contacts,
    realtime:{
      notifyRoom:(...args)=>calls.push(['room',...args]),
      notifyContacts:(...args)=>calls.push(['contacts',...args]),
    },
    body:()=>method==='POST'?content:assert.fail('read request accessed a body'),
    json:(_res,status,payload)=>({status,payload}),
  });
}

test('contact routing lists and searches without reading a request body',async()=>{
  assert.equal(http.isContactPath('/api/contacts-archive'),false);
  assert.equal(http.isContactPath('/api/contacts/search'),true);
  assert.equal(http.isContactPath('/api/direct'),true);
  const contacts={
    list:actor=>{assert.equal(actor,human);return {friends:[]};},
    search:(actor,q)=>{assert.equal(actor,human);assert.equal(q,'小周');return [{id:'bob'}];},
  };
  assert.deepEqual(await dispatch('/api/contacts',{contacts}),{status:200,payload:{friends:[]}});
  assert.deepEqual(await dispatch('/api/contacts/search?q='+encodeURIComponent('小周'),{contacts}),
    {status:200,payload:{people:[{id:'bob'}]}});
});

test('friend request and acceptance each notify only when their state changes',async()=>{
  const calls=[];
  let changed=true;
  const contact=(actor,id)=>{assert.deepEqual([actor,id],[human,'bob']);return {id,changed};};
  for(const [action,contacts] of [['request',{request:contact}],['accept',{accept:contact}]]){
    changed=true;
    const args={method:'POST',contacts,calls};
    assert.deepEqual(await dispatch('/api/contacts/'+action,args),{status:200,payload:{person:{id:'bob'}}});
    changed=false;
    await dispatch('/api/contacts/'+action,args);
  }
  assert.deepEqual(calls,[['contacts','alice','bob'],['contacts','alice','bob']]);
});

test('opening a direct conversation notifies only on creation',async()=>{
  const calls=[];
  let created=true;
  const contacts={openDirect:(actor,id)=>{assert.deepEqual([actor,id],[human,'bob']);return {id:'direct-1',created};}};
  const args={method:'POST',contacts,calls};
  assert.deepEqual(await dispatch('/api/direct',args),{status:200,payload:{room:{id:'direct-1'}}});
  created=false;
  await dispatch('/api/direct',args);
  assert.deepEqual(calls,[['room','direct-1']]);
});

test('unsupported contact actions and non-browser identities are rejected before storage',async()=>{
  await assert.rejects(dispatch('/api/contacts/search',{actor:{id:'robot',kind:'agent'}}),{status:403});
  await assert.rejects(dispatch('/api/direct',{method:'POST',authorization:'Bearer example'}),{status:403});
  await assert.rejects(dispatch('/api/contacts/archive'),{status:404});
  await assert.rejects(dispatch('/api/direct'),{status:404});
});
