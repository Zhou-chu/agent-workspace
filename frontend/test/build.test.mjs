import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFrontend } from '../build.mjs';

test('build emits exactly the same assets as the application serves', async t=>{
  const tmp=await mkdtemp(join(tmpdir(),'aw-frontend-build-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const out=join(tmp,'dist');
  const assets=['api-client.mjs','app.mjs','chat-attachment-status-view.mjs','chat-contacts-view.mjs','chat-feed-view.mjs','chat-group-form.mjs','chat-mention-view.mjs','chat-message-view.mjs','chat-model.mjs','chat-reply-view.mjs','chat-room-list-view.mjs','decision-card-view.mjs','host-model.mjs','icons.mjs','index.html','managed-groups.mjs','styles.css','task-artifact-model.mjs','task-artifact-view.mjs','task-create-view.mjs','task-status-view.mjs','workspace-navigation.mjs','workspace-settings.mjs','workspace-shell.mjs'];
  await buildFrontend(out);
  assert.deepEqual((await readdir(out)).sort(),assets);
  for (const asset of assets) {
    assert.deepEqual(await readFile(join(out,asset)),await readFile(new URL('../public/'+asset,import.meta.url)));
  }
  const html=await readFile(join(out,'index.html'),'utf8');
  assert.match(html,/<link rel="stylesheet" href="\/styles\.css">/);
  assert.match(html, /<title>AgentChat<\/title>/);
  assert.match(html,/<script type="module" src="\/app\.mjs"><\/script>/);
});

test('preview bundles the real UI with synthetic-only transport, separate from the deployable frontend', async t=>{
  const {buildPreview}=await import('../build-preview.mjs');
  const tmp=await mkdtemp(join(tmpdir(),'aw-frontend-preview-'));
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  const preview=join(tmp,'preview');
  const product=join(tmp,'product');
  await buildPreview(preview);
  await buildPreview(preview);
  await buildFrontend(product);
  const html=await readFile(join(preview,'index.html'),'utf8');
  assert.match(html,/合成数据预览/);
  assert.match(html,/connect-src 'none'; form-action 'none'; base-uri 'none'/);
  assert.match(html,/noindex, nofollow/);
  assert.match(await readFile(join(preview,'app.mjs'),'utf8'),/from '\.\/preview-client\.mjs'/);
  assert.match(await readFile(join(product,'app.mjs'),'utf8'),/from '\.\/api-client\.mjs'/);
  assert.ok(!(await readdir(product)).includes('preview-client.mjs'));
  const config=JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.equal(config.outputDirectory,'preview-dist');
  assert.equal(config.buildCommand,'npm run build:preview');
  const {createApiClient}=await import(join(preview,'preview-client.mjs'));
  const {api,post}=createApiClient({fetchImpl:()=>assert.fail('external transport used')});
  assert.equal((await api('/api/rooms')).rooms[0].name,'产品讨论 · 示例');
  const history=await api('/api/rooms/preview-room/messages');
  assert.match(history.messages[0].body,/示例/);
  await assert.rejects(post('/api/rooms/preview-room/messages',{body:'not sent'}),{status:403});
  await assert.rejects(api('https://example.invalid/api/session'),{status:403});
});
