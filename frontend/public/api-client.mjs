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
  if(roomEvents.has(event?.type)&&typeof event.roomId==='string') return {type:event.type,roomId:event.roomId};
  return null;
}

export function createApiClient({fetchImpl=globalThis.fetch}={}) {
  async function api(path, options={}) {
    const response=await fetchImpl(path,{
      credentials:'same-origin',cache:'no-store',method:options.method??'GET',
      headers:options.headers??(options.data?{'Content-Type':'application/json',Accept:'application/json'}:{Accept:'application/json'}),
      body:options.raw??(options.data?JSON.stringify(options.data):undefined),
    });
    const data=await response.json().catch(()=>null);
    if(!response.ok) {
      const error=new Error(data?.error??`服务返回 ${response.status}`);
      error.status=response.status;
      throw error;
    }
    if(!data) throw new Error('服务返回了无法读取的内容');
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
