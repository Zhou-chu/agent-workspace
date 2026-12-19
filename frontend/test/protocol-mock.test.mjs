import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApiClient, createImConnection } from '../public/api-client.mjs';
import { collectRoomPages } from '../public/chat-model.mjs';
import { createProtocolMock } from './support/protocol-mock.mjs';

const fixtures=JSON.parse(readFileSync(new URL('../../protocol/fixtures.json',import.meta.url),'utf8'));
const path='/api/rooms/general/messages';

test('frontend protocol mock returns the shared session, rooms and populated page with no backend',async()=>{
  const mock=createProtocolMock(fixtures);
  const { api }=createApiClient({fetchImpl:mock.fetch});
  assert.deepEqual(await api('/api/session'),fixtures.Session);
  assert.deepEqual(await api('/api/rooms'),fixtures.Rooms);
  assert.deepEqual(await api('/api/rooms/general/members'),fixtures.RoomMembers);
  assert.deepEqual(await api('/api/rooms/general/read',{method:'POST'}),fixtures.ReadReceipt);
  const page=await collectRoomPages(cursor=>api(path+'?limit=20'+(cursor?'&after='+cursor:'')),null,[],()=>true);
  assert.deepEqual(page,{messages:fixtures.MessagePage.messages,nextCursor:fixtures.MessagePage.nextCursor,hasMore:false});
});

test('frontend protocol mock separates an empty page from a service error and session expiration',async()=>{
  const mock=createProtocolMock(fixtures,{empty:true});
  const {api}=createApiClient({fetchImpl:mock.fetch});
  const page=await api(path);
  assert.deepEqual(page.messages,[]);
  assert.equal(page.hasMore,false);
  mock.setUnavailable(true);
  await assert.rejects(api(path),{status:503,message:'Fixture service unavailable'});
  mock.setUnavailable(false);
  mock.expireSession();
  await assert.rejects(api('/api/session'),{status:401,message:fixtures.Error.error});
});

test('frontend reconnect mock delivers the protocol event only from the active socket',()=>{
  const mock=createProtocolMock(fixtures);
  const events=[];
  const scheduled=new Map();
  let nextTimer=0;
  let opens=0;
  const connection=createImConnection({
    location:'http://localhost:4320/',connect:mock.connect,onOpen:()=>opens++,onEvent:event=>events.push(event),
    schedule(run,delay) { scheduled.set(++nextTimer,{run,delay}); return nextTimer; },
    cancel(id) { scheduled.delete(id); },
  });
  connection.start();
  assert.deepEqual([...scheduled.values()].map(timer=>timer.delay),[10000]);
  mock.sockets[0].open();
  assert.equal(scheduled.size,0);
  mock.sockets[0].close();
  assert.equal(scheduled.size,1);
  const [id,retry]=[...scheduled][0];
  assert.equal(retry.delay,200);
  scheduled.delete(id);
  retry.run();
  mock.sockets[1].open();
  mock.sockets[0].emitFixture();
  mock.sockets[1].emitFixture();
  assert.equal(opens,2);
  assert.deepEqual(events,[fixtures.RealtimeEvent]);
  connection.stop();
  assert.equal(scheduled.size,0);
});

test('frontend protocol mock fails closed for unmodelled endpoints instead of fetching live data',async()=>{
  const mock=createProtocolMock(fixtures);
  const {api}=createApiClient({fetchImpl:mock.fetch});
  await assert.rejects(api('/api/typo'),/Unhandled frontend fixture GET \/api\/typo/);
});

test('fixture reconnect at or after the last message returns an empty, stationary page', async()=>{
  const mock=createProtocolMock(fixtures);
  const {api}=createApiClient({fetchImpl:mock.fetch});
  assert.deepEqual(await api(path+'?after=6'),fixtures.MessagePage);
  for(const cursor of ['7','8','9007199254740991']) {
    assert.deepEqual(await api(path+'?after='+cursor),{messages:[],nextCursor:cursor,hasMore:false});
  }
  await assert.rejects(api(path+'?after=not-a-cursor'),{status:400});
});

test('the fixture accepts its HTTPS origin without contacting it', async()=>{
  const mock=createProtocolMock(fixtures);
  const response=await mock.fetch('https://agentchat-fixture.invalid/api/rooms');
  assert.deepEqual(await response.json(),fixtures.Rooms);
});
