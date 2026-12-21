const navigation = [
  ['chat', '群聊'], ['tasks', '项目任务'], ['agents', 'Agent 与设备'],
  ['decisions', '待处理'], ['settings', '设置'],
];

export function createLoginView({root,el,field,notice,brandMark,text='',readEpoch,authenticate,bootstrap}) {
  const info = notice('alert');
  info.textContent = text;
  const input = el('input', { id: 'login-token', type: 'password', autocomplete: 'current-password', required: '', spellcheck: 'false' });
  const submit = el('button', { class: 'primary', type: 'submit' }, '登录');
  const form = el('form', { onsubmit: async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const generation=readEpoch();
    submit.disabled = true;
    info.textContent = '';
    try {
      await authenticate(input.value);
      input.value = '';
      if(generation===readEpoch()) await bootstrap();
    } catch (error) { if(generation===readEpoch()) info.textContent = error.message; }
    finally { submit.disabled = false; }
  } }, el('div', { class: 'login-heading' }, brandMark(), el('h1', {}, 'AgentChat')), field('访问密钥', input), submit, info);
  root.replaceChildren(el('section', { class: 'login', 'aria-label': '登录' }, form));
  if (text) input.focus();
}

export function createWorkspaceShell({root,el,iconButton,brandMark,getSession,navigate}) {
  let panel;
  let shell;
  const navControls = new Map();
  return function frame(page) {
    const session=getSession();
    if (!shell?.isConnected) {
      navControls.clear();
      panel = el('section', { class: 'view' });
      const nav = el('nav', { class: 'nav', 'aria-label': '工作台导航' }, brandMark());
      for (const [id, label] of navigation) {
        if(session.imRealtime && session.user.id!=='owner'&&!['chat','settings'].includes(id)) continue;
        const control = iconButton(label, id, () => navigate(id), { class: 'rail-button rail-' + id }, true);
        navControls.set(id, control);
        nav.append(control);
      }
      shell = el('div', { class: 'shell' }, nav, panel);
      root.replaceChildren(shell);
    }
    for (const [id, item] of navControls) {
      if (id === page) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    panel.setAttribute('aria-label', navigation.find(row => row[0] === page)[1]);
    panel.dataset.page = page;
    panel.scrollTop = 0;
    panel.replaceChildren(el('div', { class: 'view-loading', role: 'status' }, '正在载入…'));
    return panel;
  };
}
