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
