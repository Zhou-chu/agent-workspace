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
  let current=task,pending=false,refreshRequired=false;
  const disable=value=>{for(const control of actions.children) control.disabled=value;};
  function paint() {
    const options=allowChanges&&Number.isSafeInteger(current.version)&&current.version>=1
      &&Object.hasOwn(transitions,current.status)?transitions[current.status]:[];
    actions.replaceChildren(...options.map((status,index)=>button(labels[status],async()=>{
      if(pending||refreshRequired||!active()) return;
      pending=true;
      const expectedVersion=current.version;
      disable(true);feedback.textContent='';
      try {
        const receipt=(await update(current.id,{status,expectedVersion}))?.task;
        if(!active()) return;
        if(receipt?.id!==current.id||receipt.status!==status||
          !Number.isSafeInteger(receipt.version)||receipt.version<=expectedVersion){
          refreshRequired=true;
          throw new Error('状态回执未确认，请先刷新任务核对。');
        }
        current=receipt;
        badge.textContent=stateLabel(current.status);
        paint();
      } catch(error) {
        if(error.status===409) refreshRequired=true;
        if(active()) feedback.textContent=error.status===409?'状态已更新，请刷新任务后重试。':error.message;
      } finally {
        pending=false;
        disable(refreshRequired);
      }
    },{class:status==='cancelled'?'task-cancel':index===0?'primary':'task-secondary'})));
  }
  paint();
  return {badge,actions,feedback};
}

export function createTaskList(tasks,{el,active,render}) {
  const titles=new Map(tasks.map(task=>[task.id,task.title]));
  const row=task=>el('li',{},render(task,(task.dependencyIds??[]).map(id=>titles.get(id)??id)));
  const populated=()=>el('ul',{class:'list'});
  let node=tasks.length?populated():el('p',{class:'empty'},'暂无任务。');
  if(tasks.length) node.append(...tasks.map(row));
  return {
    get node(){return node;},
    prepend(task){
      if(!active()||titles.has(task.id)) return false;
      const newRow=row(task);
      if(node.tagName!=='UL'){
        const firstList=populated();
        firstList.append(newRow);
        node.replaceWith(firstList);
        node=firstList;
      }else{
        node.prepend(newRow);
      }
      titles.set(task.id,task.title);
      return true;
    },
  };
}
