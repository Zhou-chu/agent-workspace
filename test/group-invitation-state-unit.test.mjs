import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invitationDecision, invitationStart, planInvitationState } from '../server/group-invitation-state.mjs';

test('manager invitations are presented immediately; member invitations await review',()=>{
  for (const role of ['owner','admin']) assert.deepEqual(invitationStart(role),{status:'pending_acceptance',presented:true});
  assert.deepEqual(invitationStart('member'),{status:'pending_review',presented:false});
});

test('approval presents an invitation but only acceptance admits the recipient',()=>{
  const approval=invitationDecision('approve');
  assert.equal(approval.reviewing,true);
  assert.deepEqual(planInvitationState({status:'pending_review',presented:0},approval),{
    changed:true,status:'pending_acceptance',presented:true,admit:false,
  });
  const acceptance=invitationDecision('accept');
  assert.equal(acceptance.reviewing,false);
  assert.deepEqual(planInvitationState({status:'pending_acceptance',presented:1},acceptance),{
    changed:true,status:'accepted',presented:true,admit:true,
  });
  assert.deepEqual(planInvitationState({status:'accepted',presented:1},acceptance),{
    changed:false,status:'accepted',presented:true,admit:false,
  });
});

test('reject and decline are distinct transitions, each repeatable without updates',()=>{
  for (const [action,from,to,presented] of [
    ['reject','pending_review','rejected',false],
    ['decline','pending_acceptance','declined',true],
  ]) {
    const decision=invitationDecision(action);
    assert.deepEqual(planInvitationState({status:from,presented},decision),{
      changed:true,status:to,presented,admit:false,
    });
    assert.deepEqual(planInvitationState({status:to,presented},decision),{
      changed:false,status:to,presented,admit:false,
    });
  }
});

test('a stale action for a finalized invitation reports a state conflict',()=>{
  assert.throws(()=>planInvitationState({status:'declined',presented:1},invitationDecision('accept')),
    {status:409,message:'Invitation no longer permits this action'});
  assert.throws(()=>invitationDecision('wait'),{status:400,message:'Invalid invitation action'});
});
