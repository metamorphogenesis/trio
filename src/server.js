import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './env.js';
import * as store from './store.js';
import * as room from './room.js';
import * as claude from './claude.js';
import * as gpt from './gpt.js';

const PORT = +process.env.PORT || 4317;
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const nm = (p) => path.join(ROOT, 'node_modules', p);
const pub = (p) => path.join(ROOT, 'public', p);
const STATIC = {
  '/': [pub('index.html'), 'text/html'],
  '/app.js': [pub('app.js'), 'text/javascript'],
  '/style.css': [pub('style.css'), 'text/css'],
  '/vendor/marked.js': [nm('marked/lib/marked.umd.js'), 'text/javascript'],
  '/vendor/purify.js': [nm('dompurify/dist/purify.min.js'), 'text/javascript'],
  '/vendor/hljs.js': [nm('@highlightjs/cdn-assets/highlight.min.js'), 'text/javascript'],
};
// Картинки только локальные: ответ модели не сможет слить данные через <img src="https://...">
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const clients = new Set();
room.onEvent((chatId, e) => {
  const s = `data: ${JSON.stringify({ chatId, ...e })}\n\n`;
  for (const c of clients) c.write(s);
});
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();

const json = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(v)); };
async function body(req) {
  const parts = []; let n = 0;
  for await (const c of req) { if ((n += c.length) > 40e6) throw Object.assign(new Error('Слишком большое вложение'), { code: 413 }); parts.push(c); }
  return parts.length ? JSON.parse(Buffer.concat(parts)) : {};
}

async function api(req, res, url) {
  const [, , root, id, action] = url.pathname.split('/');
  const M = req.method;
  if (root === 'events' && M === 'GET') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write(': hi\n\n'); clients.add(res); res.on('close', () => clients.delete(res));
    return;
  }
  if (root === 'status' && M === 'GET') {
    const [c, g, gm] = await Promise.all([claude.status(), gpt.status(), gpt.models()]);
    return json(res, 200, {
      claude: { ...c, models: claude.MODELS.map((m) => ({ ...m, efforts: claude.EFFORTS })) },
      gpt: { ...g, models: [{ id: '', name: 'По умолчанию', efforts: ['low', 'medium', 'high'] }, ...gm] },
    });
  }
  if (root === 'settings') {
    if (M === 'PUT') store.saveSettings(await body(req));
    return json(res, 200, store.settings);
  }
  if (root !== 'chats') return json(res, 404, { error: 'Нет такого' });
  if (!id) return M === 'POST' ? json(res, 200, room.view(store.create())) : json(res, 200, store.list());

  const chat = store.get(id);
  if (!chat) return json(res, 404, { error: 'Чат не найден' });
  if (!action) {
    if (M === 'DELETE') { room.stop(id); store.remove(id); return json(res, 200, {}); }
    if (M === 'PATCH') { chat.title = String((await body(req)).title || chat.title).slice(0, 120); store.persist(chat); }
    return json(res, 200, room.view(chat));
  }
  if (M !== 'POST') return json(res, 405, { error: 'POST, пожалуйста' });
  if (action === 'stop') { room.stop(id); return json(res, 200, {}); }
  const b = await body(req);
  if (room.isRunning(id)) return json(res, 409, { error: 'Подожди, ещё отвечают' });
  if (action === 'send') {
    if (!b.text?.trim() && !b.attachments?.length) return json(res, 400, { error: 'Пустое сообщение' });
    if (b.replace && !room.rewind(chat, b.replace)) return json(res, 404, { error: 'Сообщение не найдено' });
    room.send(chat, b);
    return json(res, 200, {});
  }
  if (action === 'regenerate') return room.regenerate(chat, b.id) ? json(res, 200, {}) : json(res, 404, { error: 'Сообщение не найдено' });
  json(res, 404, { error: 'Нет такого' });
}

const server = http.createServer(async (req, res) => {
  try {
    // Сервер на localhost доступен любому сайту в твоём браузере. Проверка Host режет DNS rebinding, Origin режет CSRF
    if (!HOSTS.includes(req.headers.host)) return json(res, 403, { error: 'Чужой Host' });
    if (req.method !== 'GET' && !HOSTS.some((h) => req.headers.origin === `http://${h}`)) return json(res, 403, { error: 'Чужой Origin' });
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = STATIC[url.pathname];
    if (!f) return json(res, 404, { error: 'Нет такого' });
    const data = await readFile(f[0]);
    res.writeHead(200, { 'content-type': `${f[1]}; charset=utf-8`, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' });
    res.end(data);
  } catch (e) {
    if (!res.headersSent) json(res, e.code === 413 ? 413 : 500, { error: e.message }); else res.end();
  }
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Порт ${PORT} занят. Попробуй PORT=4318 npm start` : e);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => console.log(`\n  Чат открыт: http://localhost:${PORT}\n`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { gpt.shutdown(); process.exit(0); });
