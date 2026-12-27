import { spawnSync } from 'node:child_process';
import { CLAUDE_BIN, CODEX_JS, CODEX_HOME, childEnv } from '../src/env.js';

const only = process.argv[2];
const run = (cmd, args, env) => spawnSync(cmd, args, { stdio: 'inherit', env }).status === 0;
let ok = true;

if (!only || only === 'claude') {
  console.log('\n— Claude: в браузере выбирай «Continue with Google»\n');
  ok = run(CLAUDE_BIN, ['auth', 'login', '--claudeai'], childEnv()) && ok;
}
if (!only || only === 'gpt') {
  console.log('\n— ChatGPT: в браузере выбирай «Continue with Google»\n');
  ok = run(process.execPath, [CODEX_JS, 'login'], childEnv({ CODEX_HOME })) && ok;
}
console.log(ok ? '\nГотово. Теперь: npm start' : '\nЧто-то не залогинилось, смотри вывод выше.');
process.exit(ok ? 0 : 1);
