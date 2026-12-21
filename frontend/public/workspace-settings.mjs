export function renderWorkspaceSettings(target,{el,button,field,notice,pageFrame,session,active,sessionCurrent,theme,signOut,showLogin,inviteHuman}) {
  const info = notice('alert');
  const page = pageFrame(target, '设置');
  const choice = el('select', { onchange: () => theme.set(choice.value) },
    ...[['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']].map(([value, label]) => el('option', { value }, label)));
  choice.value = theme.get();
  const logout=button('退出登录',async()=>{
    if(logout.disabled) return;
    logout.disabled=true;
    info.textContent='';
    try {
      await signOut();
      if(sessionCurrent()) showLogin();
    } catch(error) {
      if(active()) info.textContent=error.message;
    } finally {logout.disabled=false;}
  });
  page.append(el('div', { class: 'inline-form' },
    el('h2', {}, '当前账户'), el('p', {}, session.user.name),
    field('本设备主题', choice),
    logout, info));
  if(session.imRealtime&&session.user.id==='owner') {
    const panel=el('div',{class:'inline-form',hidden:''});
    const invite=button('添加真人成员',()=>{panel.hidden=!panel.hidden;if(!panel.hidden) name.focus();});
    const name=el('input',{required:'',maxlength:'80'});
    const feedback=notice('status');
    const send=el('button',{type:'submit',class:'primary'},'生成成员密钥');
    panel.append(el('form',{onsubmit:async event=>{
      event.preventDefault();
      if(send.disabled) return;
      send.disabled=true;
      feedback.replaceChildren();
      try {
        const submitted=name.value;
        const token=await inviteHuman(submitted);
        if(token===null||!active()) return;
        if(name.value===submitted) name.value='';
        feedback.replaceChildren(el('p',{},'仅在此显示，请通过可信渠道交给成员。'),
          el('code',{'data-testid':'human-invitation',class:'secret'},token),
          button('隐藏成员密钥',()=>feedback.replaceChildren()));
      } catch(error) {if(active()) feedback.textContent=error.message;}
      finally {send.disabled=false;}
    }},field('真人显示名称',name),send),feedback);
    page.append(invite,panel);
  }
}
