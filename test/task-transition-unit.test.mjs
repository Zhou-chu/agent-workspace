import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as workspace from '../server/workspace.mjs';

const human = {kind:'human', id:'human'};
const assigned = {kind:'agent', id:'assigned'};
const other = {kind:'agent', id:'other'};
const task = {assignee_id:'assigned', status:'open', version:3};
const noDependencies = () => false;
const check = (actor, row, status, expectedVersion=3, blocked=noDependencies) =>
  workspace.planTaskTransition(actor,row,status,expectedVersion,blocked);

test('workspace task transition table permits only documented transitions and leaves repeats unchanged', () => {
  const transitions = {
    open:['in_progress','blocked','cancelled'],
    in_progress:['blocked','review_requested','cancelled'],
    blocked:['in_progress','cancelled'],
    review_requested:['accepted','in_progress','cancelled'],
    accepted:[],
    cancelled:[],
  };
  for (const [from,next] of Object.entries(transitions)) {
    const row={...task,status:from};
    for (const to of [...Object.keys(transitions),'unknown']) {
      if (to===from) assert.equal(check(human,row,to),false);
      else if (next.includes(to)) assert.equal(check(human,row,to),true);
      else assert.throws(()=>check(human,row,to),{status:409,message:'Invalid task state transition'});
    }
  }
});

test('workspace task transitions check actor and expected version before calculating dependencies', () => {
  let reads=0;
  const blocked=()=>{reads++;return true;};
  assert.throws(()=>check(other,task,'in_progress',3,blocked),{status:403});
  for (const status of ['accepted','cancelled']) {
    assert.throws(()=>check(assigned,{...task,status:'review_requested'},status,3,blocked),{status:403});
  }
  assert.throws(()=>check(assigned,task,'in_progress',2,blocked),{status:409,message:'Task version changed'});
  assert.equal(check(assigned,task,'open',3,blocked),false);
  assert.equal(check(assigned,task,'blocked',3,blocked),true);
  assert.equal(reads,0);
  assert.throws(()=>check(assigned,task,'in_progress',3,blocked),{status:409,message:'A dependency is not yet accepted'});
  assert.throws(()=>check(assigned,{...task,status:'in_progress'},'review_requested',3,blocked),{status:409,message:'A dependency is not yet accepted'});
  assert.equal(reads,2);
  assert.equal(check(assigned,task,'in_progress'),true);
});

test('task projection keeps the version and dependency identifiers in storage order',()=>{
  const row={id:'t1',room_id:'r1',title:'Review',description:'Look at draft',assignee_id:null,
    status:'review_requested',created_at:'2026-12-18T10:00:00Z',version:4};
  const dependencies=['t2','t3'];
  assert.deepEqual(workspace.projectWorkspaceTask(row,dependencies),{
    id:'t1',roomId:'r1',title:'Review',description:'Look at draft',assigneeId:null,
    status:'review_requested',createdAt:'2026-12-18T10:00:00Z',version:4,dependencyIds:dependencies,
  });
});

test('task creation defaults optional fields, retains text and removes duplicate dependencies',()=>{
  assert.deepEqual(workspace.normalizeTaskCreate({roomId:'r1',title:'  Draft  '}),{
    roomId:'r1',title:'  Draft  ',description:'',assignee:null,dependencies:[],
  });
  assert.deepEqual(workspace.normalizeTaskCreate({
    roomId:'r1',title:'Draft',description:'Read the notes',assigneeId:'a1',dependencyIds:['b','a','b'],
  }),{roomId:'r1',title:'Draft',description:'Read the notes',assignee:'a1',dependencies:['b','a']});
});

test('task creation rejects invalid fields and oversized arrays before deduplication',()=>{
  const good={roomId:'r1',title:'Draft'};
  for (const [patch,message] of [
    [{roomId:''},'Invalid roomId'],[{title:' '.repeat(2)},'Invalid title'],
    [{description:4},'Invalid description'],[{assigneeId:''},'Invalid assigneeId'],
    [{dependencyIds:'a'},'Invalid dependency list'],
    [{dependencyIds:Array(17).fill('a')},'Invalid dependency list'],
    [{dependencyIds:['']},'Invalid dependencyId'],
  ]) assert.throws(()=>workspace.normalizeTaskCreate({...good,...patch}),{status:400,message});
});

test('task update requires an exact positive version and does not coerce it',()=>{
  assert.deepEqual(workspace.normalizeTaskUpdate({status:'in_progress',expectedVersion:2}),{
    status:'in_progress',expectedVersion:2,
  });
  for (const expectedVersion of [undefined,0,-1,1.5,'2',Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>workspace.normalizeTaskUpdate({status:'in_progress',expectedVersion}),{status:400,message:'Expected task version required'});
  assert.throws(()=>workspace.normalizeTaskUpdate({status:'',expectedVersion:2}),{status:400,message:'Invalid status'});
});
