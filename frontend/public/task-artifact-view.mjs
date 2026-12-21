import { createTaskArtifactModel } from './task-artifact-model.mjs';

export function renderTaskArtifacts(task,{el,button,field,notice,listRows,api,post,requestId,me,live}) {
  const path='/api/tasks/'+encodeURIComponent(task.id)+'/artifacts';
  const list=el('div'), feedback=notice('alert');
  const model=createTaskArtifactModel({
    load:async()=> (await api(path)).artifacts, send:payload=>post(path,payload), createId:requestId, isActive:live,
  });
  const loadError=notice('alert');
  let retrying=false;
  const retry=button('重试加载产物',async()=>{
    if(retrying) return;
    retrying=true;
    retry.setAttribute('aria-disabled','true');
    try { await refresh(true); }
    finally { retrying=false; retry.removeAttribute('aria-disabled'); }
  });
  const loadFailure=el('div',{hidden:''},loadError,retry);
  async function refresh(restoreFocus=false) {
    try {
      const artifacts=await model.refresh();
      if(!live()||!artifacts) return;
      const focusedRetry=restoreFocus&&retry.ownerDocument.activeElement===retry;
      list.replaceChildren(listRows(artifacts, artifact=>el('div',{class:'row'},
        el('a',{href:path+'/'+encodeURIComponent(artifact.id),download:''},artifact.name),
        el('span',{class:'muted'},artifact.bytes+' B')), '暂无产物。'));
      loadFailure.hidden=true;
      loadError.textContent='';
      if(focusedRetry) (list.querySelector('a')??details.querySelector('summary')).focus();
    } catch(error) {
      if(live()) {
        loadFailure.hidden=false;
        loadError.textContent='产物列表未刷新：'+error.message;
      }
    }
  }
  const details=el('details',{ontoggle:event=>{
    if(event.currentTarget.open&&model.needsLoad()) void refresh();
  }},
    el('summary',{},'任务产物'),list,loadFailure);
  if(me.kind==='human'||(me.id===task.assigneeId&&!['accepted','cancelled'].includes(task.status))){
    const name=el('input',{required:'',maxlength:'120',placeholder:'review.txt / report.md'});
    const kind=el('select',{},el('option',{value:'text'},'纯文本 (.txt)'),el('option',{value:'markdown'},'Markdown (.md)'));
    const text=el('textarea',{required:'',maxlength:'24576'});
    const submit=el('button',{type:'submit'},'添加产物'), status=notice('status');
    const form=el('form',{class:'inline-form',onsubmit:async event=>{
      event.preventDefault();
      if(submit.disabled) return;
      submit.disabled=true;
      feedback.textContent='';
      status.textContent='';
      const draft=()=>({name:name.value,kind:kind.value,text:text.value});
      try {
        const receipt=await model.submit(draft(),draft);
        if(!receipt||!live()) return;
        if(receipt.reset) form.reset();
        status.textContent='产物已提交。';
        await refresh();
      } catch(error) {
        if(live()) feedback.textContent=error.message;
      } finally { submit.disabled=false; }
    }},field('文件名',name),field('文件类型',kind),field('产物正文',text),submit,status,feedback);
    details.append(form);
  }
  return details;
}
