function resolveDrawingThread(project, base, provider, branch) {
  const saved = project.drawingThreads?.findLast(item => item.base === (base?.id ?? null)
    && item.branch === branch);
  if (saved) return saved.provider === provider ? saved : null;
  if (!branch) {
    const versions = new Map(project.versions?.map(item => [item.id, item]));
    for (let ancestor = base; ancestor; ancestor = versions.get(ancestor.parent)) {
      if (ancestor.thread) {
        return (ancestor.provider ?? 'local') === provider
          ? { id: ancestor.thread, provider, base: base.id, branch: false, renderTool: ancestor.renderTool } : null;
      }
      versions.delete(ancestor.id);
    }
    const current = project.drawingThreads?.findLast(item => !item.branch);
    if (current?.provider === provider) return current;
  }
  return null;
}

async function forkDrawingThread(server, base, context) {
  // Verify the history before sending any drawing request. Older CLIs may ignore lastTurnId.
  const { thread } = await server.request('thread/fork', {
    ...context, threadId: base.thread, lastTurnId: base.turn, excludeTurns: false,
  });
  let head = thread.turns?.at(-1)?.id;
  if (!head) {
    try {
      const { data } = await server.request('thread/turns/list', {
        threadId: thread.id, limit: 1, sortDirection: 'desc',
      });
      head = data[0]?.id;
    } catch {}
  }
  if (head === base.turn) return thread.id;
  await server.request('thread/archive', { threadId: thread.id }).catch(() => {});
  return null;
}

async function openDrawingThread(server, project, base, provider, branch, context, loaded, required, tool) {
  const saved = required ?? resolveDrawingThread(project, base, provider, branch);
  if (saved) {
    if (saved.provider !== provider) throw resumeError('请切回该任务原来的 Codex 连接后继续。');
    if (!loaded.has(saved.id)) {
      try {
        await server.request('thread/resume', { ...context, threadId: saved.id, excludeTurns: true });
      } catch (cause) {
        throw resumeError('无法续接原绘制会话。请检查 Codex 连接后再试。', cause);
      }
    }
    return { ...saved, created: false };
  }
  if ((!branch && base?.thread)
    || project.drawingThreads?.some(item => item.branch === branch && (!branch || item.base === base?.id))) {
    throw resumeError('当前 Codex 连接与原绘制会话不同。请切回原连接后继续。');
  }
  let id;
  let renderTool = false;
  if (branch && base.thread && base.turn && (base.provider ?? 'local') === provider) {
    id = await forkDrawingThread(server, base, context).catch(() => null);
    if (id) renderTool = !!base.renderTool;
  }
  if (!id) {
    try {
      const { thread } = await server.request('thread/start', tool ? { ...context, dynamicTools: [tool] } : context);
      id = thread.id;
      renderTool = !!tool;
    } catch (error) {
      if (!tool || !/dynamic.?tools|experimental|tools.*not supported/i.test(error.message)) throw error;
      const { thread } = await server.request('thread/start', context);
      id = thread.id;
    }
  }
  return { id, provider, base: base?.id ?? null, branch, created: true, ...(renderTool && { renderTool }) };
}

function resumeError(message, cause) {
  const error = new Error(message, { cause });
  error.code = 'DRAWING_RESUME_FAILED';
  return error;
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

module.exports = { openDrawingThread, readDrawingHistory };
