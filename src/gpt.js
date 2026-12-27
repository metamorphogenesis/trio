import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { CODEX_JS, CODEX_HOME, SANDBOX, childEnv } from './env.js';

// Чату не нужны ни шелл, ни браузер, ни субагенты: выключаем всё, кроме веб-поиска
const OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'remote_plugin', 'multi_agent', 'hooks', 'goals', 'image_generation',
  'browser_use', 'computer_use', 'in_app_browser', 'tool_suggest', 'code_mode_host', 'view_image', 'sleep_tool', 'workspace_dependencies'];

let proc = null, ready = null, seq = 0;
const pending = new Map();   // id запроса -> {resolve, reject}
const listeners = new Map(); // threadId -> обработчик уведомлений
const loaded = new Set();    // треды, уже поднятые в текущем процессе

const write = (o) => proc.stdin.write(JSON.stringify(o) + '\n');
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    write({ id, method, params });
  });
}

function boot() {
  if (ready) return ready;
  const args = [CODEX_JS, 'app-server', '--forced-login-method', 'chatgpt', ...OFF.flatMap((f) => ['--disable', f])];
  const p = proc = spawn(process.execPath, args, { cwd: SANDBOX, env: childEnv({ CODEX_HOME }), windowsHide: true });
  let stderr = '';
  p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-1500); });
  p.stdin.on('error', () => {});
  const die = (err) => {
    if (proc !== p) return;
    proc = null; ready = null; loaded.clear();
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
    for (const l of [...listeners.values()]) l('dead', err);
  };
  p.on('error', die);
  p.on('close', (code) => die(new Error(`codex app-server упал (код ${code}). ${stderr.trim()}`)));

  createInterface({ input: p.stdout }).on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method && m.id !== undefined) return write({ id: m.id, error: { code: -32601, message: 'Not supported in chat' } }); // любые запросы разрешений: нет
    if (m.method) return listeners.get(m.params?.threadId)?.(m.method, m.params);
    const w = pending.get(m.id);
    if (!w) return;
    pending.delete(m.id);
    m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  });

  ready = rpc('initialize', { clientInfo: { name: 'trio_chat', title: 'Trio Chat', version: '1.0.0' }, capabilities: null })
    .then(() => write({ method: 'initialized' }));
  return ready;
}

export const shutdown = () => proc?.kill();

export async function status() {
  try {
    await boot();
    const { account } = await rpc('account/read');
    if (!account) {
      // Вход мог случиться в другом терминале: перезапустим процесс к следующей проверке
      if (!listeners.size) shutdown();
      return { ok: false, detail: 'не выполнен вход' };
    }
    return { ok: true, detail: [account.email, account.planType].filter(Boolean).join(' · ') };
  } catch (e) { return { ok: false, detail: e.message }; }
}

export async function models() {
  try {
    await boot();
    const { data } = await rpc('model/list');
    return data.filter((m) => !m.hidden).map((m) => ({ id: m.model, name: m.displayName, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort).filter((e) => !['ultra', 'persistent'].includes(e)) }));
  } catch { return []; }
}

/** Один ход GPT. Возвращает { sessionId, text }. */
export async function ask({ system, text, images, sessionId, model, effort, web, signal, onDelta, onActivity }) {
  await boot();
  const cfg = {
    cwd: SANDBOX, approvalPolicy: 'never', sandbox: 'read-only', baseInstructions: system,
    config: {
      web_search: web ? 'live' : 'disabled',
      'agents.enabled': false,
      'skills.include_instructions': false,
      include_permissions_instructions: false,
      include_apps_instructions: false,
      include_collaboration_mode_instructions: false,
    },
    ...(model && { model }),
  };
  let threadId = sessionId;
  if (!threadId) {
    threadId = (await rpc('thread/start', cfg)).thread.id;
  } else if (!loaded.has(threadId)) {
    await rpc('thread/resume', { threadId, excludeTurns: true, ...cfg });
  }
  loaded.add(threadId);

  return new Promise((resolve, reject) => {
    let full = '', item = null, turnId = null, lastError = '';
    const stop = () => { if (turnId) rpc('turn/interrupt', { threadId, turnId }).catch(() => {}); finish(reject, new Error('aborted')); };
    const finish = (fn, v) => { listeners.delete(threadId); signal.removeEventListener('abort', stop); fn(v); };
    listeners.set(threadId, (method, p) => {
      if (method === 'dead') return finish(reject, p);
      if (method === 'turn/started') turnId = p.turn.id;
      if (method === 'item/started') {
        if (p.item.type === 'reasoning') onActivity('думает');
        if (p.item.type === 'webSearch') onActivity('ищет в сети');
      }
      if (method === 'item/agentMessage/delta') {
        const d = (item && item !== p.itemId ? '\n\n' : '') + p.delta;
        item = p.itemId; full += d; onDelta(d);
      }
      if (method === 'error') { lastError = p.error.message; if (p.willRetry) onActivity('переподключается'); }
      if (method === 'turn/completed') {
        if (p.turn.status === 'completed') finish(resolve, { sessionId: threadId, text: full });
        else finish(reject, new Error(p.turn.error?.message || lastError || `ход завершился: ${p.turn.status}`));
      }
    });
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    rpc('turn/start', {
      threadId, ...(model && { model }), ...(effort && { effort }),
      input: [{ type: 'text', text, text_elements: [] }, ...images.map((i) => ({ type: 'image', url: i.dataUrl }))],
    }).then((r) => { turnId = r.turn.id; if (signal.aborted) rpc('turn/interrupt', { threadId, turnId }).catch(() => {}); },
      (e) => finish(reject, e));
  });
}
