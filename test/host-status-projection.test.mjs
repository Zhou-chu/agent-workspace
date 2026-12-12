import test from 'node:test';
import assert from 'node:assert/strict';
import {hostDto, checkDto, claimDto} from '../server/host-status.mjs';

const created = Date.UTC(2026, 11, 12, 12);
const host = {id:'desk-1',name:'Study desktop',revoked:0,created_at:created,last_seen:null,token_hash:'internal-fixture'};
const check = {id:'check-1',host_id:host.id,state:'pending',created_at:created,claimed_at:null,result:null,receipt_id:'receipt-fixture',request_id:'internal-fixture'};

test('host projection distinguishes never seen, exact online expiry, offline and revoked',()=>{
  assert.deepEqual(hostDto(host,created),{
    id:host.id,name:host.name,status:'never_seen',createdAt:'2026-12-12T12:00:00.000Z',lastSeenAt:null,
  });
  const seen = {...host,last_seen:created};
  assert.equal(hostDto(seen,created+120_000).status,'online');
  assert.equal(hostDto(seen,created+120_001).status,'offline');
  assert.equal(hostDto({...seen,revoked:1},created).status,'revoked');
  assert.equal(hostDto({...host,revoked:1},created).status,'revoked');
});

test('pending status becomes expired only after the waiting deadline',()=>{
  assert.equal(checkDto(check,created+600_000).status,'pending');
  assert.equal(checkDto(check,created+600_001).status,'expired');
  assert.equal(check.state,'pending');
});

test('claimed status becomes uncertain only after the claim receipt deadline',()=>{
  const claimed = {...check,state:'claimed',claimed_at:created+1};
  assert.equal(checkDto(claimed,created+180_001).status,'claimed');
  assert.equal(checkDto(claimed,created+180_002).status,'uncertain');
  assert.equal(claimed.state,'claimed');
});

test('terminal status is stable and completion keeps the structured report',()=>{
  for (const state of ['cancelled','expired','uncertain']) {
    assert.equal(checkDto({...check,state},created+999_999).status,state);
  }
  const report = {platform:'win32',connectorVersion:'0.1.0'};
  assert.deepEqual(checkDto({...check,state:'completed',result:JSON.stringify(report)},created+999_999),{
    id:check.id,hostId:host.id,action:'report_status',status:'completed',createdAt:'2026-12-12T12:00:00.000Z',result:report,
  });
});

test('owner status projection omits receipt metadata; explicit claim includes only the receipt id',()=>{
  const claimed = {...check,state:'claimed',claimed_at:created};
  const projected = checkDto(claimed,created);
  assert.deepEqual(projected,{id:check.id,hostId:host.id,action:'report_status',status:'claimed',createdAt:'2026-12-12T12:00:00.000Z',result:null});
  assert.deepEqual(claimDto(claimed,created),{...projected,receiptId:check.receipt_id});
});
