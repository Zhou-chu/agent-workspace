/** Manage a single reply target without touching the draft or its reminders. */
export function createChatReplyView({el,button,draft,thread,findMessage,focusInput,exitThread}) {
  const panel=el('div',{class:'row'});
  function paint(){
    if(!draft.replyTo){panel.replaceChildren();return;}
    const id=draft.replyTo;
    const original=findMessage(id)??(thread?.id===id?thread:null);
    const name=original?.authorName??'消息';
    panel.replaceChildren(el('span',{class:'muted'},`回复 ${name}（不自动 @）`),
      button('取消回复',()=>{
        if(thread){exitThread();return;}
        draft.replyTo=null;
        paint();
        focusInput();
      },{class:'subtle'}));
  }
  function select(id){
    draft.replyTo=id;
    paint();
    focusInput();
  }
  return {panel,paint,select};
}
