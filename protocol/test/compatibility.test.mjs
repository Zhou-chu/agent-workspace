import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkCompatibility} from '../compatibility.mjs';
const read=name=>JSON.parse(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
const baseline=read('compatibility-baseline.json');
const api=()=>read('openapi.json'), schema=()=>read('schemas.json');

test('current protocol preserves the prior verified candidate interfaces',()=>{
  assert.equal(baseline.version,'0.4.0');
  assert.equal(read('package.json').version,api().info.version);
  const result=checkCompatibility(baseline,api(),schema());
  assert.deepEqual(result.violations,[]);
  assert.ok(result.added.includes('operation:get /api/rooms/{roomId}/members'));
});
test('a removed message operation is blocked',()=>{
  const a=api();delete a.paths['/api/rooms/{roomId}/messages'].get;
  assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[{entry:'operation:get /api/rooms/{roomId}/messages',reason:'removed'}]);
});
test('an incompatible task status change is blocked',()=>{
  const s=schema();s.$defs.TaskUpdate.properties.status={const:'open'};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[{entry:'schema:TaskUpdate',reason:'changed'}]);
});
test('additive paths require a new protocol version',()=>{
  const a=api();a.info.version=baseline.version;a.paths['/api/new']={get:{responses:{200:{description:'Success'}}}};
  assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[{entry:'api:version',reason:'additive change requires version increment'}]);
  a.info.version='0.5.0';assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[]);
});
test('reordered object keys keep the same contract',()=>{
  const a=api(), s=schema();a.paths=Object.fromEntries(Object.entries(a.paths).reverse());s.$defs=Object.fromEntries(Object.entries(s.$defs).reverse());
  assert.deepEqual(checkCompatibility(baseline,a,s).violations,[]);
});

test('version may not regress or become malformed',()=>{
  const a=api();for(const version of ['0.3.9','invalid']){a.info.version=version;assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[{entry:'api:version',reason:'invalid or regressed version'}]);}
});
