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
