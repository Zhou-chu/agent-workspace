import { createAttachmentSender, requireAttachmentReceipt } from './chat-model.mjs';

export function createAttachmentStatusView({document,el,button,panel,focusComposer}) {
  const rows=new Map();
  function getRow(id) {
    const existing=rows.get(id);
    if(existing) return existing;
    const row=el('div',{class:'row',tabindex:'-1'});
    rows.set(id,row);
    panel.append(row);
    return row;
  }
  function ownsFocus(row) {return row.contains(document.activeElement);}
  return {
    pending(id,name) {
      const row=getRow(id);
      const restore=ownsFocus(row);
      row.replaceChildren(el('span',{},'正在发送：'+name));
      if(restore) row.focus({preventScroll:true});
    },
    confirmed(id) {
      const row=rows.get(id);
      if(!row) return;
      const restore=ownsFocus(row);
      row.remove();
      rows.delete(id);
      if(restore) focusComposer();
    },
    unconfirmed(error,again,id,name) {
      const row=getRow(id);
      const restore=ownsFocus(row);
      const retry=button('重试附件',again,{class:'subtle','aria-label':'重试附件：'+name});
      row.replaceChildren(el('span',{},'未确认附件发送：'+name+'。'+error.message),retry);
      if(restore) retry.focus({preventScroll:true});
    },
  };
}

export function createChatAttachmentControls({
  document,el,button,focusComposer,roomPath,roomId,current,nextRequestId,uploadAttachment,refresh,onExpired,onRefreshError,
}){
  const panel=el('div',{'aria-live':'polite'});
  const status=createAttachmentStatusView({document,el,button,panel,focusComposer});
  const send=createAttachmentSender({
    current,nextRequestId,refresh,onExpired,onRefreshError,
    upload:async(file,kind,id)=>requireAttachmentReceipt(await uploadAttachment(roomPath+'/attachments',file,kind,id),roomId,kind,file),
    onPending:status.pending,onConfirmed:status.confirmed,onUnconfirmed:status.unconfirmed,
  });
  function picker(label,kind,accept) {
    const input=el('input',{type:'file','aria-label':label,accept,onchange:event=>{
      const control=event.currentTarget,file=control.files[0];
      control.value='';
      void send(file,kind);
    }});
    return el('label',{class:'media-picker'},label,input);
  }
  return {panel,send,
    image:picker('发送图片','image','image/png,image/jpeg,image/webp,image/gif'),
    file:picker('发送文件','file')};
}
