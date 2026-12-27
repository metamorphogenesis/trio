const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const NAMES = { claude: 'Claude', gpt: 'GPT' };
const logo = (ai) => { const t = el('template'); t.innerHTML = `<svg class="logo" aria-hidden="true"><use href="#logo-${ai}"/></svg>`; return t.content; };
const ls = { get: (k, d) => localStorage.getItem('trio.' + k) ?? d, set: (k, v) => localStorage.setItem('trio.' + k, v) };

let chats = [], chat = null, settings = {}, status = null, files = [], editId = null, pinned = true;
let mode = ls.get('mode', 'turns').replace('debate', 'discussion'), first = ls.get('first', 'claude');

async function api(path, method = 'GET', body) {
  const r = await fetch('/api/' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const v = await r.json();
  if (!r.ok) throw new Error(v.error || r.statusText);
  return v;
}
let toastTimer;
const toast = (t) => { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000); };
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message === 'Failed to fetch' ? 'Сервер не отвечает. Он вообще запущен?' : e.message); } };
const copy = async (text, btn) => { await navigator.clipboard.writeText(text); const t = btn.textContent; btn.textContent = 'Скопировано'; setTimeout(() => { btn.textContent = t; }, 1200); };

// ---------- Markdown ----------
marked.setOptions({ gfm: true, breaks: true });
DOMPurify.addHook('afterSanitizeAttributes', (n) => { if (n.tagName === 'A') { n.target = '_blank'; n.rel = 'noopener noreferrer'; } });
function markdown(text) {
  const box = el('div', { className: 'md' });
  box.innerHTML = DOMPurify.sanitize(marked.parse(text), { FORBID_TAGS: ['style', 'form', 'input', 'button'], FORBID_ATTR: ['style', 'id'] });
  for (const code of box.querySelectorAll('pre > code')) {
    const lang = code.className.match(/language-([\w+#-]+)/)?.[1] || '';
    if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(code.textContent, { language: lang }).value;
    const btn = el('button', { type: 'button', textContent: 'Копировать' });
    btn.onclick = guard(() => copy(code.textContent, btn));
    const wrap = el('div', { className: 'code' }, el('div', {}, el('span', { textContent: lang || 'код' }), btn));
    code.parentElement.replaceWith(wrap); wrap.append(el('pre', {}, code));
  }
  return box;
}

// ---------- Лента ----------
const tool = (label, fn) => el('button', { type: 'button', textContent: label, onclick: fn });
function renderMessage(m) {
  const n = el('article', { className: `msg ${m.author === 'user' ? 'user' : 'ai ' + m.author} ${m.status}` });
  n.dataset.id = m.id;
  const tools = el('div', { className: 'tools' });
  if (m.author === 'user') {
    if (m.attachments?.length) n.append(el('div', { className: 'att' }, ...m.attachments.map((a) => chip(a))));
    if (m.text) n.append(el('div', { className: 'body', textContent: m.text }));
    tools.append(tool('Изменить', () => startEdit(m)));
  } else {
    const small = m.status === 'streaming' ? m.activity || '' : m.status === 'stopped' ? 'прервано' : new Date(m.ts).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
    n.append(el('div', { className: 'who' }, logo(m.author), NAMES[m.author], ...(m.phase === 'final' ? [el('span', { className: 'final', textContent: 'итоговый ответ' })] : []), el('small', { textContent: small })));
    n.append(m.text ? markdown(m.text) : el('div', { className: 'md' }));
    if (m.error) n.append(el('div', { className: 'err', textContent: m.error }));
    if (m.status !== 'streaming') tools.append(tool('Ответить заново', guard(() => {
      const below = chat.messages.slice(chat.messages.findIndex((x) => x.id === m.id) + 1).filter((x) => !m.group || x.group !== m.group).length;
      if (below && !confirm(`Сообщения ниже (${below}) будут удалены. Продолжить?`)) return;
      return api(`chats/${chat.id}/regenerate`, 'POST', { id: m.id });
    })));
  }
  if (m.text) tools.prepend(tool('Копировать', guard((e) => copy(m.text, e.target))));
  if (m.status !== 'streaming') n.append(tools);
  return n;
}
function placeMessage(m) {
  const node = renderMessage(m), old = $('log').querySelector(`[data-id="${m.id}"]`);
  if (old) return old.replaceWith(node);
  $('empty')?.remove();
  if (!m.group) return $('log').append(node);
  let g = $('log').querySelector(`[data-group="${m.group}"]`);
  if (!g) { g = el('div', { className: 'blind' }); g.dataset.group = m.group; $('log').append(g); }
  g.append(node);
}
const IDEAS = [
  ['discussion', 'Монолит или микросервисы для команды из трёх человек? Поспорьте.'],
  ['parallel', 'Напишите debounce на TypeScript с cancel и flush. Сравню решения.'],
  ['turns', 'Предложи архитектуру локального поиска по заметкам, а второй пусть найдёт в ней дыры.'],
];
function renderChat() {
  $('log').replaceChildren();
  $('title').textContent = chat?.title || 'Новый чат';
  $('export').hidden = !chat?.messages.length;
  if (chat?.messages.length) chat.messages.forEach(placeMessage);
  else $('log').append(el('div', { id: 'empty' }, el('h2', { textContent: 'Двое ИИ, один ты. Численный перевес не на твоей стороне.' }),
    el('p', { textContent: 'Спроси обоих сразу, устрой им дискуссию или позови одного через @.' }),
    ...IDEAS.map(([md, t]) => tool(t, () => { mode = md; $('input').value = t; syncBar(); grow(); $('input').focus(); }))));
  syncBar(); pinned = true; follow();
}
const dirty = new Set(); let frame = 0;
function paint() { // не чаще раза за кадр: перерисовка markdown на каждый токен уложит браузер
  frame = 0;
  for (const id of dirty) { const m = chat?.messages.find((x) => x.id === id); if (m) placeMessage(m); }
  dirty.clear(); follow();
}
const touch = (id) => { dirty.add(id); frame ||= requestAnimationFrame(paint); };
const follow = () => { if (pinned) $('scroll').scrollTop = $('scroll').scrollHeight; };
$('scroll').onscroll = () => { const s = $('scroll'); pinned = s.scrollHeight - s.scrollTop - s.clientHeight < 60; $('down').hidden = pinned; };
$('down').onclick = () => { pinned = true; follow(); };

// ---------- События с сервера ----------
const es = new EventSource('/api/events');
let dropped = false;
es.onerror = () => { dropped = true; };
es.onopen = guard(async () => { if (!dropped) return; dropped = false; await loadChats(); if (chat) await openChat(chat.id, true); });
es.onmessage = ({ data }) => {
  const e = JSON.parse(data);
  if (e.type === 'chat' || (e.type === 'run' && !e.running)) loadChats();
  if (e.chatId !== chat?.id) return;
  if (e.type === 'chat') { const was = chat.running; chat = e.chat; chat.running ||= was; renderChat(); }
  if (e.type === 'run') { chat.running = e.running; syncBar(); }
  if (e.type === 'message') {
    const i = chat.messages.findIndex((m) => m.id === e.message.id);
    if (i < 0) chat.messages.push(e.message); else chat.messages[i] = e.message;
    touch(e.message.id);
  }
  const m = chat.messages.find((x) => x.id === e.id);
  if (e.type === 'delta' && m) { m.text += e.delta; m.activity = ''; touch(m.id); }
  if (e.type === 'activity' && m) { m.activity = e.activity; touch(m.id); }
};

// ---------- Список чатов ----------
async function loadChats() { chats = await api('chats'); renderChats(); if (chat) { const c = chats.find((x) => x.id === chat.id); if (c) $('title').textContent = c.title; } }
function renderChats() {
  const q = $('search').value.trim().toLowerCase();
  $('chats').replaceChildren(...chats.filter((c) => !q || c.title.toLowerCase().includes(q) || c.haystack.includes(q)).map((c) => {
    const del = el('button', { className: 'del', textContent: '✕', onclick: guard(async () => {
      if (!confirm(`Удалить «${c.title}»?`)) return;
      await api('chats/' + c.id, 'DELETE');
      if (chat?.id === c.id) newChat();
      await loadChats();
    }) });
    del.setAttribute('aria-label', 'Удалить чат');
    return el('div', { className: 'chat' + (c.id === chat?.id ? ' on' : '') }, el('button', { className: 'open', textContent: c.title, title: c.title, onclick: guard(() => openChat(c.id)) }), del);
  }));
}
async function openChat(id, keep) {
  chat = await api('chats/' + id); ls.set('last', id);
  if (!keep) cancelEdit(); // при переподключении черновик не трогаем
  document.body.classList.remove('nav'); renderChat(); renderChats();
}
function newChat() { chat = null; ls.set('last', ''); cancelEdit(); document.body.classList.remove('nav'); renderChat(); renderChats(); $('input').focus(); }
$('new').onclick = newChat; $('search').oninput = renderChats;
$('menu').onclick = () => document.body.classList.toggle('nav'); $('scrim').onclick = () => document.body.classList.remove('nav');
$('title').onclick = guard(async () => {
  if (!chat) return;
  const t = prompt('Название чата', chat.title);
  if (t?.trim()) { chat.title = t.trim(); await api('chats/' + chat.id, 'PATCH', { title: chat.title }); await loadChats(); }
});
$('export').onclick = () => {
  const md = `# ${chat.title}\n\n` + chat.messages.map((m) => `**${NAMES[m.author] || settings.userName}:**\n\n${m.text}`).join('\n\n---\n\n') + '\n';
  const a = el('a', { href: URL.createObjectURL(new Blob([md], { type: 'text/markdown' })), download: chat.title.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 50) + '.md' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

// ---------- Ввод ----------
const grow = () => { const i = $('input'); i.style.height = 'auto'; i.style.height = i.scrollHeight + 'px'; };
function syncBar() {
  for (const b of $('mode').children) b.setAttribute('aria-checked', b.dataset.v === mode);
  $('first').textContent = `Первый: ${NAMES[first]}`; $('first').hidden = mode === 'parallel';
  $('send').textContent = chat?.running ? 'Стоп' : 'Отправить';
}
$('mode').onclick = (e) => { if (e.target.dataset.v) { mode = e.target.dataset.v; ls.set('mode', mode); syncBar(); } };
$('first').onclick = () => { first = first === 'claude' ? 'gpt' : 'claude'; ls.set('first', first); syncBar(); };
$('input').oninput = grow;
$('input').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!chat?.running) $('composer').requestSubmit(); } };
let sending = false;
$('composer').onsubmit = guard(async (e) => {
  e.preventDefault();
  if (sending) return;
  if (chat?.running) return api(`chats/${chat.id}/stop`, 'POST', {});
  const text = $('input').value.trim();
  if (!text && !files.length) return;
  sending = true;
  try {
    if (!chat) { chat = await api('chats', 'POST', {}); ls.set('last', chat.id); }
    await api(`chats/${chat.id}/send`, 'POST', { text, attachments: files, mode, first, replace: editId });
    cancelEdit();
  } finally { sending = false; }
});
function startEdit(m) {
  if (chat.running) return toast('Сначала останови ответ');
  editId = m.id; files = [...(m.attachments || [])]; $('input').value = m.text; $('editing').hidden = false; drawFiles(); grow(); $('input').focus();
}
function cancelEdit() { editId = null; files = []; $('input').value = ''; $('editing').hidden = true; drawFiles(); grow(); }
$('cancel-edit').onclick = cancelEdit;

// ---------- Вложения ----------
function chip(a, onDelete) {
  const n = el('div', { className: 'chip' }, a.kind === 'image' ? el('img', { src: a.dataUrl, alt: a.name }) : el('span', { textContent: a.name }));
  if (onDelete) { const b = el('button', { type: 'button', textContent: '✕', onclick: onDelete }); b.setAttribute('aria-label', 'Убрать ' + a.name); n.append(b); }
  return n;
}
const drawFiles = () => $('files').replaceChildren(...files.map((f) => chip(f, () => { files = files.filter((x) => x !== f); drawFiles(); })));
const addFiles = guard(async (list) => {
  for (const f of list) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) {
      if (f.size > 5e6) { toast(`${f.name}: картинка больше 5 МБ`); continue; }
      const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
      files.push({ kind: 'image', name: f.name, dataUrl });
    } else {
      if (f.size > 4e5) { toast(`${f.name}: текстовый файл больше 400 КБ`); continue; }
      const text = await f.text();
      if (text.includes('\0')) { toast(`${f.name}: это бинарник, а я понимаю картинки и текст`); continue; }
      files.push({ kind: 'text', name: f.name, text });
    }
  }
  drawFiles();
});
$('attach').onclick = () => $('file').click();
$('file').onchange = async (e) => { await addFiles([...e.target.files]); e.target.value = ''; };
$('input').onpaste = (e) => { if (e.clipboardData.files.length) { e.preventDefault(); addFiles([...e.clipboardData.files]); } };
addEventListener('dragover', (e) => { e.preventDefault(); $('composer').classList.add('drop'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('composer').classList.remove('drop'); });
addEventListener('drop', (e) => { e.preventDefault(); $('composer').classList.remove('drop'); addFiles([...e.dataTransfer.files]); });

// ---------- Аккаунты и настройки ----------
async function loadStatus() {
  status = await api('status');
  $('accounts').replaceChildren(...['claude', 'gpt'].map((a) => {
    const s = status[a], info = el('div', {}, el('b', { textContent: NAMES[a] }), ' ', el('span', { textContent: s.detail }));
    if (s.detail === 'не выполнен вход') info.append(el('br'), el('code', { textContent: `npm run login ${a}` }));
    return el('div', { className: `acc ${a}${s.ok ? ' ok' : ''}` }, info);
  }));
  if (!status.claude.ok || !status.gpt.ok) $('accounts').append(el('button', { className: 'link', textContent: 'Проверить снова', onclick: guard(loadStatus) }));
}
const S = $('settings'), F = S.querySelector('form').elements;
const applyTheme = () => { const t = ls.get('theme', ''); if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
function fillModels(a) {
  const ms = status?.[a].models || [{ id: '', name: 'По умолчанию', efforts: [] }], cur = settings[a];
  if (cur.model && !ms.some((m) => m.id === cur.model)) ms.push({ id: cur.model, name: cur.model, efforts: [] });
  const efforts = () => {
    const keep = F[a + '.effort'].value || cur.effort;
    F[a + '.effort'].replaceChildren(new Option('По умолчанию', ''), ...(ms.find((m) => m.id === F[a + '.model'].value)?.efforts || []).map((e) => new Option(e, e)));
    F[a + '.effort'].value = keep; if (F[a + '.effort'].selectedIndex < 0) F[a + '.effort'].value = '';
  };
  F[a + '.model'].replaceChildren(...ms.map((m) => new Option(m.name, m.id)));
  F[a + '.model'].value = cur.model; F[a + '.effort'].replaceChildren(); efforts(); F[a + '.model'].onchange = efforts;
}
$('open-settings').onclick = () => {
  F.userName.value = settings.userName; F.instructions.value = settings.instructions; F.web.checked = settings.web; F.theme.value = ls.get('theme', '');
  fillModels('claude'); fillModels('gpt'); S.returnValue = ''; S.showModal();
};
S.onclose = guard(async () => {
  if (S.returnValue !== 'save') return;
  const ai = (a) => ({ model: F[a + '.model'].value, effort: F[a + '.effort'].value });
  ls.set('theme', F.theme.value); applyTheme();
  settings = await api('settings', 'PUT', { userName: F.userName.value.trim() || 'Человек', instructions: F.instructions.value.trim(), web: F.web.checked, claude: ai('claude'), gpt: ai('gpt') });
});

applyTheme(); renderChat();
guard(async () => {
  settings = await api('settings'); await loadChats();
  const last = ls.get('last', ''); if (chats.some((c) => c.id === last)) await openChat(last);
  await loadStatus();
})();
