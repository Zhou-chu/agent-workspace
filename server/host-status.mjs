// Shared by read projections and state transitions; no database or clock side effects.
const hostTTL=120_000;
export const receiptTTL=180_000, waitingTTL=600_000;
export const hostState=(row,t)=>row.revoked ? 'revoked' : row.last_seen===null ? 'never_seen' : t-row.last_seen>hostTTL ? 'offline' : 'online';
const iso=t=>t===null ? null : new Date(t).toISOString();
export const hostDto=(r,t)=>({id:r.id,name:r.name,status:hostState(r,t),createdAt:iso(r.created_at),lastSeenAt:iso(r.last_seen)});
const checkState=(r,t)=>r.state==='claimed'&&t-r.claimed_at>receiptTTL ? 'uncertain' :
  r.state==='pending'&&t-r.created_at>waitingTTL ? 'expired' : r.state;
export const checkDto=(r,t)=>({id:r.id,hostId:r.host_id,action:'report_status',status:checkState(r,t),createdAt:iso(r.created_at),result:r.result===null?null:JSON.parse(r.result)});
export const claimDto=(r,t)=>({...checkDto(r,t),receiptId:r.receipt_id});
