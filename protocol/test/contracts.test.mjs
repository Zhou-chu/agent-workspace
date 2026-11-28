import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const fixture=async name=>JSON.parse(await readFile(new URL(name,root),'utf8'));

test('message and event contracts accept real response shapes and reject incompatible shapes',async()=>{
  const {validate}=await import('../index.mjs');
  const examples=await fixture('fixtures.json');
  for(const [schema,value] of Object.entries(examples)) assert.equal(validate(schema,value).valid,true,schema);
  assert.equal(validate('MessagePage',{...examples.MessagePage,nextCursor:12}).valid,false);
  assert.equal(validate('MessagePage',{...examples.MessagePage,messages:[{...examples.MessagePage.messages[0],authorKind:'bot'}]}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'room.changed'}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'message.created',roomId:'general'}).valid,false);
  assert.equal(validate('RealtimeEvent',{type:'read.changed',roomId:'general'}).valid,true);
  assert.equal(validate('MessageSend',{clientRequestId:'abc',body:'hello'}).valid,true);
  assert.equal(validate('MessageSend',{clientRequestId:'abc',body:23}).valid,false);
  assert.equal(validate('Error',{error:'Session required'}).valid,true);
  assert.equal(validate('Error',{message:'Session required'}).valid,false);
});
test('OpenAPI references shared schemas for the first independently verified slice',async()=>{
  const api=await fixture('openapi.json');
  const base='/api/rooms/{roomId}/messages';
  assert.equal(api.openapi,'3.1.0');
  assert.equal(api.paths[base].get.responses['200'].content['application/json'].schema.$ref,'./schemas.json#/$defs/MessagePage');
  assert.equal(api.paths[base].post.requestBody.content['application/json'].schema.$ref,'./schemas.json#/$defs/MessageSend');
  assert.equal(api.paths[base].post.responses['201'].content['application/json'].schema.$ref,'./schemas.json#/$defs/MessageReceipt');
});
test('human session and contact/group contracts share real fields',async()=>{
  const {validate}=await import('../index.mjs');
  assert.equal(validate('ContactList',{friends:[{id:'u',name:'Alice'}],incoming:[],outgoing:[]}).valid,true);
  assert.equal(validate('ContactList',{friends:[],incoming:[]}).valid,false);
  assert.equal(validate('GroupMemberAction',{action:'remove'}).valid,true);
  assert.equal(validate('GroupMemberAction',{action:'approve'}).valid,false);
  assert.equal(validate('GroupInviteAction',{action:'approve'}).valid,true);
  assert.equal(validate('GroupInviteAction',{action:'transfer'}).valid,false);
  const api=await fixture('openapi.json');
  for(const path of ['/api/login','/api/session','/api/contacts','/api/direct','/api/im/groups','/api/im/groups/{roomId}/invites/{inviteId}']) assert.ok(api.paths[path],path);
});
