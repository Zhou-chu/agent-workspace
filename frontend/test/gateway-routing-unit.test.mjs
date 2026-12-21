import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiTarget,backendAddress,endToEnd,main} from '../gateway/index.mjs';

test('startup resolves explicit IPv4 and IPv6 loopback backends',()=>{
  assert.deepEqual(backendAddress('http://127.0.0.1:4319'),{hostname:'127.0.0.1',port:4319});
  assert.deepEqual(backendAddress('http://[::1]:4321'),{hostname:'::1',port:4321});
});

test('startup gives actionable errors for a missing origin, unsupported URL and port collision',async()=>{
  for(const origin of [undefined,'not-a-url','https://127.0.0.1:4319','http://127.0.0.1:4319/healthz','http://127.0.0.1','http://localhost:4319']){
    assert.throws(()=>backendAddress(origin),/explicit loopback HTTP origin and port/);
  }
  for(const port of ['invalid','0','1.5','65536']){
    await assert.rejects(main({AGENTCHAT_FRONTEND_PORT:port,AGENTCHAT_BACKEND_ORIGIN:'http://127.0.0.1:4319'}),/Invalid AGENTCHAT_FRONTEND_PORT/);
  }
  await assert.rejects(main({AGENTCHAT_FRONTEND_PORT:'4319',AGENTCHAT_BACKEND_ORIGIN:'http://127.0.0.1:4319'}),/must use different ports/);
});

test('API routing preserves repeated and empty search parameters in their original order',()=>{
  assert.equal(apiTarget('/api','/api'),'/api');
  const path='/api/rooms/room-1/messages';
  assert.equal(apiTarget(path+'?label=one+two&label=%E4%BC%9A%E8%AE%AE&flag',path),
    path+'?label=one%20two&label=%E4%BC%9A%E8%AE%AE&flag=');
  assert.equal(apiTarget('/api/unknown_route','/api/unknown_route'),null);
});

test('forwarding keeps multiple response cookies, removing hop-only metadata',()=>{
  const headers={
    connection:'Keep-Alive, X-Hop', 'keep-alive':'timeout=5','x-hop':'one hop only',
    'set-cookie':['one=a','two=b'],'content-type':'application/json',
  };
  assert.deepEqual(endToEnd(headers),{'set-cookie':['one=a','two=b'],'content-type':'application/json'});
  assert.deepEqual(endToEnd({cookie:'session=fixture'}),{cookie:'session=fixture'});
});
