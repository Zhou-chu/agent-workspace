// Test-only transport. No credentials, backend, persistence or fallback network.
export const fixtureOrigin = 'https://agentchat-fixture.invalid';

export function createProtocolMock(fixtures,{empty=false}={}) {
  const session=fixtures.Session;
  const roomPath='/api/rooms/'+encodeURIComponent(fixtures.RealtimeEvent.roomId);
  const messagePath=roomPath+'/messages';
  const membersPath=roomPath+'/members';
  const readPath=roomPath+'/read';
  const reads=new Set(['/api/session','/api/rooms',messagePath,membersPath]);
  let expired=false;
  let unavailable=false;
  let historyResponse;
  const sockets=[];
  return {
    sockets,
    expireSession(){expired=true;},
    setUnavailable(value){unavailable=value;},
    setHistoryResponse(producer){historyResponse=producer;},
    async fetch(path,{method='GET'}={}) {
      const url=new URL(path,fixtureOrigin);
      if(url.origin!==fixtureOrigin||!((method==='GET'&&reads.has(url.pathname))||(method==='POST'&&url.pathname===readPath))){
        throw new Error(`Unhandled frontend fixture ${method} ${path}`);
      }
      if(expired) return Response.json(fixtures.Error,{status:401});
      if(unavailable) return Response.json({error:'Fixture service unavailable'},{status:503});
      if(url.pathname==='/api/session') return Response.json(session);
      if(url.pathname==='/api/rooms') return Response.json(fixtures.Rooms);
      if(url.pathname===membersPath) return Response.json(fixtures.RoomMembers);
      if(url.pathname===readPath) return Response.json(fixtures.ReadReceipt);
      const after=url.searchParams.get('after');
      if(historyResponse) return Response.json(historyResponse(after));
      const cursor=after??'0';
      if(!/^[0-9]{1,16}$/.test(cursor)||!Number.isSafeInteger(Number(cursor))) {
        return Response.json({error:'Invalid pagination'},{status:400});
      }
      return Response.json(empty||Number(cursor)>=Number(fixtures.MessagePage.nextCursor)
        ? {messages:[],nextCursor:cursor,hasMore:false}
        : fixtures.MessagePage);
    },
    connect(url) {
      if(url.pathname!=='/ws') throw new Error('Unhandled frontend socket '+url.pathname);
      const socket=new EventTarget();
      socket.open=()=>socket.dispatchEvent(new Event('open'));
      socket.close=()=>socket.dispatchEvent(new Event('close'));
      socket.emitFixture=()=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(fixtures.RealtimeEvent)}));
      sockets.push(socket);
      return socket;
    },
  };
}
