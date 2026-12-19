import { mentionFocusTarget } from './chat-model.mjs';

export function createChatMentionView({document,el,button,iconButton,draft,knownActors,refreshMembers}){
  const selected = el('div', { class: 'mention-chips', 'aria-label': '将提醒的成员' });
  const choices = el('div', { id: 'mention-picker', class: 'mention-panel', hidden: '' });
  function setMentionPicker(open, restoreFocus = false) {
    choices.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) choices.querySelector('button')?.focus();
    else if (restoreFocus) toggle.focus();
  }
  const toggle = iconButton('@ 选择成员', 'at', () => {
    const opening = choices.hidden;
    setMentionPicker(opening, true);
    if (opening) void refreshMembers();
  }, { class: 'composer-mention', 'aria-controls': 'mention-picker', 'aria-expanded': 'false' });
  let members = [];
  const agentsById = new Map(knownActors.map(item => [item.id, item]));
  const selectedActorName = id => agentsById.get(id)?.name ?? id;
  function paintSelectedMentions() {
    selected.replaceChildren(...[...draft.mentions].map(id => button(`@${selectedActorName(id)} ×`, () => {
      draft.mentions.delete(id);
      paintMentions();
      toggle.focus();
    }, { class: 'chip', 'aria-label': `移除对 ${selectedActorName(id)} 的提醒` })));
  }
  function paintMentions() {
    const previousMemberFocus = choices.contains(document.activeElement) ? document.activeElement.dataset.member : null;
    const shouldRestoreMember = !choices.hidden && (previousMemberFocus || document.activeElement === toggle);
    paintSelectedMentions();
    choices.replaceChildren(...members.map(actor => button(`@${actor.name}`, event => {
      if (draft.mentions.has(actor.id)) draft.mentions.delete(actor.id); else draft.mentions.add(actor.id);
      event.currentTarget.setAttribute('aria-pressed', String(draft.mentions.has(actor.id)));
      paintSelectedMentions();
    }, { 'aria-pressed': String(draft.mentions.has(actor.id)), 'data-member': actor.id })));
    if (!members.length) choices.append(el('span', { class: 'muted' }, '暂无可提及的成员'));
    if (shouldRestoreMember) {
      const controls = [...choices.querySelectorAll('button')];
      mentionFocusTarget(controls,previousMemberFocus,toggle).focus();
    }
  }
  function setMembers(next){
    members=next;
    const ids=new Set(next.map(actor=>actor.id));
    for(const id of draft.mentions) if(!ids.has(id)) draft.mentions.delete(id);
    for(const actor of next) agentsById.set(actor.id,actor);
    paintMentions();
  }
  return {selected,choices,toggle,setOpen:setMentionPicker,paint:paintMentions,setMembers,actorName:selectedActorName};
}
