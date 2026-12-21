export function resetPageBindings(state) {
  state.stopRecording?.();
  state.stopRecording = undefined;
  state.finishVisibleSend = undefined;
  state.reconcile = state.refreshRooms = state.refreshContacts = state.sync = state.tick = undefined;
  state.refreshGroupInvites = state.refreshManagedGroup = state.discardManagedRoom = undefined;
}

export function createPageNavigator({ state, pages, frame, onExpired, onFailure }) {
  return async function navigate(page) {
    if (!state.session) return;
    state.page = page;
    const active = ++state.epoch;
    resetPageBindings(state);
    const target = frame(page);
    try {
      await pages[page](target, active);
    } catch (error) {
      if (active !== state.epoch) return;
      if (error.status === 401) return onExpired();
      onFailure(target, error, () => navigate(page));
    }
  };
}

export function createSessionBootstrap({ state, loadSession, openChat, startRealtime, showLogin }) {
  return async function bootstrap() {
    const generation = state.epoch;
    try {
      const session = await loadSession();
      if (generation !== state.epoch) return;
      state.session = session;
      await openChat();
      if (state.session === session) startRealtime();
    } catch (error) {
      if (generation === state.epoch) showLogin(error.status === 401 ? '' : error.message);
    }
  };
}

const themes = ['system', 'light', 'dark'];

export function createWorkspaceTheme({ read, write, apply }) {
  const stored = read();
  let selected = themes.includes(stored) ? stored : 'system';
  apply(selected);
  return {
    get: () => selected,
    set(value) {
      if (!themes.includes(value)) return false;
      selected = value;
      apply(value);
      write(value);
      return true;
    },
  };
}

export function createChatActivity(state, { visibility, hasFocus, realtimeConnected }) {
  let polling;
  return {
    async poll() {
      if (!state.session || state.page !== 'chat' || visibility() === 'hidden') return;
      if (!state.session.imRealtime) return state.tick?.();
      if (realtimeConnected() || !state.reconcile || (polling && polling.epoch === state.epoch)) return;
      // A slow HTTP reconciliation is still useful. Repeated timer ticks must
      // not continually supersede its snapshots for the same visible room.
      const request = { epoch: state.epoch };
      polling = request;
      try {
        await state.reconcile();
      } finally {
        if (polling === request) polling = undefined;
      }
    },
    returnToChat() {
      if (state.page === 'chat' && visibility() === 'visible' && hasFocus()) state.reconcile?.();
    },
  };
}
