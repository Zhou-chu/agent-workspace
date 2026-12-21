import { messageFeedRows, emptyChatPresentation, chatFeedScrollTop, loadConversationHistory, applyHistoryBatch } from './chat-model.mjs';

export function createChatFeedView({document,feed,el,button,icon,thread,direct,managed,readScroll,loadMore,renderMessage}) {
  let restoreScroll = true;
  function paint(messages, hasMore) {
    const closeToBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 130;
    const before = feed.scrollTop;
    const activeControl = feed.contains(document.activeElement) ? document.activeElement : null;
    const focusedPagination = !!activeControl?.closest('.load-more');
    const focusedMessage = activeControl?.closest('[data-message]')?.dataset.message;
    const focusedAction = activeControl?.getAttribute('aria-label');
    const items = document.createDocumentFragment();
    for (const {message, presentation, day} of messageFeedRows(messages)) {
      if (day) items.append(el('li', { class: 'day-divider' }, el('span', {}, day)));
      items.append(renderMessage(message, presentation));
    }
    feed.replaceChildren(items);
    if (!messages.length) {
      const empty = emptyChatPresentation({thread, direct, managed});
      feed.append(el('li', { class: 'chat-empty' },
        el('div', { class: 'empty-icon', 'aria-hidden': 'true' }, icon(empty.glyph)),
        el('h2', {}, empty.title), el('p', {}, empty.hint)));
    }
    const more = hasMore ? button('加载更多消息', loadMore) : null;
    if (more) feed.append(el('li', { class: 'load-more' }, more));
    if (focusedPagination) (more ?? feed).focus({preventScroll:true});
    if (focusedMessage && focusedAction) {
      const replacement = [...feed.querySelectorAll('[data-message]')].find(node => node.dataset.message === focusedMessage);
      const action = [...(replacement?.querySelectorAll('button') ?? [])].find(node => node.getAttribute('aria-label') === focusedAction);
      (action ?? feed).focus({preventScroll:true});
    }
    feed.scrollTop = chatFeedScrollTop({
      initial:restoreScroll,saved:restoreScroll?readScroll():undefined,before,
      nearEnd:closeToBottom,newHeight:feed.scrollHeight,
    });
    restoreScroll = false;
  }
  return {paint, restoringScroll:()=>restoreScroll};
}


export function createChatHistoryLoader({state,info,active,catchUp,threadId,load,renderedCursor,paint,markRendered,onExpired}) {
  return async (explicit,fromStart)=>{
    try {
      const batch=await loadConversationHistory(load,state,{active,threadId,catchUp,fromStart});
      if(!batch||!active()) return;
      if(applyHistoryBatch(state,batch,renderedCursor())) paint(state.items,state.hasMore);
      markRendered();
      if(info.dataset.error==='refresh'){
        info.textContent='';
        delete info.dataset.error;
      }
    } catch (error) {
      if(!active()) return;
      if(error.status===401) return onExpired();
      info.dataset.error='refresh';
      const text=`消息未刷新：${error.message}`;
      if(info.textContent!==text) info.textContent=text;
    }
  };
}
