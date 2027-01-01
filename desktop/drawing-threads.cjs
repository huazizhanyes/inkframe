// Keep a separate conversation on each connection. A pending turn always
// stays bound to its original thread, even after changing providers.
function drawingProjectForProvider(project, provider) {
  const previous = project.drawingThread;
  if (!previous || (previous.provider ?? 'local') === provider || project.drawingRetry?.thread) return project;
  const archived = (project.drawingThreads ?? []).filter(thread => thread.id !== previous.id);
  return { ...project, drawingThread: undefined, drawingThreads: [...archived, previous] };
}

function legacyDrawingThreads(project) {
  const known = new Map((project.drawingThreads ?? []).map(thread => [thread.id, thread]));
  for (const version of project.versions ?? []) {
    if (version.thread && !known.has(version.thread)) {
      known.set(version.thread, { id: version.thread, provider: version.provider ?? 'local', renderTool: version.renderTool });
    }
  }
  const retry = project.drawingRetry;
  if (retry?.thread) {
    const saved = known.get(retry.thread);
    known.set(retry.thread, { ...saved, id: retry.thread, provider: retry.provider ?? saved?.provider ?? 'local' });
  }
  return [...known.values()];
}

async function openDrawingThread(server, project, provider, context, loaded, tool, chooseLegacy) {
  let saved = project.drawingThread;
  if (!saved) {
    const known = legacyDrawingThreads(project).filter(thread =>
      !thread.superseded && (thread.provider ?? 'local') === provider || thread.id === project.drawingRetry?.thread);
    const unfinished = known.find(thread => thread.id === project.drawingRetry?.thread);
    const main = known.filter(thread => thread.branch === false);
    saved = unfinished ?? (main.length === 1 ? main[0] : known.length === 1 ? known[0] : null);
    if (!saved && known.length) {
      saved = chooseLegacy && await chooseLegacy(known);
      if (!saved || !known.includes(saved)) throw resumeError('请先确认该项目要沿用的原 Codex 会话。');
    }
  }
  if (saved) {
    if (project.drawingRetry?.thread && project.drawingRetry.thread !== saved.id) {
      throw resumeError('恢复记录与项目绑定的 Codex 会话不一致，请检查项目记录。');
    }
    if (saved.provider !== provider) throw resumeError('请切回该项目原来的 Codex 连接后继续。');
    if (!loaded.has(saved.id)) {
      try {
        const { thread } = await server.request('thread/resume', { ...context, threadId: saved.id, excludeTurns: true });
        if (thread?.id !== saved.id) throw new Error('Codex 返回了不同的会话 ID。');
      } catch (cause) {
        throw resumeError('无法续接原绘制会话。请检查 Codex 连接后再试。', cause);
      }
    }
    return { id: saved.id, provider: saved.provider, renderTool: !!saved.renderTool, created: false };
  }
  try {
    const { thread } = await server.request('thread/start', tool ? { ...context, dynamicTools: [tool] } : context);
    return { id: thread.id, provider, created: true, renderTool: !!tool };
  } catch (error) {
    if (!tool || !error.rpc || !/dynamic.?tools|experimental|tools.*not supported/i.test(error.message)) throw error;
    const { thread } = await server.request('thread/start', context);
    return { id: thread.id, provider, created: true };
  }
}

function resumeError(message, cause) {
  const error = new Error(message, { cause });
  error.code = 'DRAWING_RESUME_FAILED';
  return error;
}

function pendingDrawingTurn(thread, retry) {
  const turns = thread.turns;
  if (!Array.isArray(turns)) return { state: 'unknown' };
  const head = turns.at(-1);
  const marker = retry.operationId && '绘制任务编号：' + retry.operationId;
  const turn = retry.turn ? turns.find(item => item.id === retry.turn)
    : marker && turns.find(item => item.items?.some(entry => entry.type === 'userMessage'
      && (entry.clientId === retry.operationId || entry.content?.some(part => part.type === 'text'
        && part.text.split('\n').includes(marker)))));
  const idle = thread.status?.type === 'idle';
  if (turn?.status === 'inProgress' && thread.status?.type === 'active' && head?.id === turn.id) return { state: 'live', turn };
  if (turn && ['idle', 'systemError'].includes(thread.status?.type)
    && ['completed', 'failed', 'interrupted'].includes(turn.status)
    && !turns.some(item => item.status === 'inProgress')) return { state: 'ended', turn };
  if (idle && !turn && !retry.turn && marker && turns.every(item => Array.isArray(item.items)
    && (!item.itemsView || item.itemsView === 'full') && ['completed', 'failed', 'interrupted'].includes(item.status))) {
    return { state: 'absent', turn: head };
  }
  return { state: 'unknown' };
}

async function readDrawingHistory(server, threadId) {
  try {
    const { thread } = await server.request('thread/read', { threadId, includeTurns: true });
    return thread;
  } catch (error) {
    if (error.rpc?.code !== -32601) throw error;
  }
  const { thread: before } = await server.request('thread/read', { threadId, includeTurns: false });
  const turns = [];
  const cursors = new Set();
  let cursor;
  do {
    let page;
    try {
      page = await server.request('thread/turns/list', {
        threadId, cursor, limit: 50, sortDirection: 'asc', itemsView: 'full',
      });
    } catch (error) {
      if (cursor || !/not materialized yet.*before first user message/i.test(error.message)) throw error;
      break;
    }
    if (!Array.isArray(page.data) || cursors.has(page.nextCursor)) {
      throw new Error('未能确认原任务状态。请稍后继续。');
    }
    turns.push(...page.data);
    cursor = page.nextCursor;
    if (cursor) cursors.add(cursor);
  } while (cursor);
  const { thread } = await server.request('thread/read', { threadId, includeTurns: false });
  if (before.status?.type === 'active' && thread.status?.type === 'idle') {
    // A turn may have finished while the history was being read.
    return { ...thread, turns, status: before.status };
  }
  return { ...thread, turns };
}

module.exports = { drawingProjectForProvider, openDrawingThread, readDrawingHistory, pendingDrawingTurn };
