const roomEvents=new Set(['room.changed','read.changed','group-membership.changed']);
const directoryEvents=new Set(['contacts.changed','group-invites.changed']);

export function imSocketUrl(location) {
  const url=new URL('/ws',location);
  url.protocol=url.protocol==='https:'?'wss:':'ws:';
  return url;
}

export function readRealtimeEvent(data) {
  if(typeof data!=='string') return null;
  let event;
  try { event=JSON.parse(data); } catch { return null; }
  if(directoryEvents.has(event?.type)) return {type:event.type};
  if(roomEvents.has(event?.type)&&typeof event.roomId==='string'&&event.roomId.trim().length>0) return {type:event.type,roomId:event.roomId};
  return null;
}

// Keep socket lifetime separate from DOM/view state. A retired connection cannot
// refresh a later session or reconnect after logout.
export function createImConnection({location,connect,onOpen,onEvent,schedule=setTimeout,cancel=clearTimeout}) {
  let socket;
  let pending;
  let handshake;
  let running=false;
  let connected=false;
  let failures=0;

  function scheduleRetry() {
    if(!running) return;
    const retry={};
    pending=retry;
    retry.id=schedule(()=>{
      if(pending!==retry||!running) return;
      pending=undefined;
      open();
    },Math.min(3000,200*2**failures++));
  }

  function clearHandshake() {
    if(handshake!==undefined) cancel(handshake);
    handshake=undefined;
  }

  function open() {
    const url=imSocketUrl(location);
    let current;
    try {
      current=socket=connect(url);
    } catch {
      scheduleRetry();
      return;
    }
    let opened=false;
    handshake=schedule(()=>{
      if(socket!==current||opened) return;
      handshake=undefined;
      socket=undefined;
      current.close();
      scheduleRetry();
    },10000);
    current.addEventListener('open',()=>{
      if(socket!==current||opened) return;
      opened=true;
      connected=true;
      clearHandshake();
      failures=0;
      onOpen();
    });
    current.addEventListener('message',({data})=>{
      if(socket!==current||!opened) return;
      const event=readRealtimeEvent(data);
      if(event) onEvent(event);
    });
    current.addEventListener('close',()=>{
      if(socket!==current) return;
      connected=false;
      clearHandshake();
      socket=undefined;
      scheduleRetry();
    });
  }

  return {
    isConnected:()=>connected,
    start() {
      if(running) return;
      running=true;
      open();
    },
    stop() {
      running=false;
      connected=false;
      clearHandshake();
      if(pending) cancel(pending.id);
      pending=undefined;
      const current=socket;
      socket=undefined;
      failures=0;
      current?.close();
    },
  };
}

export function createApiClient({fetchImpl=globalThis.fetch}={}) {
  async function api(path, options={}) {
    const method=options.method??'GET';
    const response=await fetchImpl(path,{
      credentials:'same-origin',cache:'no-store',method,
      headers:options.headers??(options.data?{'Content-Type':'application/json',Accept:'application/json'}:{Accept:'application/json'}),
      body:options.raw??(options.data?JSON.stringify(options.data):undefined),
    });
    const data=await response.json().catch(()=>null);
    if(!response.ok) {
      const description=typeof data?.error==='string' ? data.error.trim() : '';
      const error=new Error(description||`服务返回 ${response.status}`);
      error.status=response.status;
      throw error;
    }
    const permitsArray=['GET','HEAD'].includes(method.toUpperCase());
    if(data===null||typeof data!=='object'||(!permitsArray&&Array.isArray(data))) {
      throw new Error('服务返回了无法读取的内容');
    }
    return data;
  }

  return {
    api,
    post(path,data) { return api(path,{method:'POST',data}); },
    uploadAttachment(path,file,kind,id) {
      return api(path,{method:'POST',raw:file,headers:{
        'Content-Type':file.type||'application/octet-stream','X-AgentChat-Media-Kind':kind,
        'X-AgentChat-File-Name':encodeURIComponent(file.name),'X-AgentChat-Request-Id':id,
      }});
    },
  };
}
