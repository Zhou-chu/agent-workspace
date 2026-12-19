import {roomPresentation} from './chat-model.mjs';

/** A room refresh must not strand keyboard focus or move it out of a draft. */
export function createChatRoomListView({document,el,iconButton,rows,onSelect,onEmptyFocus}) {
  function paint(rooms,currentId,modern) {
    const previous=document.activeElement;
    const focused=rows.contains(previous)?previous.dataset.room:null;
    const controls=new Map();
    rows.replaceChildren(...rooms.map((room,index)=>{
      const {name,glyph,current,unread,badgeId,badge,accessibleCount}=roomPresentation(room,index,currentId);
      const control=iconButton(name,glyph,()=>onSelect(room.id),{
        class:'room','data-room':room.id,'aria-current':current,'aria-describedby':badgeId,
      },true);
      controls.set(room.id,control);
      if(unread) control.append(el('span',{class:'room-unread','data-unread':unread,'aria-hidden':'true'},badge));
      return el('div',{},control,unread?el('span',{id:badgeId,hidden:''},accessibleCount):null);
    }));
    if(!rooms.length) rows.append(el('p',{class:'empty'},modern?'暂无会话。':'此账户没有可访问的群聊。'));
    if(!focused) return;
    const next=controls.get(focused)??controls.get(currentId)??controls.values().next().value;
    if(next) next.focus({preventScroll:true});
    else onEmptyFocus();
  }
  return {paint};
}
