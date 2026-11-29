import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFrontend } from '../build.mjs';
import { buildPreview } from '../build-preview.mjs';
import { createPreviewApi } from '../preview/api-client.mjs';

test('preview output preserves the app and swaps only preview-specific transport and decoration',async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'agentchat-preview-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const prod=join(tmp,'prod'),demo=join(tmp,'demo');
  await Promise.all([buildFrontend(prod),buildPreview(demo)]);
  assert.deepEqual((await readdir(demo)).sort(),(await readdir(prod)).sort());
  assert.deepEqual(await readFile(join(demo,'app.mjs')),await readFile(join(prod,'app.mjs')));
  const client=await readFile(join(demo,'api-client.mjs'),'utf8');
  assert.match(client,/previewMode = true/);
  assert.doesNotMatch(client,/\b(?:fetch|WebSocket|XMLHttpRequest)\s*\(/);
  assert.match(await readFile(join(prod,'api-client.mjs'),'utf8'),/previewMode = false/);
  const html=await readFile(join(demo,'index.html'),'utf8');
  assert.match(html,/纯前端模拟/);
  assert.match(html,/connect-src 'none'/);
  assert.doesNotMatch(await readFile(join(prod,'index.html'),'utf8'),/纯前端模拟/);
});

test('browser memory supports send, idempotency, paging, retract, and tab reset', async()=>{
  const api=createPreviewApi();
  const {rooms}=await api('/api/rooms');
  const room=rooms[0].id;
  const path='/api/rooms/'+room+'/messages';
  const first=await api(path);
  const data={clientRequestId:'demo-request',body:'新消息',mentions:[]};
  const sent=await api(path,{method:'POST',data});
  assert.deepEqual(await api(path,{method:'POST',data}),sent);
  const next=await api(path+'?after='+first.nextCursor);
  assert.deepEqual(next.messages,[sent.message]);
  const deleted=await api(path+'/'+sent.message.id+'/retract',{method:'POST',data:{}});
  assert.equal(deleted.message.body,'');
  assert.ok(deleted.message.retractedAt);
  assert.equal((await createPreviewApi()(path)).messages.length,first.messages.length);
});

test('empty, one transient error, expiry, and unspecified operations remain visibly synthetic',async()=>{
  assert.deepEqual(await createPreviewApi('empty')('/api/rooms'),{rooms:[]});
  const errors=createPreviewApi('error');
  await assert.rejects(errors('/api/rooms'),{status:503});
  assert.equal((await errors('/api/rooms')).rooms.length,4);
  await assert.rejects(createPreviewApi('expired')('/api/session'),{status:401});
  const api=createPreviewApi();
  await assert.rejects(api('/api/humans',{method:'POST',data:{name:'someone'}}),{status:501});
  await api('/api/logout',{method:'POST'});
  await assert.rejects(api('/api/session'),{status:401});
});
