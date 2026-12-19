const normalize = ({name,kind,text}) => ({name:name.trim(),kind,text});

export function createTaskArtifactModel({load, send, createId, isActive}) {
  let loading = false, loaded = false, generation = 0, retry, submitting = false;

  return {
    needsLoad: () => !loaded && !loading,
    async refresh() {
      const attempt = ++generation;
      const current = () => isActive() && attempt === generation;
      loading = true;
      try {
        const items = await load();
        if (!current()) return null;
        if (!Array.isArray(items)) throw new Error('无法读取任务产物。');
        loaded = true;
        return items;
      } catch (error) {
        if (!current()) return null;
        throw error;
      } finally {
        if (attempt === generation) loading = false;
      }
    },
    async submit(draft, readDraft) {
      if (submitting || !isActive()) return null;
      const payload = normalize(draft);
      const signature = JSON.stringify(payload);
      if (retry?.signature !== signature) retry = {signature,id:createId()};
      submitting = true;
      try {
        await send({...payload, clientRequestId:retry.id});
        retry = undefined;
        return isActive() ? {reset:JSON.stringify(normalize(readDraft())) === signature} : null;
      } finally { submitting = false; }
    },
  };
}
