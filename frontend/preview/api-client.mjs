// Pure browser-memory preview; no backend, credentials, persistence or transport.
export const previewMode = true;
const stamp = '2026-11-28T12:00:00.000Z';
const me = {id:'owner',kind:'human',name:'演示用户',ownerId:null,enabled:true};
const peer = {id:'demo-peer',kind:'human',name:'林同学（示例）',ownerId:null,enabled:true};
const agent = {id:'demo-agent',kind:'agent',name:'整理助手（模拟）',ownerId:me.id,enabled:true};
const room = {id:'demo-group',name:'产品讨论（示例）',kind:'group',managed:true,unread:0};
const projectRoom={id:'demo-project',name:'项目协作（示例）',kind:'group',managed:false,unread:2};
const designRoom={id:'demo-design',name:'设计评审（示例）',kind:'group',managed:false,unread:0};
const direct = {id:'demo-direct',name:peer.name,kind:'direct',peer:{id:peer.id,name:peer.name},unread:0};
const message = (id,roomId,author,body,createdAt=stamp)=>({
  id,roomId,authorId:author.id,authorName:author.name,authorKind:author.kind,body,mentions:[],replyTo:null,taskRef:null,createdAt,
});
function error(status,text) { return Object.assign(new Error(text),{status}); }

// The scenarios are synthetic and explicitly named. Each loaded tab gets its own memory.
export function createPreviewApi(scenario='normal') {
  let session = scenario!=='expired';
  let failed = scenario==='error';
  const rooms = scenario==='empty'?[]:[room,projectRoom,designRoom,direct].map(value=>structuredClone(value));
  const rows = scenario==='empty'?[]:[
    message('demo-message-1',room.id,peer,'这里是设计验收区，示例消息不会发送给任何真实用户。'),
    message('demo-message-2',room.id,agent,'这是预置的模拟回复，不代表 Agent 已接入。'),
    message('demo-message-4',room.id,peer,'这轮先统一工作区的导航和会话布局。项目进度放在频道里，私聊留给直接沟通。','2026-11-28T12:06:00.000Z'),
    message('demo-message-5',room.id,agent,'建议把工作区搜索放在顶栏，保留频道内消息搜索。文件、成员和线程按需打开，不占用主消息流。','2026-11-28T12:08:00.000Z'),
    message('demo-message-6',room.id,peer,'好的，先用桌面和平板验证阅读空间，再检查手机上切换会话、回复以及返回列表。','2026-11-28T12:12:00.000Z'),
    message('demo-message-7',projectRoom.id,peer,'这里集中记录示例项目进展。','2026-11-28T12:15:00.000Z'),
    message('demo-message-8',designRoom.id,peer,'欢迎在此讨论界面布局。','2026-11-28T12:15:00.000Z'),
    message('demo-message-3',direct.id,peer,'你好！可以试用私聊、发送与撤回。'),
  ];
  const tasks = scenario==='empty'?[]:[{id:'demo-task',roomId:room.id,title:'确认前端布局',description:'检查桌面和窄屏布局。',assigneeId:null,status:'open',version:1,createdAt:stamp,dependencyIds:[]}];
  const decisions = scenario==='empty'?[]:[{id:'demo-decision',roomId:room.id,authorId:me.id,ownerId:me.id,taskRef:null,messageRef:null,question:'选择示例页面主题',options:['浅色','深色'],status:'pending',response:null,createdAt:stamp}];
  const receipts = new Map();
  let sequence = 0;
  const next = prefix=>prefix+'-'+(++sequence);
  return async function api(path,{method='GET',data}={}) {
    const url = new URL(path,'https://demo.invalid');
    if(url.origin!=='https://demo.invalid'||!path.startsWith('/api/')) throw error(404,'演示不支持该路径');
    const route = url.pathname, pieces=route.split('/');
    if (route==='/api/session'&&method==='GET') {
      if(!session) throw error(401,'演示会话已失效');
      return {user:{...me},agents:scenario==='empty'?[]:[{...agent}],imRealtime:true,managedGroups:true};
    }
    if(!session) throw error(401,'演示会话已失效');
    if(route==='/api/logout'&&method==='POST') {session=false;return {ok:true};}
    if(route==='/api/rooms'&&method==='GET') {
      if(failed) {failed=false;throw error(503,'模拟服务暂时不可用，请重试');}
      return {rooms:structuredClone(rooms)};
    }
    if(route==='/api/agents'&&method==='GET') return {agents:scenario==='empty'?[]:[{...agent}]};
    if(route==='/api/hosts'&&method==='GET') return {hosts:[]};
    const person={id:peer.id,name:peer.name};
    if(route==='/api/contacts'&&method==='GET') return {friends:scenario==='empty'?[]:[person],incoming:[],outgoing:[]};
    if(route==='/api/contacts/search'&&method==='GET') return {people:scenario==='empty'||!person.name.includes(url.searchParams.get('q')??'')?[]:[{...person,status:'friend'}]};
    if(route==='/api/direct'&&method==='POST'&&data?.humanId===peer.id&&rooms.some(item=>item.id===direct.id)) return {room:structuredClone(direct)};
    if(route==='/api/im/group-invites'&&method==='GET') return {invites:[]};
    if(pieces[2]==='im'&&pieces[3]==='groups'&&pieces[4]===room.id&&method==='GET'&&rooms.some(item=>item.id===room.id)) {
      if(pieces.length===5) return {room:structuredClone(room),role:'owner',members:[{id:me.id,displayName:me.name,role:'owner'},{id:peer.id,displayName:peer.name,role:'member'}]};
      if(pieces[5]==='announcements') return {announcements:[{id:'demo-announcement',authorId:me.id,text:'此处为纯演示，所有数据在本浏览器标签页内。',createdAt:stamp}]};
      if(pieces[5]==='invites') return {invites:[]};
    }
    if(pieces[2]==='rooms'&&rooms.some(item=>item.id===pieces[3])) {
      const id=pieces[3];
      if(pieces[4]==='members'&&method==='GET') return {members:[{...me},{...peer}]};
      if(pieces[4]==='read'&&method==='POST') return {roomId:id,cursor:data.cursor,unread:0};
      if(pieces[4]==='messages'&&pieces.length===5&&method==='GET') {
        const thread=url.searchParams.get('thread');
        const all=rows.filter(item=>item.roomId===id&&(!thread||item.id===thread||item.replyTo===thread));
        const after=Math.max(0,Number(url.searchParams.get('after'))||0);
        const page=all.slice(after,after+60);
        return {messages:structuredClone(page),nextCursor:String(after+page.length),hasMore:after+page.length<all.length};
      }
      if(pieces[4]==='messages'&&pieces.length===5&&method==='POST') {
        if(typeof data?.body!=='string'||!data.body.trim()) throw error(400,'请输入消息');
        const key=id+':'+data.clientRequestId;
        if(receipts.has(key)) return structuredClone(receipts.get(key));
        const item=message(next('demo-message-new'),id,me,data.body.trim(),new Date().toISOString());
        item.replyTo=data.replyTo??null;item.mentions=[...(data.mentions??[])];rows.push(item);
        const receipt={message:item};receipts.set(key,receipt);return structuredClone(receipt);
      }
      if(pieces[4]==='messages'&&pieces[6]==='retract'&&method==='POST') {
        const item=rows.find(entry=>entry.roomId===id&&entry.id===pieces[5]&&entry.authorId===me.id);
        if(!item) throw error(404,'未找到可撤回的演示消息');
        item.retractedAt=new Date().toISOString();item.body='';return {message:structuredClone(item)};
      }
    }
    if(route==='/api/tasks'&&method==='GET') return {tasks:structuredClone(tasks)};
    if(route==='/api/tasks'&&method==='POST'&&rooms.some(item=>item.id===data?.roomId)&&data.title?.trim()) {
      const task={id:next('demo-task'),roomId:data.roomId,title:data.title,description:data.description??'',assigneeId:data.assigneeId??null,status:'open',version:1,createdAt:new Date().toISOString(),dependencyIds:[]};
      tasks.push(task);return {task:structuredClone(task)};
    }
    if(pieces[2]==='tasks'&&pieces.length===4&&method==='PATCH') {
      const task=tasks.find(item=>item.id===pieces[3]);
      if(!task||task.version!==data.expectedVersion) throw error(409,'演示任务已更新');
      task.status=data.status;task.version++;return {task:structuredClone(task)};
    }
    if(pieces[2]==='tasks'&&pieces[4]==='artifacts'&&method==='GET') return {artifacts:[]};
    if(route==='/api/decisions'&&method==='GET') return {decisions:structuredClone(decisions)};
    if(pieces[2]==='decisions'&&pieces[4]==='resolve'&&method==='POST') {
      const value=decisions.find(item=>item.id===pieces[3]);
      if(!value||!value.options.includes(data?.response)) throw error(400,'请选择演示选项');
      value.status='resolved';value.response=data.response;return {decision:structuredClone(value)};
    }
    throw error(501,'当前纯前端演示不支持此操作；没有提交任何真实数据');
  };
}
const requested=typeof location==='undefined'?'normal':new URLSearchParams(location.search).get('scenario');
export const api=createPreviewApi(['empty','error','expired'].includes(requested)?requested:'normal');
