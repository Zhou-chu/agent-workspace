import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, normalizeDecisionRequest, planDecisionResolution, projectWorkspaceDecision } from '../server/workspace.mjs';

const proposal = {
  roomId: 'general', taskRef: 'task-1', messageRef: 'message-2',
  question: 'Which draft should we publish?', options: [' First draft ', 'Second draft'],
  clientRequestId: 'decision-request-1',
};

test('decision retry uses the persisted canonical digest and retains option order', () => {
  const normalized = normalizeDecisionRequest(proposal);
  const expectedOptions = ['First draft', 'Second draft'];
  assert.deepEqual(normalized, {
    roomId: proposal.roomId, taskRef: proposal.taskRef, messageRef: proposal.messageRef,
    question: proposal.question, options: expectedOptions, requestId: proposal.clientRequestId,
    requestHash: digest(JSON.stringify([
      proposal.roomId, proposal.taskRef, proposal.messageRef, proposal.question, expectedOptions,
    ])),
  });
  assert.equal(normalizeDecisionRequest({...proposal,options:expectedOptions}).requestHash, normalized.requestHash);
  assert.notEqual(normalizeDecisionRequest({...proposal,options:expectedOptions.toReversed()}).requestHash, normalized.requestHash);
});

test('legacy proposals without a retry key and proposals linked only to a message remain valid', () => {
  const legacy = normalizeDecisionRequest({roomId:proposal.roomId,question:proposal.question,options:proposal.options});
  assert.deepEqual([legacy.taskRef,legacy.messageRef,legacy.requestId,legacy.requestHash],[null,null,null,null]);
  assert.equal(normalizeDecisionRequest({...proposal,clientRequestId:null}).messageRef,proposal.messageRef);
});

test('decision input requires two to twelve distinct nonblank options', () => {
  for (const options of [[],['Only'],Array.from({length:13},(_,i)=>String(i)),null]) {
    assert.throws(()=>normalizeDecisionRequest({...proposal,options}),{status:400,message:'Provide 2 to 12 distinct options'});
  }
  assert.throws(()=>normalizeDecisionRequest({...proposal,options:[' First ','First']}),{status:400,message:'Options must be distinct'});
  assert.throws(()=>normalizeDecisionRequest({...proposal,options:[' ','Second']}),{status:400,message:'Invalid option'});
});

test('decisions accept only an offered answer and repeat the original receipt without an update', () => {
  const pending = {status:'pending',response:null,options:'["First","Second"]'};
  assert.equal(planDecisionResolution(pending,'First'),true);
  assert.throws(()=>planDecisionResolution(pending,'Third'),{status:400,message:'Response must be one of the offered options'});
  const resolved = {...pending,status:'resolved',response:'First'};
  assert.equal(planDecisionResolution(resolved,'First'),false);
  assert.throws(()=>planDecisionResolution(resolved,'Second'),{status:409,message:'Decision is already resolved'});
});

test('decision projection preserves proposal links and choice order, not storage metadata',()=>{
  const row={id:'d1',room_id:'r1',author_id:'a1',owner_id:'o1',task_ref:'t1',message_ref:'m1',
    question:'Which draft?',options:'["second","first"]',status:'resolved',response:'first',
    created_at:'2026-12-18T10:00:00Z',request_hash:'internal'};
  assert.deepEqual(projectWorkspaceDecision(row),{
    id:'d1',roomId:'r1',authorId:'a1',ownerId:'o1',taskRef:'t1',messageRef:'m1',
    question:'Which draft?',options:['second','first'],status:'resolved',response:'first',
    createdAt:'2026-12-18T10:00:00Z',
  });
});
