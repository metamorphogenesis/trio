import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { CLAUDE_BIN, DATA, SANDBOX, childEnv } from './env.js';

export const MODELS = [
  { id: '', name: 'По умолчанию' }, { id: 'fable', name: 'Fable' }, { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' }, { id: 'haiku', name: 'Haiku' },
];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export function status() {
  return new Promise((resolve) => {
    execFile(CLAUDE_BIN, ['auth', 'status'], { env: childEnv(), cwd: SANDBOX, timeout: 20000 }, (err, out) => {
      try {
        const s = JSON.parse(out);
        resolve({ ok: !!s.loggedIn, detail: s.loggedIn ? [s.email, s.subscriptionType].filter(Boolean).join(' · ') || s.authMethod : 'не выполнен вход' });
      } catch { resolve({ ok: false, detail: err?.message || 'CLI не отвечает' }); }
    });
  });
}

/** Один ход Claude. Возвращает { sessionId, text }. */
export function ask({ system, text, images, sessionId, model, effort, web, signal, onDelta, onActivity }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    // Через файл, а не аргументом: длинный промпт не упрётся в лимит командной строки на Windows
    const sysFile = path.join(DATA, `system-${createHash('sha1').update(system).digest('hex').slice(0, 12)}.txt`);
    writeFileSync(sysFile, system);

    const tools = web ? 'WebSearch,WebFetch' : '';
    const args = ['-p', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--include-partial-messages', '--safe-mode', '--strict-mcp-config', '--permission-prompts', 'none',
      '--system-prompt-file', sysFile, '--tools', tools];
    if (web) args.push('--allowedTools', tools);
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (sessionId) args.push('--resume', sessionId);

    const p = spawn(CLAUDE_BIN, args, { cwd: SANDBOX, env: childEnv(), windowsHide: true });
    let sid = sessionId, full = '', stderr = '', result = null;
    const kill = () => { p.kill(); reject(new Error('aborted')); }; // не ждём, пока процесс дособирает вещи
    signal.addEventListener('abort', kill, { once: true });
    p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    p.on('error', reject);
    p.stdin.on('error', () => {});

    createInterface({ input: p.stdout }).on('line', (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.session_id) sid = m.session_id;
      if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        const e = m.event;
        if (e.type === 'content_block_start') {
          const b = e.content_block;
          if (b.type === 'text' && full) { full += '\n\n'; onDelta('\n\n'); }
          else if (b.type === 'thinking') onActivity('думает');
          else if (/tool_use/.test(b.type)) onActivity(b.name === 'WebFetch' ? 'читает страницу' : 'ищет в сети');
        } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') {
          full += e.delta.text; onDelta(e.delta.text);
        }
      } else if (m.type === 'result') result = m;
    });
    p.on('close', (code) => {
      signal.removeEventListener('abort', kill);
      if (signal.aborted) return reject(new Error('aborted'));
      if (result && !result.is_error) return resolve({ sessionId: sid, text: full || result.result || '' });
      reject(new Error(result?.result || result?.errors?.join('; ') || stderr.trim() || `claude завершился с кодом ${code}`));
    });

    const content = [{ type: 'text', text }, ...images.map((i) => {
      const [, media_type, data] = i.dataUrl.match(/^data:([^;]+);base64,(.*)$/s);
      return { type: 'image', source: { type: 'base64', media_type, data } };
    })];
    p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  });
}
