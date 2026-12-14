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

test('rejects noncanonical or missing protocol versions instead of accepting an ambiguous bump',()=>{
  const invalid={entry:'api:version',reason:'invalid or regressed version'};
  for(const version of ['00.11.0','0.011.0','0.11.00','0.11.0\n','0.11.9007199254740992',null,undefined]){
    const a=api();
    a.info.version=version;
    assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[invalid],JSON.stringify(version));
  }
  const a=api();
  delete a.info;
  assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[invalid]);
});

test('route-level parameters cannot drift beneath unchanged operations',()=>{
  const a=api();
  a.paths['/api/rooms/{roomId}/messages'].parameters=[];
  assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[
    {entry:'path:/api/rooms/{roomId}/messages',reason:'changed'},
  ]);
});

test('additive operations cannot point to an undeclared shared response schema',()=>{
  const a=api();
  a.paths['/api/synthetic-feature']={get:{responses:{200:{description:'Synthetic result',
    content:{'application/json':{schema:{$ref:'./schemas.json#/$defs/UndeclaredReceipt'}}}}}}};
  assert.deepEqual(checkCompatibility(baseline,a,schema()).violations,[
    {entry:'operation:get /api/synthetic-feature',reason:'unresolved schema reference: ./schemas.json#/$defs/UndeclaredReceipt'},
  ]);
});

test('additive shared definitions must resolve their nested schema links',()=>{
  const s=schema();
  s.$defs.SyntheticReceipt={type:'array',items:{$ref:'#/$defs/UndeclaredItem'}};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[
    {entry:'schema:SyntheticReceipt',reason:'unresolved schema reference: #/$defs/UndeclaredItem'},
  ]);
  s.$defs.UndeclaredItem={type:'string'};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[]);
});

test('checks schema-valued fields even when their application names are schema keywords',()=>{
  const s=schema();
  s.$defs.ProjectSummary={type:'object',properties:{
    examples:{$ref:'#/$defs/ProjectExamples'},
    $ref:{$ref:'#/$defs/ProjectReference'},
    metadata:{type:'object',default:{$ref:'literal sample payload'}},
  }};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[
    {entry:'schema:ProjectSummary',reason:'unresolved schema reference: #/$defs/ProjectExamples'},
    {entry:'schema:ProjectSummary',reason:'unresolved schema reference: #/$defs/ProjectReference'},
  ]);
  s.$defs.ProjectExamples={type:'array',items:{type:'string'}};
  s.$defs.ProjectReference={type:'string'};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[]);
});

test('resolves escaped local pointers while rejecting unknown and unsupported reference forms',()=>{
  const s=schema();
  s.$defs['Project/Label~2026']={type:'string'};
  s.$defs.ProjectLabel={$ref:'#/$defs/Project~1Label~02026'};
  assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[]);
  for(const ref of ['#/$defs/Project~2Label','#/$defs/%ZZ','https://example.invalid/schemas.json#/$defs/Label']){
    s.$defs.ProjectLabel.$ref=ref;
    assert.deepEqual(checkCompatibility(baseline,api(),s).violations,[
      {entry:'schema:ProjectLabel',reason:'unresolved schema reference: '+ref},
    ]);
  }
});
