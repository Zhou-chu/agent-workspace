import { stateLabel } from './chat-model.mjs';

export function renderDecisionCard(decision,{el,button,notice,roomName,active,submit}) {
  const feedback=notice('alert'),actions=el('div',{class:'row'});
  const badge=el('span',{class:'badge','aria-live':'polite'},stateLabel(decision.status));
  const selected=el('p',decision.response==null?{hidden:''}:{},decision.response==null?'':'已选：'+decision.response);
  let pending=false;
  const disable=value=>{for(const item of actions.children) item.disabled=value;};
  if(['open','pending'].includes(decision.status)) {
    for(const choice of decision.options??[]) actions.append(button(String(choice),async()=>{
      if(pending||!active()) return;
      pending=true;disable(true);feedback.textContent='';
      try {
        const receipt=(await submit(decision.id,choice))?.decision;
        if(!active()) return;
        if(receipt?.id!==decision.id||receipt.status!=='resolved'||receipt.response!==choice) {
          throw new Error('决定回执未确认，请先刷新核对。');
        }
        badge.textContent=stateLabel(receipt.status);
        selected.textContent='已选：'+receipt.response;
        selected.hidden=false;
        actions.replaceChildren();
      } catch(error) {
        if(active()) feedback.textContent=error.message;
      } finally {
        pending=false;disable(false);
      }
    }));
  }
  return el('div',{class:'stack'},
    el('div',{class:'row'},el('h2',{},decision.question),badge),
    selected,
    el('p',{class:'muted'},roomName+(decision.taskRef?' · 关联任务 '+decision.taskRef:'')),
    actions,feedback);
}
