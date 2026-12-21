// Pure invitation lifecycle. Caller owns actor checks and the database transaction.
const decisions=Object.freeze({
  approve:Object.freeze({from:'pending_review',to:'pending_acceptance',reviewing:true,present:true,admit:false}),
  reject:Object.freeze({from:'pending_review',to:'rejected',reviewing:true,present:false,admit:false}),
  accept:Object.freeze({from:'pending_acceptance',to:'accepted',reviewing:false,present:false,admit:true}),
  decline:Object.freeze({from:'pending_acceptance',to:'declined',reviewing:false,present:false,admit:false}),
});

export const isManager=role=>role==='owner'||role==='admin';
export function invitationStart(role){
  const presented=isManager(role);
  return {status:presented?'pending_acceptance':'pending_review',presented};
}

export function invitationDecision(action){
  if(typeof action!=='string'||!Object.hasOwn(decisions,action))
    throw Object.assign(new Error('Invalid invitation action'),{status:400});
  return decisions[action];
}

export function planInvitationState(row,decision){
  const presented=Boolean(row.presented);
  if(row.status===decision.to) return {changed:false,status:row.status,presented,admit:false};
  if(row.status!==decision.from)
    throw Object.assign(new Error('Invitation no longer permits this action'),{status:409});
  return {changed:true,status:decision.to,presented:presented||decision.present,admit:decision.admit};
}
