import { timelineMessage } from './chat-model.mjs';

export function renderChatMessage({el,button,iconButton,messageId,presentation,entry,actorName,onReply,onThread,onRetract,pending}){
  const {time,datetime,author,agent,avatar}=presentation;
  const top=el('header',{},el('strong',{},author),
    agent?el('span',{class:'badge'},'Agent'):null,
    time?el('time',{datetime},time):null);
  const content=el('div',{class:'message-content'},top);
  const row={class:'message','data-message':messageId};
  if(entry.tombstone){
    content.append(el('p',{class:'muted'},'消息已撤回'));
    return el('li',row,content);
  }
  if(entry.replyTo) content.append(el('div',{class:'muted'},'回复消息'));
  if(entry.mentions.length) content.append(el('div',{class:'statuses'},...entry.mentions.map(id=>el('span',{class:'badge'},'@'+actorName(id)))));
  if(entry.body) content.append(el('p',{class:'body'},entry.body));
  if(entry.attachment){
    const {kind,name,src}=entry.attachment;
    if(kind==='image') content.append(el('img',{class:'chat-image',alt:name,src,loading:'lazy'}));
    if(kind==='file') content.append(el('a',{href:src,download:''},'下载 '+name));
    if(kind==='voice') content.append(el('audio',{src,controls:'',preload:'metadata','aria-label':'语音消息'}));
  }
  const actions=el('div',{class:'row message-actions'},iconButton('回复','reply',()=>onReply(entry.replyTo??messageId),{class:'subtle reply'},true));
  if(entry.threadAction) actions.append(iconButton('查看线程','thread',onThread,{class:'subtle reply'},true));
  if(entry.retractPath) actions.append(button('撤回',event=>onRetract(event.currentTarget),{
    class:'subtle','aria-label':'撤回','data-retract':messageId,...(pending?{disabled:''}:{}),
  }));
  content.append(actions);
  return el('li',row,el('div',{class:'avatar','aria-hidden':'true'},avatar),content);
}

export function createChatMessageRenderer({
  el,button,iconButton,path,roomId,userId,modern,thread,actorName,onReply,onThread,
  retractions,post,refresh,onError,findControl,
}){
  return (message,presentation)=>{
    const messageId=message.id;
    const entry=timelineMessage(message,{path,userId,modern,thread});
    return renderChatMessage({
      el,button,iconButton,messageId,presentation,entry,actorName,onReply,
      onThread:()=>onThread(message),
      pending:entry.retractPath&&retractions.pending(messageId),
      onRetract:control=>retractions.retract({
        roomId,messageId,control,send:()=>post(entry.retractPath,{}),refresh,onError,
        findControl:()=>findControl(messageId),
      }),
    });
  };
}
