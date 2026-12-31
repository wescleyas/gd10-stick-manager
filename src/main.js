import './style.css';

// ---------- Config ----------
const SYSTEMS = [
  { id: 'FC',   name: 'NES / Famicom',   exts: ['.nes', '.fds'] },
  { id: 'SFC',  name: 'Super Nintendo',  exts: ['.smc', '.sfc'] },
  { id: 'GB',   name: 'Game Boy',        exts: ['.gb'] },
  { id: 'GBC',  name: 'Game Boy Color',  exts: ['.gbc'] },
  { id: 'GBA',  name: 'Game Boy Advance',exts: ['.gba'] },
  { id: 'MD',   name: 'Mega Drive',      exts: ['.md', '.bin', '.gen', '.smd'] },
  { id: 'PS1',  name: 'PlayStation',     exts: ['.bin', '.cue', '.img', '.iso', '.pbp'] },
  { id: 'ATARI',name: 'Atari',           exts: ['.a26', '.a78'] },
];

const ALL_GAME_EXTS = new Set(SYSTEMS.flatMap(s => s.exts));
const IGNORED_NAMES = new Set(['System Volume Information', '$RECYCLE.BIN', '.Spotlight-V100', '.fseventsd', '.Trashes']);

// ---------- State ----------
const state = {
  root: null,           // FileSystemDirectoryHandle
  rootName: '',
  files: [],            // { path, name, ext, size, kind, system, handle, parentHandle, dirPath }
  systemsFound: new Set(),
  issues: [],
  scan: null,           // summary
  selectedGame: null,
  sim: { running: false, games: [], systems: [], activeSystem: null, activeIndex: 0 },
  filter: 'all',
};

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const q = (s, el=document) => el.querySelector(s);
const qa = (s, el=document) => [...el.querySelectorAll(s)];

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return n + ' B';
  if (n < 1024*1024) return (n/1024).toFixed(1) + ' KB';
  if (n < 1024*1024*1024) return (n/(1024*1024)).toFixed(1) + ' MB';
  return (n/(1024*1024*1024)).toFixed(2) + ' GB';
}
function nowTime() {
  return new Date().toLocaleTimeString('pt-BR', { hour12: false });
}
function log(msg, cls='') {
  const el = $('log');
  const line = `[${nowTime()}] ${msg}`;
  const span = cls ? `<span class="t-${cls}">${esc(line)}</span>` : esc(line);
  if (el.textContent.includes('aguardando seleção do cartão')) el.innerHTML = '';
  el.innerHTML += (el.innerHTML ? '\n' : '') + span;
  el.scrollTop = el.scrollHeight;
}
function toast(msg, type='ok') {
  const box = $('toasts');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .2s'; setTimeout(() => t.remove(), 200); }, 2600);
}
function setGlobalStatus(text) { $('globalStatus').textContent = text; }

function supportsFS() {
  return typeof window.showDirectoryPicker === 'function';
}

// ---------- Navigation ----------
const TAB_META = {
  diagnostico: { title: 'Diagnóstico do cartão', eyebrow: 'Verificação e correção' },
  simulador:   { title: 'Simulador de TV',       eyebrow: 'Teste de boot na TV' },
  criar:       { title: 'Criar Game Stick GD10',  eyebrow: 'Preparar cartão novo' },
  jogos:       { title: 'Biblioteca de jogos',    eyebrow: 'Gerenciar jogos no cartão' },
};

function switchTab(tab) {
  qa('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  qa('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${tab}`));
  const meta = TAB_META[tab];
  $('tabTitle').textContent = meta.title;
  $('tabEyebrow').textContent = meta.eyebrow;
  // refresh tab-specific views
  if (tab === 'criar') renderBuildTree();
  if (tab === 'jogos') renderGames();
  if (tab === 'simulador') renderSimFromState();
}

qa('.nav-item').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

// ---------- File system helpers ----------
async function pickCard() {
  if (!supportsFS()) {
    showModal('Navegador incompatível',
      '<p>Seu navegador não suporta a API de acesso a pastas (<code>showDirectoryPicker</code>).</p><p>Use o <strong>Google Chrome</strong> ou <strong>Microsoft Edge</strong> no computador, e abra este app por <code>localhost</code> (ex.: <code>npm run dev</code>).</p>',
      [{ label: 'Entendi', primary: true, action: closeModal }]);
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    state.root = handle;
    state.rootName = handle.name || 'cartão';
    $('pickerName').textContent = state.rootName;
    $('pickerDot').className = 'dot dot-on';
    setGlobalStatus('cartão conectado');
    log(`cartão selecionado: ${state.rootName}`, 'ok');
    toast(`Cartão "${state.rootName}" selecionado.`);
    // auto-scan
    await scanCard();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    log(`erro ao selecionar cartão: ${e.message || e}`, 'err');
    toast('Não foi possível selecionar o cartão.', 'err');
  }
}

async function* walkDir(dirHandle, basePath = '') {
  for await (const [name, handle] of dirHandle.entries()) {
    if (IGNORED_NAMES.has(name)) continue;
    const path = basePath ? `${basePath}/${name}` : name;
    if (handle.kind === 'directory') {
      yield { path, name, kind: 'directory', handle, parentHandle: dirHandle, dirPath: basePath };
      yield* walkDir(handle, path);
    } else {
      yield { path, name, kind: 'file', handle, parentHandle: dirHandle, dirPath: basePath };
    }
  }
}

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i).toLowerCase() : '';
}
function baseName(name) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(0, i) : name;
}
function detectSystemForPath(path) {
  const top = path.split('/')[0].toUpperCase();
  const sys = SYSTEMS.find(s => s.id.toUpperCase() === top);
  if (sys) return sys.id;
  // also check nested like game/FC/...
  const parts = path.split('/').map(p => p.toUpperCase());
  for (const p of parts) {
    const m = SYSTEMS.find(s => s.id.toUpperCase() === p);
    if (m) return m.id;
  }
  return null;
}
function systemById(id) { return SYSTEMS.find(s => s.id === id); }

async function ensureDir(root, parts) {
  let cur = root;
  for (const part of parts) {
    cur = await cur.getDirectoryHandle(part, { create: true });
  }
  return cur;
}
async function writeTextFile(root, pathParts, content) {
  const dir = await ensureDir(root, pathParts.slice(0, -1));
  const name = pathParts[pathParts.length - 1];
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(content);
  await w.close();
}
async function fileExists(root, pathParts) {
  try {
    let cur = root;
    for (let i = 0; i < pathParts.length - 1; i++) cur = await cur.getDirectoryHandle(pathParts[i]);
    await cur.getFileHandle(pathParts[pathParts.length - 1]);
    return true;
  } catch { return false; }
}
async function dirExists(root, pathParts) {
  try {
    let cur = root;
    for (const p of pathParts) cur = await cur.getDirectoryHandle(p);
    return true;
  } catch { return false; }
}
function splitPath(p) { return p.split('/').filter(Boolean); }
// ---------- Scan ----------
async function scanCard() {
  if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; }
  setGlobalStatus('analisando...');
  $('btnScan').disabled = true;
  $('btnFix').disabled = true;
  log('iniciando análise do cartão...', 'dim');
  const files = [];
  const dirs = [];
  let totalSize = 0;
  try {
    for await (const entry of walkDir(state.root)) {
      if (entry.kind === 'directory') {
        dirs.push(entry);
      } else {
        let size = 0;
        try { const f = await entry.handle.getFile(); size = f.size; } catch { size = -1; }
        const ext = extOf(entry.name);
        const sys = detectSystemForPath(entry.path);
        files.push({ ...entry, ext, size, system: sys });
        if (size > 0) totalSize += size;
      }
    }
  } catch (e) {
    log(`falha ao ler cartão: ${e.message || e}`, 'err');
    toast('Erro ao ler o cartão. Verifique a permissão.', 'err');
    setGlobalStatus('erro na leitura');
    $('btnScan').disabled = false;
    return;
  }

  state.files = files;
  state.dirs = dirs;
  state.systemsFound = new Set(files.filter(f => f.system).map(f => f.system));

  // Build issues
  const issues = [];
  const push = (severity, title, desc, fixId=null, meta=null) => issues.push({ severity, title, desc, fixId, meta });

  // 1. Expected system folders
  const hasGameDir = dirs.some(d => ['game','games','roms','rom'].includes(d.name.toLowerCase()) && d.dirPath === '');
  const hasAnySystemDir = SYSTEMS.some(s => dirs.some(d => d.name.toUpperCase() === s.id && (d.dirPath === '' || d.dirPath.toLowerCase() === 'game' || d.dirPath.toLowerCase() === 'games' || d.dirPath.toLowerCase() === 'roms')));
  if (!hasGameDir && !hasAnySystemDir) {
    push('error', 'Estrutura de jogos ausente', 'Não encontrei pasta "game/" nem pastas de sistemas (FC, GBA, etc.). O GD10 pode não reconhecer os jogos.', 'create-structure');
  } else {
    push('ok', 'Estrutura de jogos encontrada', hasGameDir ? 'Pasta de jogos detectada.' : 'Pastas de sistemas detectadas na raiz.');
  }

  // 2. Config
  const hasConfig = files.some(f => f.name.toLowerCase() === 'settings.json' || f.name.toLowerCase() === 'config.json' || f.name.toLowerCase() === 'config.ini');
  if (!hasConfig) {
    push('warn', 'Arquivo de configuração ausente', 'Não encontrei settings.json/config.ini. O app pode gerar um settings.json padrão.', 'create-config');
  } else {
    push('ok', 'Configuração presente', 'Arquivo de configuração encontrado.');
  }

  // 3. Game list/index
  const hasList = files.some(f => /gamelist|game.?list|games\.json/i.test(f.name));
  if (!hasList) {
    push('warn', 'Índice de jogos ausente', 'Nenhum game-list.json encontrado. Posso gerar um índice com base nos jogos detectados.', 'create-gamelist');
  } else {
    push('ok', 'Índice de jogos presente', 'Lista de jogos encontrada.');
  }

  // 4. Empty files
  const emptyFiles = files.filter(f => f.size === 0);
  if (emptyFiles.length > 0) {
    push('warn', `${emptyFiles.length} arquivo(s) vazio(s) (0 B)`, `Arquivos com 0 byte podem indicar cópia interrompida: ${emptyFiles.slice(0,4).map(f=>f.path).join(', ')}${emptyFiles.length>4?'...':''}`, null, { emptyFiles });
  }

  // 5. Unreadable files
  const unreadable = files.filter(f => f.size < 0);
  if (unreadable.length > 0) {
    push('error', `${unreadable.length} arquivo(s) ilegível(is)`, 'Não foi possível ler o tamanho/metadados. Isso pode indicar problema no cartão ou permissão.', null);
  }

  // 6. Duplicate names per folder
  const byDir = new Map();
  for (const f of files) {
    const key = f.dirPath + '::' + f.name.toLowerCase();
    if (!byDir.has(key)) byDir.set(key, []);
    byDir.get(key).push(f);
  }
  // case-insensitive duplicates (different casing)
  const seenNames = new Map();
  const dupes = [];
  for (const f of files) {
    const k = (f.dirPath + '::' + baseName(f.name).toLowerCase().trim());
    if (!seenNames.has(k)) seenNames.set(k, []);
    seenNames.get(k).push(f);
  }
  for (const [k, arr] of seenNames) {
    if (arr.length > 1) {
      // same base name in same dir with same ext is a real dupe
      const byExt = new Map();
      for (const a of arr) { const ek = a.ext; if(!byExt.has(ek)) byExt.set(ek,[]); byExt.get(ek).push(a); }
      for (const [ek, xs] of byExt) { if (xs.length > 1) dupes.push(xs); }
    }
  }
  if (dupes.length > 0) {
    push('warn', `${dupes.length} possível(is) duplicata(s)`, 'Há arquivos com nome repetido na mesma pasta. Isso pode confundir o menu do game stick.');
  } else {
    push('ok', 'Sem duplicatas óbvias', 'Nenhum nome duplicado detectado na mesma pasta.');
  }

  // 7. Weird names
  const badNames = files.filter(f => /[<>:"|?*]/.test(f.name) || f.name.trim() !== f.name || f.name.length > 120);
  if (badNames.length > 0) {
    push('warn', `${badNames.length} nome(s) problemático(s)`, `Nomes com caracteres inválidos, espaços nas pontas ou muito longos: ${badNames.slice(0,3).map(f=>f.name).join(', ')}`, null);
  }

  // 8. Games detected
  const gameFiles = files.filter(f => isGameFile(f));
  if (gameFiles.length === 0) {
    push('warn', 'Nenhum jogo detectado', 'Não encontrei ROMs com extensões conhecidas nas pastas. Adicione jogos na aba "Jogos" ou confirme a estrutura.');
  } else {
    push('ok', `${gameFiles.length} jogo(s) detectado(s)`, `Jogos encontrados em ${state.systemsFound.size || 1} sistema(s).`);
  }

  // 9. Orphan game files at root
  const rootGames = files.filter(f => f.dirPath === '' && isGameFile(f));
  if (rootGames.length > 0) {
    push('warn', `${rootGames.length} jogo(s) solto(s) na raiz`, 'ROMs na raiz podem não aparecer no menu. O ideal é mover para a pasta do sistema (ex.: game/FC/).', 'organize-root-games', { rootGames });
  }

  // 10. Large filename / non-ascii heavy (info only) - skip to avoid noise

  state.issues = issues;
  state.scan = {
    totalFiles: files.length,
    totalDirs: dirs.length,
    totalSize,
    gameCount: gameFiles.length,
    systems: [...state.systemsFound],
  };

  renderIssues();
  renderHealth();
  renderGames();
  renderSimFromState();
  renderBuildTree();

  const errCount = issues.filter(i => i.severity === 'error').length;
  const warnCount = issues.filter(i => i.severity === 'warn').length;
  const fixable = issues.some(i => i.fixId);
  $('btnFix').disabled = !fixable;
  $('btnScan').disabled = false;

  if (errCount > 0) { $('pickerDot').className = 'dot dot-warn'; setGlobalStatus(`${errCount} erro(s)`); }
  else if (warnCount > 0) { $('pickerDot').className = 'dot dot-on'; setGlobalStatus(`${warnCount} aviso(s)`); }
  else { $('pickerDot').className = 'dot dot-on'; setGlobalStatus('saudável'); }

  log(`análise concluída: ${files.length} arquivos, ${gameFiles.length} jogos, ${errCount} erro(s), ${warnCount} aviso(s).`, errCount ? 'warn' : 'ok');
}

function isGameFile(f) {
  if (f.kind !== 'file') return false;
  const ext = f.ext.toLowerCase();
  if (!ALL_GAME_EXTS.has(ext)) return false;
  // avoid treating bios/system bins as games when in root config-like places
  const p = f.path.toLowerCase();
  if (p.includes('bios/')) return false;
  return true;
}
function renderHealth() {
  const s = state.scan;
  if (!s) return;
  $('mFiles').textContent = String(s.totalFiles);
  $('mGames').textContent = String(s.gameCount);
  $('mSystems').textContent = String(s.systems.length);
  $('mSize').textContent = fmtBytes(s.totalSize);

  const errors = state.issues.filter(i => i.severity === 'error').length;
  const warns = state.issues.filter(i => i.severity === 'warn').length;
  let score = 100 - errors * 18 - warns * 7;
  if (s.gameCount === 0) score -= 10;
  score = Math.max(0, Math.min(100, Math.round(score)));

  $('scoreNum').textContent = String(score);
  const ring = $('scoreRing');
  const circ = 327;
  ring.style.strokeDashoffset = String(circ - (circ * score / 100));
  ring.style.stroke = score >= 80 ? 'var(--accent)' : score >= 50 ? 'var(--warn)' : 'var(--danger)';
}

function renderIssues() {
  const list = $('issuesList');
  const filter = state.filter;
  const items = state.issues.filter(i => filter === 'all' ? true : i.severity === filter);
  const err = state.issues.filter(i=>i.severity==='error').length;
  const warn = state.issues.filter(i=>i.severity==='warn').length;
  const ok = state.issues.filter(i=>i.severity==='ok').length;
  $('issuesSummary').textContent = state.issues.length ? `${err} erro(s), ${warn} aviso(s), ${ok} ok.` : 'Nenhuma análise ainda.';

  // update chips counts
  qa('.chip[data-filter]').forEach(ch => {
    const f = ch.dataset.filter;
    const n = f === 'all' ? state.issues.length : state.issues.filter(i=>i.severity===f).length;
    const labels = { all:'Todos', error:'Erros', warn:'Avisos', ok:'Ok' };
    ch.textContent = `${labels[f]} (${n})`;
    ch.classList.toggle('active', f === filter);
  });

  if (!items.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">◎</div><p>${state.issues.length ? 'Nada neste filtro.' : 'Selecione um cartão e clique em <strong>Analisar cartão</strong>.'}</p></div>`;
    return;
  }
  const icon = { error:'!', warn:'~', ok:'✓' };
  const tag = { error:'erro', warn:'aviso', ok:'ok' };
  list.innerHTML = items.map(i => `
    <div class="issue ${i.severity}">
      <div class="issue-icon">${icon[i.severity]}</div>
      <div style="min-width:0">
        <p class="issue-title">${esc(i.title)}</p>
        <p class="issue-desc">${esc(i.desc)}</p>
      </div>
      <span class="issue-tag">${i.fixId ? 'corrigível' : tag[i.severity]}</span>
    </div>
  `).join('');
}

// ---------- Fixes ----------
async function applyFixes() {
  if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; }
  const fixable = state.issues.filter(i => i.fixId);
  if (!fixable.length) { toast('Não há correções automáticas pendentes.'); return; }

  $('btnFix').disabled = true;
  setGlobalStatus('corrigindo...');
  log('aplicando correções...', 'dim');
  let done = 0;

  for (const issue of fixable) {
    try {
      if (issue.fixId === 'create-structure') {
        await createBaseStructure(state.root, getSelectedSystems());
        log('estrutura de pastas criada.', 'ok'); done++;
      } else if (issue.fixId === 'create-config') {
        await writeDefaultConfig(state.root);
        log('settings.json criado.', 'ok'); done++;
      } else if (issue.fixId === 'create-gamelist') {
        await writeGameList(state.root);
        log('game-list.json gerado.', 'ok'); done++;
      } else if (issue.fixId === 'organize-root-games') {
        const moved = await organizeRootGames(issue.meta?.rootGames || []);
        log(`${moved} jogo(s) movido(s) da raiz para pastas de sistema.`, 'ok'); done++;
      }
    } catch (e) {
      log(`falha ao corrigir "${issue.title}": ${e.message || e}`, 'err');
    }
  }

  toast(done ? `${done} correção(ões) aplicada(s).` : 'Nenhuma correção aplicada.', done ? 'ok' : 'err');
  await scanCard();
}

async function createBaseStructure(root, systems) {
  const sys = systems && systems.length ? systems : SYSTEMS;
  await ensureDir(root, ['game']);
  for (const s of sys) {
    await ensureDir(root, ['game', s.id]);
  }
  await ensureDir(root, ['config']);
  await ensureDir(root, ['saves']);
}

async function writeDefaultConfig(root) {
  const cfg = {
    name: 'GAME STICK GD10',
    version: 1,
    language: 'pt-BR',
    display: { hdmi: true, aspect: '16:9' },
    audio: { volume: 80 },
    lastUpdated: new Date().toISOString(),
    managedBy: 'GD10 Card Manager'
  };
  await ensureDir(root, ['config']);
  await writeTextFile(root, ['config', 'settings.json'], JSON.stringify(cfg, null, 2));
  // also write a root config for compatibility
  if (!(await fileExists(root, ['config.ini']))) {
    await writeTextFile(root, ['config.ini'], [
      '[system]',
      'name=GAME STICK GD10',
      'language=pt-BR',
      'aspect=16:9',
      'volume=80',
      ''
    ].join('\n'));
  }
}

async function writeGameList(root) {
  // rebuild from current state.files (rescan first if empty)
  const games = state.files.filter(f => isGameFile(f));
  const list = games.map((f, i) => ({
    id: i + 1,
    name: baseName(f.name),
    file: f.path,
    system: f.system || guessSystemByExt(f.ext) || 'UNKNOWN',
    size: f.size >= 0 ? f.size : null
  }));
  await ensureDir(root, ['config']);
  await writeTextFile(root, ['config', 'game-list.json'], JSON.stringify({ generatedAt: new Date().toISOString(), count: list.length, games: list }, null, 2));
}

function guessSystemByExt(ext) {
  const e = ext.toLowerCase();
  const found = SYSTEMS.find(s => s.exts.includes(e) && e !== '.bin'); // .bin ambiguous
  if (found) return found.id;
  if (e === '.bin' || e === '.cue' || e === '.iso' || e === '.img' || e === '.pbp') return 'PS1';
  return null;
}

async function organizeRootGames(rootGames) {
  let moved = 0;
  for (const g of rootGames) {
    const sys = guessSystemByExt(g.ext) || 'MISC';
    try {
      const targetDir = await ensureDir(state.root, ['game', sys]);
      // read and write copy
      const file = await g.handle.getFile();
      const newHandle = await targetDir.getFileHandle(g.name, { create: true });
      const w = await newHandle.createWritable();
      await w.write(file);
      await w.close();
      // remove original
      await g.parentHandle.removeEntry(g.name);
      moved++;
    } catch (e) {
      log(`não foi possível mover ${g.name}: ${e.message || e}`, 'warn');
    }
  }
  return moved;
}
// ---------- Simulator ----------
function resetSim() {
  state.sim.running = false;
  $('tvIdle').classList.remove('hidden');
  $('tvBoot').classList.add('hidden');
  $('tvMenu').classList.add('hidden');
  $('tvGame').classList.add('hidden');
  $('bootBar').style.width = '0%';
  $('bootText').textContent = 'Inicializando...';
  ['structure','config','games','readable','menu'].forEach(k => {
    const d = $(`ck-${k}`); const v = $(`ck-${k}-v`);
    d.className = 'sim-check-dot'; v.textContent = '—';
  });
}

function renderSimFromState() {
  // keep menu data in sync if we already scanned
  if (state.scan) {
    const games = state.files.filter(isGameFile).map(f => ({
      name: baseName(f.name), file: f.path, system: f.system || guessSystemByExt(f.ext) || 'OUTROS', size: f.size, handle: f.handle
    }));
    const systems = [...new Set(games.map(g => g.system))];
    const order = SYSTEMS.map(s=>s.id);
    systems.sort((a,b) => (order.indexOf(a)===-1?999:order.indexOf(a)) - (order.indexOf(b)===-1?999:order.indexOf(b)));
    state.sim.games = games;
    state.sim.systems = systems;
  }
}

async function runSimulation() {
  if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; }
  if (state.sim.running) return;
  // ensure we have fresh scan data
  if (!state.scan) await scanCard();
  renderSimFromState();

  state.sim.running = true;
  resetSim();
  $('tvIdle').classList.add('hidden');
  $('tvBoot').classList.remove('hidden');
  $('btnBoot').disabled = true;

  const setCk = (k, status, text) => {
    $(`ck-${k}`).className = 'sim-check-dot ' + status;
    $(`ck-${k}-v`).textContent = text;
  };
  const wait = (ms) => new Promise(r => setTimeout(r, ms));

  const steps = [
    { pct: 10, text: 'Lendo cartão de memória...' },
    { pct: 25, text: 'Verificando estrutura...' },
    { pct: 45, text: 'Carregando configuração...' },
    { pct: 65, text: 'Indexando jogos...' },
    { pct: 85, text: 'Montando menu...' },
    { pct: 100, text: 'Pronto.' },
  ];

  for (const s of steps) {
    $('bootBar').style.width = s.pct + '%';
    $('bootText').textContent = s.text;
    await wait(450);
  }

  // checks
  setCk('structure', 'run', 'verificando...');
  await wait(350);
  const hasStructure = state.dirs.some(d => ['game','games','roms','rom'].includes(d.name.toLowerCase())) || state.systemsFound.size > 0;
  setCk('structure', hasStructure ? 'ok' : 'warn', hasStructure ? 'ok' : 'ausente');

  setCk('config', 'run', 'verificando...');
  await wait(300);
  const hasConfig = state.files.some(f => /settings\.json|config\.json|config\.ini|game-list\.json/i.test(f.name));
  setCk('config', hasConfig ? 'ok' : 'warn', hasConfig ? 'ok' : 'padrão');

  setCk('games', 'run', 'contando...');
  await wait(300);
  const games = state.sim.games;
  setCk('games', games.length > 0 ? 'ok' : 'warn', `${games.length} jogo(s)`);

  setCk('readable', 'run', 'testando leitura...');
  await wait(300);
  let readable = 0; let readErrors = 0;
  const sample = games.slice(0, Math.min(12, games.length));
  for (const g of sample) {
    try {
      const f = await g.handle.getFile();
      // read a tiny slice to confirm access
      await f.slice(0, Math.min(1024, f.size)).arrayBuffer();
      readable++;
    } catch { readErrors++; }
  }
  if (games.length === 0) {
    setCk('readable', 'warn', 'sem jogos');
  } else if (readErrors === 0) {
    setCk('readable', 'ok', `${readable}/${sample.length} lidos`);
  } else {
    setCk('readable', 'err', `${readErrors} falha(s)`);
  }

  setCk('menu', 'run', 'montando...');
  await wait(350);
  setCk('menu', games.length > 0 ? 'ok' : 'warn', games.length > 0 ? 'pronto' : 'vazio');

  await wait(400);
  showTvMenu();
  $('btnBoot').disabled = false;
  state.sim.running = false;

  const allOk = hasStructure && games.length > 0 && readErrors === 0;
  $('tvFootStatus').textContent = allOk ? 'teste ok' : 'teste com avisos';
  log(`simulação concluída: ${games.length} jogos, ${readErrors} falha(s) de leitura.`, readErrors ? 'warn' : 'ok');
  setGlobalStatus(allOk ? 'simulação ok' : 'simulação com avisos');
}

function showTvMenu() {
  $('tvBoot').classList.add('hidden');
  $('tvGame').classList.add('hidden');
  $('tvMenu').classList.remove('hidden');
  renderTvMenu();
}

function renderTvMenu() {
  const systems = state.sim.systems;
  const games = state.sim.games;
  $('tvMenuCount').textContent = `${games.length} jogo${games.length === 1 ? '' : 's'}`;

  if (!state.sim.activeSystem || !systems.includes(state.sim.activeSystem)) {
    state.sim.activeSystem = systems[0] || null;
  }

  const sysEl = $('tvSystems');
  if (!systems.length) {
    sysEl.innerHTML = '<div class="tv-sys active">VAZIO</div>';
    $('tvGames').innerHTML = '<div style="padding:18px;color:#89a6b0;font-size:13px;">Nenhum jogo encontrado no cartão.</div>';
    return;
  }
  sysEl.innerHTML = systems.map(s => {
    const count = games.filter(g => g.system === s).length;
    const label = systemById(s)?.name || s;
    return `<div class="tv-sys ${s === state.sim.activeSystem ? 'active' : ''}" data-sys="${esc(s)}">${esc(s)} <span style="opacity:.6;font-size:11px">(${count})</span></div>`;
  }).join('');

  sysEl.querySelectorAll('.tv-sys').forEach(el => {
    el.addEventListener('click', () => {
      state.sim.activeSystem = el.dataset.sys;
      state.sim.activeIndex = 0;
      renderTvMenu();
    });
  });

  renderTvGames();
}

function renderTvGames() {
  const games = state.sim.games.filter(g => g.system === state.sim.activeSystem);
  const wrap = $('tvGames');
  if (!games.length) {
    wrap.innerHTML = '<div style="padding:18px;color:#89a6b0;font-size:13px;">Nenhum jogo neste sistema.</div>';
    return;
  }
  if (state.sim.activeIndex >= games.length) state.sim.activeIndex = 0;
  wrap.innerHTML = games.map((g, i) => `
    <div class="tv-game-item ${i === state.sim.activeIndex ? 'active' : ''}" data-gi="${i}">
      <span>${esc(g.name)}</span>
      <span class="g-sys">${fmtBytes(g.size)}</span>
    </div>
  `).join('');
  wrap.querySelectorAll('.tv-game-item').forEach(el => {
    el.addEventListener('click', () => {
      state.sim.activeIndex = Number(el.dataset.gi);
      renderTvGames();
    });
    el.addEventListener('dblclick', () => {
      state.sim.activeIndex = Number(el.dataset.gi);
      launchSelectedGame();
    });
  });
}

function moveTvSelection(dir) {
  const games = state.sim.games.filter(g => g.system === state.sim.activeSystem);
  if (!games.length) return;
  state.sim.activeIndex = (state.sim.activeIndex + dir + games.length) % games.length;
  renderTvGames();
  // keep active in view
  const active = $('tvGames').querySelector('.tv-game-item.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

async function launchSelectedGame() {
  const games = state.sim.games.filter(g => g.system === state.sim.activeSystem);
  const g = games[state.sim.activeIndex];
  if (!g) return;
  $('tvMenu').classList.add('hidden');
  $('tvGame').classList.remove('hidden');
  $('tvGameSystem').textContent = (systemById(g.system)?.name || g.system).toUpperCase();
  $('tvGameName').textContent = g.name;
  $('tvGameMsg').textContent = 'Carregando ROM do cartão...';
  const pulse = $('tvGame').querySelector('.tv-game-pulse');
  pulse.classList.remove('done');

  try {
    const file = await g.handle.getFile();
    // read a real chunk to validate
    const buf = await file.slice(0, Math.min(65536, file.size)).arrayBuffer();
    await new Promise(r => setTimeout(r, 900));
    if (buf.byteLength > 0 || file.size === 0) {
      pulse.classList.add('done');
      $('tvGameMsg').textContent = `Arquivo lido com sucesso (${fmtBytes(file.size)}). Dados OK para execução.`;
      log(`simulação: "${g.name}" lido com sucesso (${fmtBytes(file.size)}).`, 'ok');
    } else {
      throw new Error('arquivo vazio');
    }
  } catch (e) {
    pulse.classList.add('done');
    pulse.style.borderColor = 'var(--danger)';
    $('tvGameMsg').textContent = `Falha ao ler o arquivo: ${e.message || e}`;
    log(`simulação: falha ao ler "${g.name}": ${e.message || e}`, 'err');
  }
}
// ---------- Builder (Criar GD10) ----------
function getSelectedSystems() {
  const picks = qa('.sys-pill.active');
  const ids = picks.map(p => p.dataset.sys);
  return SYSTEMS.filter(s => ids.includes(s.id));
}

function renderSystemPills() {
  const wrap = $('systemsPick');
  wrap.innerHTML = SYSTEMS.map(s => `
    <button type="button" class="sys-pill active" data-sys="${s.id}" title="${esc(s.name)}">
      ${s.id} <small>${esc(s.exts[0])}</small>
    </button>
  `).join('');
  wrap.querySelectorAll('.sys-pill').forEach(btn => {
    btn.addEventListener('click', () => { btn.classList.toggle('active'); renderBuildTree(); });
  });
}

function renderBuildTree() {
  const systems = getSelectedSystems();
  const name = $('buildName').value.trim() || 'GAME-STICK-GD10';
  const wantConfig = $('optSampleConfig').checked;
  const wantReadme = $('optReadme').checked;
  const lines = [];
  lines.push(`<span class="t-dir">${esc(state.rootName || 'CARTÃO')}/</span>`);
  lines.push(`├── <span class="t-dir">game/</span>`);
  systems.forEach((s, idx) => {
    const last = idx === systems.length - 1 && !wantConfig;
    const branch = last ? '└──' : '├──';
    lines.push(`│   ${branch} <span class="t-dir">${s.id}/</span> <span class="t-dim">(${esc(s.name)})</span>`);
  });
  if (wantConfig) {
    lines.push(`├── <span class="t-dir">config/</span>`);
    lines.push(`│   ├── <span class="t-file">settings.json</span>`);
    lines.push(`│   └── <span class="t-file">game-list.json</span>`);
    lines.push(`├── <span class="t-dir">saves/</span>`);
    lines.push(`├── <span class="t-file">config.ini</span>`);
  } else {
    lines.push(`├── <span class="t-dir">saves/</span>`);
  }
  if (wantReadme) lines.push(`└── <span class="t-file">LEIA-ME.txt</span>`);
  else lines[lines.length-1] = lines[lines.length-1].replace('├──', '└──');
  // show game count if we have files
  $('buildTree').innerHTML = lines.join('\n') + `\n\n<span class="t-dim">Nome: ${esc(name)} · ${systems.length} sistema(s) selecionado(s)</span>`;
}

async function buildStructure() {
  if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; }
  const systems = getSelectedSystems();
  if (!systems.length) { toast('Selecione ao menos um sistema.', 'err'); return; }
  $('btnBuild').disabled = true;
  $('buildResult').className = 'build-result';
  $('buildResult').textContent = 'Criando estrutura...';
  try {
    await createBaseStructure(state.root, systems);
    if ($('optSampleConfig').checked) {
      await writeDefaultConfig(state.root);
      // write empty game list
      await ensureDir(state.root, ['config']);
      await writeTextFile(state.root, ['config', 'game-list.json'], JSON.stringify({ generatedAt: new Date().toISOString(), count: 0, games: [] }, null, 2));
    }
    if ($('optReadme').checked) {
      const name = $('buildName').value.trim() || 'GAME STICK GD10';
      const txt = [
        name,
        '=================================',
        '',
        'Estrutura criada pelo GD10 Card Manager.',
        '',
        'Como usar:',
        '1. Coloque suas ROMs dentro da pasta game/<SISTEMA>/.',
        '   Exemplo: game/GBA/meu-jogo.gba',
        '2. Sistemas criados:',
        ...systems.map(s => `   - game/${s.id}/  (${s.name})  ${s.exts.join(', ')}`),
        '3. Se tiver BIOS do emulador, coloque na pasta bios/ (se necessário).',
        '4. Depois de adicionar jogos, volte ao GD10 Card Manager e use:',
        '   - "Diagnóstico" para verificar',
        '   - "Simulador TV" para testar o boot/menu',
        '   - "Jogos" para adicionar/remover jogos pelo app',
        '',
        'Observação: firmware/BIOS proprietários do GD10 não são incluídos.',
        ''
      ].join('\n');
      await writeTextFile(state.root, ['LEIA-ME.txt'], txt);
    }
    $('buildResult').className = 'build-result ok';
    $('buildResult').textContent = 'Estrutura criada com sucesso. Você já pode adicionar jogos na aba "Jogos".';
    log(`estrutura GD10 criada (${systems.length} sistemas).`, 'ok');
    toast('Estrutura criada no cartão.');
    await scanCard();
  } catch (e) {
    $('buildResult').className = 'build-result err';
    $('buildResult').textContent = `Erro: ${e.message || e}`;
    log(`erro ao criar estrutura: ${e.message || e}`, 'err');
    toast('Falha ao criar estrutura.', 'err');
  } finally {
    $('btnBuild').disabled = false;
  }
}

async function importBasePack() {
  if (!state.root) { toast('Selecione o cartão de destino primeiro.', 'err'); return; }
  if (!supportsFS()) { toast('Navegador incompatível.', 'err'); return; }
  try {
    const src = await window.showDirectoryPicker({ mode: 'read' });
    const confirm = await confirmModal(
      'Importar pack base',
      `<p>Isso vai copiar os arquivos de <strong>${esc(src.name)}</strong> para o cartão <strong>${esc(state.rootName)}</strong>.</p><p>Arquivos existentes com o mesmo nome serão substituídos. Nada será apagado além disso.</p>`
    );
    if (!confirm) return;
    setGlobalStatus('importando...');
    log(`importando pack base de "${src.name}"...`, 'dim');
    let copied = 0;
    for await (const entry of walkDir(src)) {
      if (entry.kind !== 'file') continue;
      try {
        const parts = splitPath(entry.path);
        const dir = await ensureDir(state.root, parts.slice(0, -1));
        const file = await entry.handle.getFile();
        const fh = await dir.getFileHandle(entry.name, { create: true });
        const w = await fh.createWritable();
        await w.write(file);
        await w.close();
        copied++;
        if (copied % 25 === 0) log(`${copied} arquivos copiados...`, 'dim');
      } catch (e) {
        log(`falha ao copiar ${entry.path}: ${e.message || e}`, 'warn');
      }
    }
    log(`importação concluída: ${copied} arquivo(s) copiados.`, 'ok');
    toast(`Pack importado (${copied} arquivos).`);
    await scanCard();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    log(`erro na importação: ${e.message || e}`, 'err');
    toast('Falha ao importar pack.', 'err');
  }
}
// ---------- Games manager ----------
function renderGames() {
  const all = state.files.filter(isGameFile);
  const search = ($('gameSearch').value || '').trim().toLowerCase();
  const sysFilter = $('gameSystemFilter').value || 'all';
  const sort = $('gameSort').value || 'name';

  // update system filter options
  const sysSel = $('gameSystemFilter');
  const systems = [...new Set(all.map(g => g.system || guessSystemByExt(g.ext) || 'OUTROS'))];
  const order = SYSTEMS.map(s=>s.id);
  systems.sort((a,b)=>(order.indexOf(a)===-1?999:order.indexOf(a))-(order.indexOf(b)===-1?999:order.indexOf(b)));
  const current = sysSel.value;
  sysSel.innerHTML = '<option value="all">Todos os sistemas</option>' + systems.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  if ([...sysSel.options].some(o=>o.value===current)) sysSel.value = current;

  let items = all.filter(g => {
    const sys = g.system || guessSystemByExt(g.ext) || 'OUTROS';
    if (sysFilter !== 'all' && sys !== sysFilter) return false;
    if (search && !g.name.toLowerCase().includes(search) && !sys.toLowerCase().includes(search)) return false;
    return true;
  });

  items.sort((a,b) => {
    if (sort === 'size') return (b.size||0) - (a.size||0);
    if (sort === 'system') {
      const sa = a.system || guessSystemByExt(a.ext) || ''; const sb = b.system || guessSystemByExt(b.ext) || '';
      return sa.localeCompare(sb) || a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name, 'pt-BR');
  });

  $('gamesSummary').textContent = `${items.length} jogo(s)${items.length !== all.length ? ` de ${all.length}` : ''} · ${fmtBytes(items.reduce((s,g)=>s+(g.size>0?g.size:0),0))}`;

  const list = $('gamesList');
  if (!items.length) {
    list.innerHTML = `<div class="empty-state"><div class="empty-icon">🎮</div><p>${all.length ? 'Nenhum jogo bate com o filtro.' : 'Nenhum jogo carregado. Selecione um cartão e clique em <strong>Atualizar</strong>.'}</p></div>`;
    return;
  }
  list.innerHTML = items.map(g => {
    const sys = g.system || guessSystemByExt(g.ext) || 'OUTROS';
    const sel = state.selectedGame && state.selectedGame.path === g.path;
    return `
      <div class="game-row ${sel ? 'selected' : ''}" data-path="${esc(g.path)}">
        <div style="min-width:0">
          <div class="game-name" title="${esc(g.name)}">${esc(baseName(g.name))}</div>
          <div class="game-meta">${esc(g.path)}</div>
        </div>
        <span class="game-sys-badge">${esc(sys)}</span>
        <span class="game-size">${fmtBytes(g.size)}</span>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.game-row').forEach(row => {
    row.addEventListener('click', () => {
      const p = row.dataset.path;
      state.selectedGame = state.files.find(f => f.path === p) || null;
      renderGames();
      renderGameDetail();
    });
  });
}

function renderGameDetail() {
  const g = state.selectedGame;
  const box = $('gameDetail');
  const actions = $('detailActions');
  if (!g) {
    box.innerHTML = '<div class="empty-state small"><div class="empty-icon">◇</div><p>Selecione um jogo na lista.</p></div>';
    actions.style.display = 'none';
    return;
  }
  const sys = g.system || guessSystemByExt(g.ext) || 'OUTROS';
  const sysName = systemById(sys)?.name || sys;
  box.innerHTML = `
    <div class="detail-block"><div class="detail-k">Nome</div><div class="detail-v">${esc(baseName(g.name))}</div></div>
    <div class="detail-block"><div class="detail-k">Arquivo</div><div class="detail-v mono">${esc(g.name)}</div></div>
    <div class="detail-block"><div class="detail-k">Caminho no cartão</div><div class="detail-v mono">${esc(g.path)}</div></div>
    <div class="detail-block"><div class="detail-k">Sistema</div><div class="detail-v">${esc(sys)} <span style="color:var(--muted)">· ${esc(sysName)}</span></div></div>
    <div class="detail-block"><div class="detail-k">Tamanho</div><div class="detail-v">${fmtBytes(g.size)}</div></div>
    <div class="detail-block"><div class="detail-k">Status</div><div class="detail-v" style="color:${g.size === 0 ? 'var(--warn)' : 'var(--accent)'}">${g.size === 0 ? 'Vazio (0 B) — pode estar corrompido' : 'Arquivo presente e legível'}</div></div>
  `;
  actions.style.display = 'flex';
}

async function addGamesFlow(fileList) {
  if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; }
  let files = fileList ? [...fileList] : null;
  if (!files) {
    // open file picker
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.multiple = true;
    inp.accept = [...ALL_GAME_EXTS, '.zip', '.7z'].join(',');
    const picked = await new Promise(resolve => { inp.onchange = () => resolve([...inp.files || []]); inp.click(); });
    files = picked;
  }
  if (!files || !files.length) return;

  setGlobalStatus('copiando jogos...');
  let added = 0; let skipped = 0;
  for (const file of files) {
    const ext = extOf(file.name).toLowerCase();
    const sys = guessSystemByExt(ext);
    if (!sys && !ALL_GAME_EXTS.has(ext)) {
      // allow anyway but put in MISC
    }
    const targetSys = sys || 'MISC';
    // ensure base structure exists
    try {
      const targetDir = await ensureDir(state.root, ['game', targetSys]);
      const fh = await targetDir.getFileHandle(file.name, { create: true });
      const w = await fh.createWritable();
      await w.write(file);
      await w.close();
      added++;
      log(`jogo adicionado: game/${targetSys}/${file.name}`, 'ok');
    } catch (e) {
      skipped++;
      log(`falha ao adicionar ${file.name}: ${e.message || e}`, 'err');
    }
  }
  toast(`${added} jogo(s) adicionado(s)${skipped ? `, ${skipped} falha(s)` : ''}.`, skipped ? 'warn' : 'ok');
  await scanCard();
  // refresh gamelist if exists
  if (await fileExists(state.root, ['config', 'game-list.json'])) {
    try { await writeGameList(state.root); log('game-list.json atualizado.', 'ok'); } catch {}
  }
  switchTab('jogos');
}

async function deleteSelectedGame() {
  const g = state.selectedGame;
  if (!g || !state.root) return;
  const ok = await confirmModal('Excluir jogo', `<p>Remover <strong>${esc(g.name)}</strong> do cartão?</p><p class="muted" style="margin-top:8px">${esc(g.path)}</p><p style="margin-top:10px;color:#ffb0b0;font-size:12px">Isso apaga o arquivo do cartão.</p>`, 'Excluir', true);
  if (!ok) return;
  try {
    await g.parentHandle.removeEntry(g.name);
    log(`jogo removido: ${g.path}`, 'warn');
    toast('Jogo removido.');
    state.selectedGame = null;
    await scanCard();
    // update gamelist
    if (await fileExists(state.root, ['config', 'game-list.json'])) {
      try { await writeGameList(state.root); } catch {}
    }
    renderGameDetail();
  } catch (e) {
    log(`erro ao remover ${g.name}: ${e.message || e}`, 'err');
    toast('Falha ao remover o jogo.', 'err');
  }
}
// ---------- Modal ----------
function showModal(title, bodyHtml, actions) {
  $('modalTitle').textContent = title;
  $('modalBody').innerHTML = bodyHtml;
  const box = $('modalActions');
  box.innerHTML = '';
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'btn ' + (a.primary ? 'btn-primary' : a.danger ? 'btn-danger' : 'btn-ghost');
    b.textContent = a.label;
    b.addEventListener('click', () => { a.action && a.action(); });
    box.appendChild(b);
  }
  $('modal').classList.remove('hidden');
}
function closeModal() { $('modal').classList.add('hidden'); }
function confirmModal(title, bodyHtml, okLabel='Confirmar', danger=false) {
  return new Promise(resolve => {
    showModal(title, bodyHtml, [
      { label: 'Cancelar', action: () => { closeModal(); resolve(false); } },
      { label: okLabel, primary: !danger, danger: danger, action: () => { closeModal(); resolve(true); } },
    ]);
  });
}

// ---------- Drag & drop ----------
function setupDrop() {
  const zone = $('dropZone');
  const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };
  ['dragenter','dragover','dragleave','drop'].forEach(ev => zone.addEventListener(ev, prevent));
  zone.addEventListener('dragenter', () => zone.classList.add('dragover'));
  zone.addEventListener('dragover', () => zone.classList.add('dragover'));
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', async (e) => {
    zone.classList.remove('dragover');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) await addGamesFlow(files);
  });
  zone.addEventListener('click', () => addGamesFlow(null));
  zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addGamesFlow(null); } });
}

// ---------- Wiring ----------
function bind() {
  $('btnPickCard').addEventListener('click', pickCard);
  $('btnScan').addEventListener('click', scanCard);
  $('btnFix').addEventListener('click', applyFixes);
  $('btnClearLog').addEventListener('click', () => { $('log').textContent = '[limpo]'; });

  $('btnBoot').addEventListener('click', runSimulation);
  $('btnResetSim').addEventListener('click', resetSim);
  $('btnBackMenu').addEventListener('click', showTvMenu);
  $('tvUp').addEventListener('click', () => moveTvSelection(-1));
  $('tvDown').addEventListener('click', () => moveTvSelection(1));
  $('tvOk').addEventListener('click', launchSelectedGame);

  $('btnBuild').addEventListener('click', buildStructure);
  $('btnPickBuildSource').addEventListener('click', importBasePack);
  $('buildName').addEventListener('input', renderBuildTree);
  $('optSampleConfig').addEventListener('change', renderBuildTree);
  $('optReadme').addEventListener('change', renderBuildTree);

  $('btnAddGames').addEventListener('click', () => addGamesFlow(null));
  $('btnRefreshGames').addEventListener('click', async () => { if (!state.root) { toast('Selecione um cartão primeiro.', 'err'); return; } await scanCard(); switchTab('jogos'); });
  $('btnDeleteGame').addEventListener('click', deleteSelectedGame);
  $('gameSearch').addEventListener('input', renderGames);
  $('gameSystemFilter').addEventListener('change', renderGames);
  $('gameSort').addEventListener('change', renderGames);

  qa('.chip[data-filter]').forEach(ch => {
    ch.addEventListener('click', () => { state.filter = ch.dataset.filter; renderIssues(); });
  });

  $('modalBackdrop').addEventListener('click', closeModal);

  // keyboard for TV
  window.addEventListener('keydown', (e) => {
    const simActive = $('tab-simulador').classList.contains('active');
    if (!simActive) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); moveTvSelection(-1); }
    if (e.key === 'ArrowDown') { e.preventDefault(); moveTvSelection(1); }
    if (e.key === 'Enter') {
      const inMenu = !$('tvMenu').classList.contains('hidden');
      if (inMenu) { e.preventDefault(); launchSelectedGame(); }
    }
    if (e.key === 'Escape') {
      const inGame = !$('tvGame').classList.contains('hidden');
      if (inGame) { e.preventDefault(); showTvMenu(); }
    }
  });
}

function init() {
  bind();
  renderSystemPills();
  renderBuildTree();
  setupDrop();
  if (!supportsFS()) {
    $('envNote').textContent = 'Este navegador não suporta acesso a pastas. Use Chrome/Edge no desktop.';
    $('btnPickCard').disabled = false; // still let them click to see message
  } else {
    $('envNote').textContent = 'Funciona melhor no Chrome/Edge. Abra por localhost (npm run dev).';
  }
  log('pronto. selecione a pasta raiz do cartão de memória.', 'dim');
}

init();
