import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openImGroups} from '../server/im-groups.mjs';

const owner={id:'alice',kind:'human'}, member={id:'bob',kind:'human'}, roomId='reading';
const invite={id:'i1',room_id:roomId,room_name:'Reading',inviter_id:'alice',inviter_name:'Alice',
  invitee_id:'bob',invitee_name:'Bob',status:'pending_review',presented:0};

function withPorts({row={...invite}, roles={alice:'owner',bob:'member'}, withdrawn=[]}={}){
  const writes=[];
  const get=(sql,...args)=>{
    if(sql.includes('CASE WHEN')) return roles[args[1]]?{role:roles[args[1]]}:undefined;
    if(sql.includes('WHERE i.room_id=? AND i.id=?')) return {...row};
    assert.fail('Unexpected group read');
  };
  const all=(sql,...args)=>{
    assert.match(sql,/inviter_id=\?/);
    assert.deepEqual(args,[roomId,member.id]);
    return withdrawn;
  };
  const run=(sql,...args)=>{
    writes.push([sql,args]);
    if(sql.startsWith('UPDATE group_invites SET status=?')) {
      row.status=args[0]; row.presented=args[1];
    }
  };
  const groups=openImGroups({exec:()=>{}},{get,all,run,tx:fn=>fn(),requireActor:a=>a,
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},now:()=> '2026-12-14T14:00:00Z'});
  return {groups,writes};
}

test('approval reveals an invitation without adding a member; confirmation admits exactly once',()=>{
  const {groups,writes}=withPorts({roles:{alice:'owner'}});
  const approved=groups.decide(owner,roomId,invite.id,'approve');
  assert.equal(approved.invite.status,'pending_acceptance');
  assert.equal(approved.presented,true);
  assert.equal(writes.length,1);
  assert.match(writes[0][0],/^UPDATE group_invites/);
  const accepted=groups.decide(member,roomId,invite.id,'accept');
  assert.equal(accepted.invite.status,'accepted');
  assert.deepEqual(writes[1][1],[roomId,member.id]);
  assert.match(writes[1][0],/^INSERT INTO managed_group_members/);
  assert.deepEqual(writes[2][1],['accepted',1,invite.id]);
  assert.equal(groups.decide(member,roomId,invite.id,'accept').changed,false);
  assert.equal(writes.length,3);
});

test('declining an invitation records the decision without adding a group member',()=>{
  const {groups,writes}=withPorts({row:{...invite,status:'pending_acceptance',presented:1}});
  assert.equal(groups.decide(member,roomId,invite.id,'decline').invite.status,'declined');
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0][1],['declined',1,invite.id]);
});

test('ownership transfer writes the new owner before normalizing the recipient role',()=>{
  const {groups,writes}=withPorts({roles:{alice:'owner',bob:'admin'}});
  assert.deepEqual(groups.member(owner,roomId,member.id,'transfer'),{roomId,userId:member.id,withdrawn:[]});
  assert.match(writes[0][0],/^UPDATE managed_groups/);
  assert.deepEqual(writes[0][1],[member.id,roomId]);
  assert.match(writes[1][0],/^UPDATE managed_group_members/);
  assert.deepEqual(writes[1][1],[0,roomId,member.id]);
});

test('leaving withdraws the member’s pending invitations and clears their read cursor',()=>{
  const {groups,writes}=withPorts({withdrawn:[{...invite,inviter_id:'bob',inviter_name:'Bob',invitee_id:'cara',invitee_name:'Cara',presented:1}]});
  const result=groups.leave(member,roomId);
  assert.equal(result.userId,member.id);
  assert.equal(result.withdrawn[0].userId,'cara');
  assert.equal(result.withdrawn[0].presented,true);
  assert.deepEqual(writes.map(([sql])=>sql.split(' ').slice(0,3).join(' ')),
    ['UPDATE group_invites SET','DELETE FROM managed_group_members','DELETE FROM human_room_reads']);
  assert.ok(writes.every(([,args])=>args[0]===roomId&&args[1]===member.id));
});

test('creating a group and posting its opening announcement trim names and text',()=>{
  const {groups,writes}=withPorts();
  const room=groups.create(owner,{name:'  读书会  '});
  assert.equal(room.name,'读书会');
  assert.deepEqual(writes.map(([,args])=>args),[[room.id,'读书会'],[room.id,owner.id],[room.id,owner.id]]);
  const note=groups.announce(owner,roomId,{text:'  今晚讨论第一章  '});
  assert.deepEqual(writes[3][1],[note.id,roomId,owner.id,'今晚讨论第一章','2026-12-14T14:00:00Z']);
  assert.equal(note.text,'今晚讨论第一章');
});

test('empty group names and announcements return validation errors without writing',()=>{
  const {groups,writes}=withPorts();
  assert.throws(()=>groups.create(owner,{name:'  '}),{status:400,message:'Invalid group name'});
  assert.throws(()=>groups.announce(owner,roomId,{text:' '}),{status:400,message:'Invalid announcement'});
  assert.throws(()=>groups.leave(owner,roomId),{status:409,message:'Transfer ownership before leaving'});
  assert.deepEqual(writes,[]);
});
