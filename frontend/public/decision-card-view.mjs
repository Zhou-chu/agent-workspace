import { stateLabel } from './chat-model.mjs';

export function renderDecisionCard(decision,{el,button,notice,roomName,active,submit}) {
  const feedback=notice('alert'),actions=el('div',{class:'row'});
  const badge=el('span',{class:'badge','aria-live':'polite'},stateLabel(decision.status));
  const selected=el('p',decision.response==null?{hidden:''}:{},decision.response==null?'':'已选：'+decision.response);
  let pending=false,refreshRequired=false;
  const disable=value=>{for(const item of actions.children) item.disabled=value;};
  if(['open','pending'].includes(decision.status)) {
    for(const choice of decision.options??[]) actions.append(button(String(choice),async()=>{
      if(pending||refreshRequired||!active()) return;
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
        if(error.status===409) refreshRequired=true;
        if(active()) feedback.textContent=refreshRequired?'其他人已处理此事项，请刷新查看结果。':error.message;
      } finally {
        pending=false;disable(refreshRequired);
      }
    }));
  }
  return el('div',{class:'stack'},
    el('div',{class:'row'},el('h2',{},decision.question),badge),
    selected,
    el('p',{class:'muted'},roomName+(decision.taskRef?' · 关联任务 '+decision.taskRef:'')),
    actions,feedback);
}

export function renderDecisionCreate({el,field,notice,rooms,preferredRoom,active,requestId,submit,onCreated}) {
  if(!rooms.length) return null;
  const room=el('select',{required:''},...rooms.map(item=>el('option',{value:item.id},item.name)));
  if(rooms.some(item=>item.id===preferredRoom)) room.value=preferredRoom;
  const question=el('input',{required:'',maxlength:'200'});
  const options=el('textarea',{required:'',placeholder:'每行一个选项',maxlength:'700'});
  const button=el('button',{type:'submit',class:'primary'},'创建事项'),info=notice('alert');
  let pending=false,key=null,fingerprint=null;
  const controls=[room,question,options,button];
  const form=el('form',{class:'inline-form',onsubmit:async event=>{
    event.preventDefault();
    if(pending||!active()) return;
    info.textContent='';
    const input={roomId:room.value,question:question.value.trim(),
      options:[...new Set(options.value.split('\n').map(s=>s.trim()).filter(Boolean))]};
    if(!input.question) {
      info.textContent='请输入问题。';
      return;
    }
    if(input.options.length<2) {
      info.textContent='请输入至少两个不同选项。';
      return;
    }
    if(input.options.length>12) {
      info.textContent='最多可填写 12 个不同选项。';
      return;
    }
    if(input.options.some(option=>option.length>120)) {
      info.textContent='每个选项最多 120 个字符。';
      return;
    }
    const intent=JSON.stringify(input);
    if(fingerprint!==intent||key===null) {
      key=requestId();
      fingerprint=intent;
    }
    pending=true;
    for(const control of controls) control.disabled=true;
    try {
      const receipt=(await submit({...input,clientRequestId:key}))?.decision;
      if(!active()) return;
      if(typeof receipt?.id!=='string'||!receipt.id||receipt.roomId!==input.roomId||
        receipt.question!==input.question||JSON.stringify(receipt.options)!==JSON.stringify(input.options)) {
        throw new Error('创建回执未确认，请核对列表或重试原事项。');
      }
      form.reset();
      key=null;
      fingerprint=null;
      await onCreated(receipt);
    } catch(error) {
      if(active()) info.textContent=error.message;
    } finally {
      pending=false;
      for(const control of controls) control.disabled=false;
    }
  }},field('来源群聊',room),field('问题',question),field('可选答案',options),button,info);
  return form;
}
