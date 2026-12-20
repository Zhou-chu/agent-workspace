import { createContactSearch, readContactSearchReceipt, readContactListReceipt, contactAction, createContactActions } from './chat-model.mjs';

export function createChatContactsPanel({document,el,button,iconButton,notice,listRows,field,api,post,active,openDirect,readNavigation,refreshRooms}) {
  const panel = el('section', {id:'chat-contacts', class:'contact-panel', 'aria-label':'联系人', hidden:''});
  const info = notice('status');
  const lists = el('div', {class:'contact-sections'});
  const results = el('div', {class:'contact-sections'});
  const query = el('input',{type:'search',maxlength:'80',required:''});
  const submit = el('button',{type:'submit',class:'subtle'},'搜索');
  const listNotice=notice('status');
  const retryList=button('重试联系人列表',()=>{
    if(!refreshState.pending) void refresh();
  },{class:'subtle'});
  const listFeedback=el('div',{hidden:''},listNotice,retryList);
  let contacts = {friends:[],incoming:[],outgoing:[]};
  let refreshState = {pending:false,queued:false};
  const opened = () => active() && !panel.hidden;
  const report = error => {if(opened()) info.textContent=error.message;};
  const actions=createContactActions({
    post,active:opened,openDirect,readNavigation,refreshRooms,showNotice:text=>{info.textContent=text;},report,refresh,
  });
  const restoreAction = (container, render) => {
    const focused = container.contains(document.activeElement) ? document.activeElement : null;
    const id = focused?.dataset.contact;
    render();
    if(id) [...container.querySelectorAll('button')].find(node=>node.dataset.contact===id)?.focus({preventScroll:true});
  };
  function item(person, status) {
    const action = contactAction(status);
    return el('div',{class:'contact-item'},el('span',{},person.name),
      action ? button(action.label, async event=>{
        const control=event.currentTarget;
        control.disabled=true;
        try {await actions.run(status,person.id);}
        finally {control.disabled=false;}
      },{class:'subtle','data-contact':person.id}) :
      status==='outgoing' ? el('span',{class:'muted'},'等待确认') : null);
  }
  function panelGroup(title, people, status, empty) {
    return el('section',{},el('h3',{},title),listRows(people,person=>item(person,status??person.status),empty));
  }
  function paintContacts() {
    restoreAction(lists,()=>lists.replaceChildren(
      panelGroup('收到的申请',contacts.incoming,'incoming','暂无申请'),
      panelGroup('发出的申请',contacts.outgoing,'outgoing','暂无申请'),
      panelGroup('好友',contacts.friends,'friend','暂无好友')));
  }
  const directorySearch = createContactSearch({
    active:opened,
    lookup:async keyword=>readContactSearchReceipt(await api('/api/contacts/search?'+new URLSearchParams({q:keyword}))),
    render:people=>restoreAction(results,()=>results.replaceChildren(panelGroup('搜索结果',people,null,'未找到用户'))),
    report,
    setBusy:busy=>{submit.disabled=busy;},
    clear:()=>{results.replaceChildren();info.textContent='';},
  });
  async function refresh() {
    if(!opened()) return;
    const attempt=refreshState;
    const current=()=>attempt===refreshState&&opened();
    if(attempt.pending){attempt.queued=true;return;}
    attempt.pending=true;
    try {
      const receipt=await api('/api/contacts');
      // A relationship change received during this read supersedes its snapshot.
      if(!current()||attempt.queued) return;
      const next=readContactListReceipt(receipt);
      if(JSON.stringify(next)!==JSON.stringify(contacts)||!lists.childElementCount) {contacts=next;paintContacts();}
      const restoreFocus=document.activeElement===retryList;
      listFeedback.hidden=true;
      if(restoreFocus) query.focus({preventScroll:true});
      void directorySearch.refresh();
    } catch {
      if(current()&&!attempt.queued) {
        listNotice.textContent=lists.childElementCount
          ? '联系人列表未刷新，仍显示上次加载的联系人。'
          : '无法加载联系人列表。';
        listFeedback.hidden=false;
      }
    } finally {
      attempt.pending=false;
      if(current()&&attempt.queued){attempt.queued=false;void refresh();}
    }
  }
  const toggle = iconButton('联系人','people',()=>{
    if(opened()){close();return;}
    panel.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    query.focus();
    void refresh();
  },{class:'icon-button','aria-expanded':'false','aria-controls':panel.id});
  function close() {
    refreshState={pending:false,queued:false};
    actions.retireView();
    panel.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    query.value='';
    listFeedback.hidden=true;
    directorySearch.reset();
  }
  query.addEventListener('input',()=>directorySearch.edit(query.value));
  panel.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.stopPropagation();close();toggle.focus();}
  });
  panel.append(el('form',{class:'contact-search',onsubmit:async event=>{
    event.preventDefault();
    info.textContent='';
    await directorySearch.submit(query.value);
  }},field('搜索用户',query),submit),info,results,listFeedback,lists);
  return {toggle,panel,refresh,close};
}
