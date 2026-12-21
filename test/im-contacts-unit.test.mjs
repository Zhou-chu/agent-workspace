import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openImContacts} from '../server/im-contacts.mjs';

const alice={id:'alice',name:'Alice',kind:'human'}, bob={id:'bob',name:'Bob',kind:'human'};
const time='2026-12-14T15:00:00Z';
function fixture({relations=[],search=[],rooms=[]}={}){
  let link, roomId, cursor=0, unread=2, fold;
  const operations=[], reads=[];
  const contacts=openImContacts({exec:()=>{},function:(_name,_options,fn)=>{fold=fn;}},{
    get(sql,...args){
      reads.push([sql,...args]);
      if(sql.startsWith('SELECT id,name')) return args[0]==='alice'?alice:bob;
      if(sql.startsWith('SELECT requester')) {assert.deepEqual(args,['alice','bob']);return link ? {...link} : undefined;}
      if(sql.startsWith('SELECT room_id FROM direct_rooms')) return roomId?{room_id:roomId}:undefined;
      if(sql.startsWith('SELECT lo,hi')) return roomId===args[0]?{lo:'alice',hi:'bob'}:undefined;
      if(sql.startsWith('SELECT 1 FROM messages')) return args[1]===5?{}:undefined;
      if(sql.includes('COALESCE')) return {cursor,unread};
      assert.fail('Unexpected contact read');
    },
    all(sql,...args){
      if(sql.includes('instr(')){operations.push(['search',...args]);return search;}
      if(sql.includes('FROM friendships')) return relations;
      if(sql.includes('JOIN members')) { operations.push(['rooms query',...args]); return rooms; }
      assert.fail('Unexpected contact listing');
    },
    run(sql,...args){
      operations.push([sql,...args]);
      if(sql.startsWith('INSERT OR IGNORE')){
        const changes=link?0:1;
        link??={requester:args[2],accepted_at:null};
        return {changes};
      }
      if(sql.startsWith('UPDATE friendships')) link.accepted_at=args[0];
      if(sql.startsWith('INSERT INTO direct_rooms')) roomId=args[0];
      if(sql.startsWith('INSERT INTO human_room_reads')) {cursor=args[2];unread=0;}
      return {changes:1};
    },
    tx:fn=>fn(),requireActor:actor=>actor,requireMembership:(actor,id)=>operations.push(['membership',actor.id,id]),
    reject:(status,message)=>{throw Object.assign(new Error(message),{status});},now:()=>time,
  });
  return {contacts,operations,fold,reads};
}

test('contact lists keep accepted friends and both request directions separate',()=>{
  const {contacts}=fixture({relations:[
    {id:'bob',name:'Bob',accepted_at:time,requester:'alice'},
    {id:'chen',name:'Chen',accepted_at:null,requester:'chen'},
    {id:'dana',name:'Dana',accepted_at:null,requester:'alice'},
  ]});
  assert.deepEqual(contacts.list(alice),{friends:[{id:'bob',name:'Bob'}],incoming:[{id:'chen',name:'Chen'}],outgoing:[{id:'dana',name:'Dana'}]});
});

test('search normalizes ordinary names before calling the directory and keeps contact status',()=>{
  const {contacts,operations,fold}=fixture({search:[{id:'bob',name:'Bob',requester:null}]});
  assert.equal(fold('ＢＯＢ'),'bob');
  assert.deepEqual(contacts.search(alice,'   '),[]);
  assert.deepEqual(contacts.search(alice,' Ｂｏｂ '),[{id:'bob',name:'Bob',status:'none'}]);
  assert.deepEqual(operations,[['search','alice','alice','alice','bob']]);
});

test('reciprocal confirmation opens one stable conversation, regardless of caller order',()=>{
  const {contacts,operations}=fixture();
  assert.equal(contacts.request(alice,bob.id).changed,true);
  assert.equal(contacts.request(bob,alice.id).status,'incoming');
  assert.equal(contacts.accept(bob,alice.id).changed,true);
  assert.equal(contacts.accept(bob,alice.id).changed,false);
  const a=contacts.openDirect(alice,bob.id), b=contacts.openDirect(bob,alice.id);
  assert.equal(a.created,true);
  assert.equal(b.created,false);
  assert.equal(a.id,b.id);
  assert.deepEqual(b.peer,{id:'alice',name:'Alice'});
  assert.equal(contacts.isDirect(a.id),true);
  assert.equal(operations.filter(([sql])=>sql.startsWith('INSERT INTO rooms')).length,1);
});

test('the room list projects unread and room type from one listing query',()=>{
  const {contacts,operations,reads}=fixture({rooms:[
    {id:'study',name:'Study',direct_id:null,managed:1,unread:3},
    {id:'lobby',name:'Lobby',direct_id:null,managed:0,unread:0},
    {id:'dm-bob',name:'Direct conversation',direct_id:'dm-bob',peer_id:'bob',peer_name:'Bob',managed:0,unread:7},
  ]});
  assert.deepEqual(contacts.rooms(alice),[
    {id:'study',name:'Study',kind:'group',managed:true,unread:3},
    {id:'lobby',name:'Lobby',kind:'group',unread:0},
    {id:'dm-bob',name:'Bob',kind:'direct',peer:{id:'bob',name:'Bob'},unread:7},
  ]);
  assert.deepEqual(reads,[],'avoid separate synchronous reads for every sidebar row');
  assert.equal(operations.filter(([name])=>name==='rooms query').length,1);
});

test('a late read acknowledgement does not rewind the saved unread position',()=>{
  const {contacts,operations}=fixture();
  assert.deepEqual(contacts.markRead(alice,'study','5'),{roomId:'study',cursor:'5',unread:0,advanced:true});
  assert.deepEqual(contacts.markRead(alice,'study','0'),{roomId:'study',cursor:'5',unread:0,advanced:false});
  assert.equal(operations.filter(([sql])=>sql.startsWith('INSERT INTO human_room_reads')).length,1);
});

test('directory results preserve incoming, outgoing and accepted identities even if display names match',()=>{
  const {contacts}=fixture({search:[
    {id:'bob',name:'小周',requester:'bob',accepted_at:null},
    {id:'chen',name:'小周',requester:'alice',accepted_at:null},
    {id:'dana',name:'小周',requester:'dana',accepted_at:time},
  ]});
  assert.deepEqual(contacts.search(alice,'小周'),[
    {id:'bob',name:'小周',status:'incoming'},
    {id:'chen',name:'小周',status:'outgoing'},
    {id:'dana',name:'小周',status:'friend'},
  ]);
});

test('a pending friendship does not create a chat before the recipient confirms',()=>{
  const {contacts,operations}=fixture();
  assert.throws(()=>contacts.accept(alice,bob.id),{status:409});
  assert.equal(contacts.request(alice,bob.id).status,'outgoing');
  assert.equal(contacts.request(alice,bob.id).changed,false);
  assert.throws(()=>contacts.accept(alice,bob.id),{status:409});
  assert.throws(()=>contacts.openDirect(alice,bob.id),{status:404});
  assert.equal(operations.some(([query])=>query.startsWith('INSERT INTO rooms')),false);
  assert.equal(contacts.accept(bob,alice.id).changed,true);
  const room=contacts.openDirect(alice,bob.id);
  assert.equal(contacts.visible(alice.id,room.id),true);
  assert.equal(contacts.visible(bob.id,room.id),true);
});

test('marks no additional messages when repeating the same read position',()=>{
  const {contacts,operations}=fixture();
  assert.deepEqual(contacts.markRead(alice,'study','0'),{roomId:'study',cursor:'0',unread:2,advanced:false});
  assert.throws(()=>contacts.markRead(alice,'study','6'),{status:400});
  assert.equal(contacts.markRead(alice,'study','5').advanced,true);
  assert.deepEqual(contacts.markRead(alice,'study','5'),{roomId:'study',cursor:'5',unread:0,advanced:false});
  assert.equal(operations.filter(([step])=>step.startsWith('INSERT INTO human_room_reads')).length,1);
});
