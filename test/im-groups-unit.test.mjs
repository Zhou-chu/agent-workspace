import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openImGroups} from '../server/im-groups.mjs';

const owner={id:'alice',kind:'human'}, member={id:'bob',kind:'human'}, roomId='reading';
const invite={id:'i1',room_id:roomId,room_name:'Reading',inviter_id:'alice',inviter_name:'Alice',
  invitee_id:'bob',invitee_name:'Bob',status:'pending_review',presented:0};

function withPorts({row={...invite}, roles={alice:'owner',bob:'member'}, withdrawn=[], activeInvite, memberships=[], notices=[], inbox=[]}={}){
  const writes=[];
  const get=(sql,...args)=>{
    if(sql.includes('CASE WHEN')) return roles[args[1]]?{role:roles[args[1]]}:undefined;
    if(sql.includes('WHERE i.room_id=? AND i.id=?')) return {...row};
    if(sql.includes('FROM friendships')) return {matched:1};
    if(sql.includes('i.invitee_id=? AND i.status IN')) return activeInvite;
    if(sql.startsWith('SELECT name FROM rooms')) return {name:'读书组'};
    if(sql.startsWith('SELECT COUNT(*) unread')) return {unread:3};
    assert.fail('Unexpected group read');
  };
  const all=(sql,...args)=>{
    if(sql.includes('ORDER BY a.name,a.id')) return memberships;
    if(sql.startsWith('SELECT * FROM group_announcements')) return notices;
    if(sql.includes('WHERE i.inviter_id=? OR')) {
      assert.deepEqual(args,[member.id,member.id]);
      return inbox;
    }
    if(sql.includes('ORDER BY (i.status=')&&sql.includes('WHERE i.room_id=?')) {
      assert.deepEqual(args,[roomId]);
      return inbox;
    }
    assert.match(sql,/inviter_id=\?/);
    assert.deepEqual(args,[roomId,member.id]);
    return withdrawn;
  };
  const run=(sql,...args)=>{
    writes.push([sql,args]);
    if(sql.startsWith('INSERT INTO group_invites')) {
      row={...invite,id:args[0],room_id:args[1],inviter_id:args[2],invitee_id:args[3],status:args[4],presented:args[5]};
    }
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

test('ordinary member invitations wait for review while an owner invitation is ready to be accepted',()=>{
  for(const [actor,status,presented] of [[member,'pending_review',false],[owner,'pending_acceptance',true]]){
    const {groups,writes}=withPorts();
    const result=groups.invite(actor,roomId,'cara');
    assert.deepEqual([result.changed,result.presented,result.invite.status],[true,presented,status]);
    assert.deepEqual(writes[0][1],[result.invite.id,roomId,actor.id,'cara',status,Number(presented)]);
    assert.equal(writes.length,1);
  }
});

test('repeating a pending invitation returns the same invitation without a second write',()=>{
  const existing={...invite,invitee_id:'cara',status:'pending_acceptance',presented:1};
  const {groups,writes}=withPorts({activeInvite:existing});
  const result=groups.invite(owner,roomId,'cara');
  assert.deepEqual([result.invite.id,result.changed,result.presented],[existing.id,false,true]);
  assert.deepEqual(writes,[]);
});

test('an ordinary group member reads the visible group profile and announcement without writing state',()=>{
  const user={id:'bob',displayName:'Bob',role:'member'};
  const note={id:'n1',author_id:'alice',text:'周五下午讨论',created_at:'2026-12-14T14:00:00Z'};
  const {groups,writes}=withPorts({memberships:[user],notices:[note]});
  assert.deepEqual(groups.detail(member,roomId),{
    room:{id:roomId,name:'读书组',kind:'group',managed:true,unread:3},role:'member',members:[user],
  });
  assert.deepEqual(groups.announcements(member,roomId),[
    {id:'n1',authorId:'alice',text:note.text,createdAt:note.created_at},
  ]);
  assert.deepEqual(writes,[]);
});

test('personal and manager invitation views project only the invite details needed by the UI',()=>{
  const {groups,writes}=withPorts({inbox:[invite]});
  const expected=[{id:'i1',roomId,roomName:'Reading',inviterId:'alice',inviterName:'Alice',userId:'bob',userName:'Bob',status:'pending_review'}];
  assert.deepEqual(groups.personalInvites(member),expected);
  assert.deepEqual(groups.groupInvites(owner,roomId),expected);
  assert.deepEqual(writes,[]);
});

test('promoting and demoting a member record the new role without changing ownership',()=>{
  for(const [role,action,admin] of [['member','promote',1],['admin','demote',0]]){
    const {groups,writes}=withPorts({roles:{alice:'owner',bob:role}});
    assert.deepEqual(groups.member(owner,roomId,member.id,action),{roomId,userId:member.id,withdrawn:[]});
    assert.equal(writes.length,1);
    assert.match(writes[0][0],/^UPDATE managed_group_members SET admin/);
    assert.deepEqual(writes[0][1],[admin,roomId,member.id]);
  }
});

test('rejected invitation stays out of the recipient inbox; repeated rejection does not write',()=>{
  const {groups,writes}=withPorts();
  const first=groups.decide(owner,roomId,invite.id,'reject');
  assert.equal(first.invite.status,'rejected');
  assert.equal(first.presented,false);
  assert.deepEqual(writes[0][1],['rejected',0,invite.id]);
  assert.deepEqual(groups.decide(owner,roomId,invite.id,'reject'),{...first,changed:false});
  assert.equal(writes.length,1);
});

test('an administrator removing an ordinary member reports each withdrawn invitation',()=>{
  const withdrawn=[{...invite,inviter_id:'bob',inviter_name:'Bob',invitee_id:'cara',invitee_name:'Cara',presented:0},
    {...invite,id:'i2',inviter_id:'bob',inviter_name:'Bob',invitee_id:'dana',invitee_name:'Dana',presented:1}];
  const {groups,writes}=withPorts({roles:{alice:'admin',bob:'member'},withdrawn});
  const result=groups.member(owner,roomId,member.id,'remove');
  assert.equal(result.roomId,roomId);
  assert.equal(result.userId,member.id);
  assert.deepEqual(result.withdrawn.map(row=>[row.id,row.userId,row.presented]),[['i1','cara',false],['i2','dana',true]]);
  assert.deepEqual(writes.map(([sql])=>sql.split(' ').slice(0,3).join(' ')),
    ['UPDATE group_invites SET','DELETE FROM managed_group_members','DELETE FROM human_room_reads']);
  assert.ok(writes.every(([,args])=>args[0]===roomId&&args[1]===member.id));
});
