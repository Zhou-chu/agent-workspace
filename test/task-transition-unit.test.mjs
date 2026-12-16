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
