import {createGroupFriendLoader} from './chat-model.mjs';
import {submitGroupCreation} from './managed-groups.mjs';

/** Group creation owns its form lifecycle; an old receipt cannot navigate current chat. */
export function createChatGroupForm({
  el,button,iconButton,field,notice,mount,managed,inviterId,api,post,
  active,readEpoch,rememberRoom,selectRoom,refreshRooms,paintRooms,
}) {
  const name = el('input', { required: '', maxlength: managed?'120':'80' });
  const info = notice('alert');
  const friends=el('fieldset',{class:'group-create-friends'});
  const loadFriends=createGroupFriendLoader({
    active:()=>active()&&!mount.hidden,
    lookup:()=>api('/api/contacts'),
    loading:()=>friends.replaceChildren(el('legend',{},'邀请好友'),el('p',{role:'status'},'正在载入好友…')),
    show:available=>friends.replaceChildren(el('legend',{},'邀请好友'),
      available.length?el('div',{class:'group-create-choices'},...available.map(friend=>{
        const pick=el('input',{type:'checkbox',name:'group-friend',value:friend.id});
        return el('label',{},pick,el('span',{},friend.name));
      })):el('p',{class:'muted'},'暂无好友，可创建后再邀请。')),
    report:error=>friends.replaceChildren(el('legend',{},'邀请好友'),
      el('p',{role:'alert'},'未能载入好友：'+error.message),
      button('重试加载好友',()=>{void loadFriends();},{class:'subtle'})),
  });
  let formGeneration=0;
  const submit = el('button', { type: 'submit', class: 'primary' }, '创建');
  const add = el('form', { class: 'inline-form', onsubmit: async event => {
    event.preventDefault();
    if(submit.disabled) return;
    submit.disabled = true;
    const generation=formGeneration;
    const epoch=readEpoch();
    const current=()=>active()&&epoch===readEpoch()&&generation===formGeneration&&!mount.hidden;
    try {
      info.textContent='';
      const invitees=Array.from(friends.querySelectorAll('input:checked'),input=>input.value);
      const result=await submitGroupCreation({
        post,name:name.value,managed:managed,inviterId,
        invitees,active:active,current,
      });
      if(!active()) return;
      const {room}=result;
      rememberRoom(room);
      if(result.stale||!current()) {
        paintRooms();
        void refreshRooms();
        return;
      }
      if(result.failed) {
        info.textContent=result.notice;
        name.value='';
        for(const input of friends.querySelectorAll('input:checked')) input.checked=false;
        paintRooms();
        void refreshRooms();
        return;
      }
      name.value='';
      mount.hidden=true;
      createToggle.setAttribute('aria-expanded','false');
      selectRoom(room.id);
      void refreshRooms();
    } catch (error) { if(current()) info.textContent = error.message; }
    finally { submit.disabled = false; }
  } }, field('群聊名称', name), managed?friends:null, submit, info);
  const createToggle = iconButton('新建群聊', 'plus', () => {
    formGeneration++;
    mount.hidden = !mount.hidden;
    createToggle.setAttribute('aria-expanded', String(!mount.hidden));
    if (!mount.hidden) {name.focus();if(managed) void loadFriends();}
  }, { class: 'icon-button', 'aria-expanded': 'false' });
  mount.hidden=true;
  mount.replaceChildren(add);
  return {toggle:createToggle};
}
