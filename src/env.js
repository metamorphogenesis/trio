import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DATA = path.join(ROOT, 'data');
export const CHATS = path.join(DATA, 'chats');
// Пустая папка, в которой «живут» оба агента: чтобы не подхватывали чужие CLAUDE.md / AGENTS.md
export const SANDBOX = path.join(DATA, 'sandbox');
// Отдельный профиль Codex: твои личные config.toml и MCP-серверы сюда не протекут
export const CODEX_HOME = path.join(DATA, 'codex');
for (const d of [CHATS, SANDBOX, CODEX_HOME]) mkdirSync(d, { recursive: true });

export const CLAUDE_BIN = path.join(ROOT, 'node_modules/@anthropic-ai/claude-code/bin/claude.exe'); // .exe на всех ОС, это не опечатка
export const CODEX_JS = path.join(ROOT, 'node_modules/@openai/codex/bin/codex.js');

// API-ключи из окружения имеют приоритет над подпиской, и деньги списались бы по API-тарифу. Вырезаем.
const DROP = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDECODE'];
export function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const k of DROP) delete env[k];
  return env;
}
