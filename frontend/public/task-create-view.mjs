function readCreatedTask(receipt, payload) {
  const task=receipt?.task;
  if(typeof task?.id!=='string'||!task.id.trim()||task.title!==payload.title||
    task.roomId!==payload.roomId||task.status!=='open'||task.description!==payload.description||
    (task.assigneeId??null)!==(payload.assigneeId??null)||
    !Number.isSafeInteger(task.version)||task.version<1||
    typeof task.createdAt!=='string'||!Number.isFinite(Date.parse(task.createdAt))) {
    throw new Error('任务回执未确认，请先刷新任务列表核对是否已创建。');
  }
  return task;
}

export function renderTaskCreate({el,field,notice,rooms,preferredRoom,session,active,send,onCreated}) {
  if(!rooms.length||session.user.kind!=='human') return null;
  const feedback=notice('alert');
  const title=el('input',{required:'',maxlength:'160'});
  const goal=el('textarea',{maxlength:'3000'});
  const room=el('select',{required:''},...rooms.map(item=>el('option',{value:item.id},item.name)));
  if(rooms.some(item=>item.id===preferredRoom)) room.value=preferredRoom;
  const assignee=el('select',{},el('option',{value:''},'暂不指派'));
  for(const actor of [session.user,...(session.agents??[]).filter(item=>item.enabled)]){
    assignee.append(el('option',{value:actor.id},actor.name));
  }
  const submit=el('button',{type:'submit',class:'primary'},'创建任务');
  const values=()=>[title.value,goal.value,room.value,assignee.value];
  const form=el('form',{class:'inline-form',onsubmit:async event=>{
    event.preventDefault();
    if(submit.disabled||!active()) return;
    feedback.textContent='';
    const draft=values();
    const [name,description,roomId,assigneeId]=draft;
    const payload={title:name.trim(),description:description.trim(),roomId,...(assigneeId?{assigneeId}:{})};
    if(!payload.title){
      feedback.textContent='请输入任务标题。';
      title.focus();
      return;
    }
    submit.disabled=true;
    try {
      const receipt=await send(payload);
      if(!active()) return;
      onCreated(readCreatedTask(receipt,payload));
      if(values().every((value,index)=>value===draft[index])) title.value=goal.value='';
    } catch(error) {
      if(active()) feedback.textContent=error.message;
    } finally {
      submit.disabled=false;
    }
  }},field('标题',title),field('目标',goal),field('来源群聊',room),field('负责人',assignee),submit,feedback);
  return el('details',{},el('summary',{},'新建任务'),form);
}
