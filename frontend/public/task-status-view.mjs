import { stateLabel } from './chat-model.mjs';

const transitions={
  open:['in_progress','blocked','cancelled'],in_progress:['review_requested','blocked','cancelled'],
  blocked:['in_progress','cancelled'],review_requested:['accepted','in_progress','cancelled'],
};
const labels={
  in_progress:'标记处理中',blocked:'标记受阻',cancelled:'取消任务',review_requested:'请求验收',accepted:'验收通过',
};

export function renderTaskStatus(task,{el,notice,button,allowChanges,active,update}) {
  const badge=el('span',{class:'badge','aria-live':'polite'},stateLabel(task.status));
  const actions=el('div',{class:'row task-actions'}),feedback=notice('alert');
  let current=task,pending=false;
  const disable=value=>{for(const control of actions.children) control.disabled=value;};
  function paint() {
    const options=allowChanges&&Number.isSafeInteger(current.version)&&current.version>=1
      &&Object.hasOwn(transitions,current.status)?transitions[current.status]:[];
    actions.replaceChildren(...options.map((status,index)=>button(labels[status],async()=>{
      if(pending||!active()) return;
      pending=true;
      const expectedVersion=current.version;
      disable(true);feedback.textContent='';
      try {
        const receipt=(await update(current.id,{status,expectedVersion}))?.task;
        if(!active()) return;
        if(receipt?.id!==current.id||receipt.status!==status||
          !Number.isSafeInteger(receipt.version)||receipt.version<=expectedVersion){
          throw new Error('状态回执未确认，请先刷新任务核对。');
        }
        current=receipt;
        badge.textContent=stateLabel(current.status);
        paint();
      } catch(error) {
        if(active()) feedback.textContent=error.status===409?'状态已更新，请刷新任务后重试。':error.message;
      } finally {
        pending=false;
        disable(false);
      }
    },{class:status==='cancelled'?'task-cancel':index===0?'primary':'task-secondary'})));
  }
  paint();
  return {badge,actions,feedback};
}
