import { readFileSync, writeFileSync, renameSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { CHATS, DATA } from './env.js';

const file = (id) => path.join(CHATS, `${id}.json`);
const save = (f, v) => { writeFileSync(f + '.tmp', JSON.stringify(v, null, 1)); renameSync(f + '.tmp', f); };

const chats = new Map();
for (const f of readdirSync(CHATS).filter((f) => f.endsWith('.json'))) {
  try {
    const c = JSON.parse(readFileSync(path.join(CHATS, f), 'utf8'));
    for (const m of c.messages) if (m.status === 'streaming') m.status = 'stopped'; // сервер умер посреди ответа
    chats.set(c.id, c);
  } catch (e) { console.warn(`Чат ${f} не читается: ${e.message}`); }
}

export const get = (id) => chats.get(id);
export const persist = (c) => { if (chats.has(c.id)) save(file(c.id), c); };
export const remove = (id) => { chats.delete(id); rmSync(file(id), { force: true }); };
export const list = () => [...chats.values()].sort((a, b) => b.updated - a.updated)
  .map(({ id, title, updated, messages }) => ({ id, title, updated, haystack: messages.map((m) => m.text).join('\n').toLowerCase() }));
export function create() {
  const c = { id: randomUUID(), title: 'Новый чат', updated: Date.now(), messages: [], sessions: {} };
  chats.set(c.id, c); persist(c);
  return c;
}

const sf = path.join(DATA, 'settings.json');
export const settings = {
  userName: 'Человек',
  instructions: 'Спорь, если кто-то неправ. Не льсти. Не знаешь — так и скажи. Юмор и сарказм приветствуются.',
  web: true,
  claude: { model: '', effort: '' },
  gpt: { model: '', effort: '' },
  ...(existsSync(sf) ? JSON.parse(readFileSync(sf, 'utf8')) : {}),
};
export const saveSettings = (patch) => {
  for (const k of Object.keys(settings)) if (k in patch) settings[k] = patch[k];
  save(sf, settings);
};
