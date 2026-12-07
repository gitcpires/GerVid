import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  analyzeProject,
  createProject,
  expandIdea,
  getProject,
  listProjects,
  markProjectError,
  saveProject,
  suggestIdeas
} from '../director.js';
import { geminiApiConfigured } from '../analyze.js';
import { produceProject } from '../produce.js';
import { approveProjectAvatar, generateProjectAvatars } from '../avatars.js';
import { AVATARS_DIR, PROJECTS_DIR, WORKER_ROOT } from '../config.js';
import { slugify } from '../util.js';
import { searchYoutube, youtubeSearchUrl } from '../search.js';

const PORT = Number(process.env.GERVID_BRIDGE_PORT || 8765);
const jobs = new Map();
const runningActions = new Map(); // projectId -> etapa em andamento
let lastPollAt = 0;
const pollers = new Map(); // chave perfil|versão -> {version, profileId, at}
const profilesRegistry = new Map(); // perfil|sessão -> {profileId, accountPath, account, credits, projectId, modelo, updatedAt}
const removedAccounts = new Set(); // chaves perfil|sessão excluídas manualmente no painel
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Conta preferencial (null = automático) + crédito mínimo do automático (padrão 20).
const ACCOUNTS_PREF_FILE = path.join(WORKER_ROOT, 'accounts.json');
let preferredAccount = null;
let minCredits = 20;
try {
  const raw = JSON.parse(fs.readFileSync(ACCOUNTS_PREF_FILE, 'utf8'));
  if (raw && ('preferredAccount' in raw || 'minCredits' in raw || 'profiles' in raw)) {
    preferredAccount = raw.preferredAccount || null;
    const mc = Number(raw.minCredits);
    if (Number.isFinite(mc) && mc >= 0) minCredits = Math.floor(mc);
  } else {
    preferredAccount = raw || null;
  }
  if (Array.isArray(raw?.profiles)) {
    for (const reg of raw.profiles) {
      if (!reg?.profileId) continue;
      profilesRegistry.set(`${reg.profileId}|${reg.accountPath || ''}`, {
        profileId: reg.profileId,
        accountPath: reg.accountPath || '',
        version: reg.version || '',
        account: reg.account || '',
        credits: reg.credits ?? null,
        projectId: reg.projectId || '',
        modelo: reg.modelo || '',
        updatedAt: reg.updatedAt || 0
      });
    }
  }
} catch {
  preferredAccount = null;
  minCredits = 20;
}
function saveAccountsState() {
  try {
    fs.writeFileSync(
      ACCOUNTS_PREF_FILE,
      JSON.stringify({ preferredAccount, minCredits, profiles: [...profilesRegistry.values()] }, null, 2),
      'utf8'
    );
  } catch {}
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

// ---- Biblioteca de avatares (imagens salvas para reutilizar em outros vídeos) ----
function ensureAvatarsDir() {
  fs.mkdirSync(AVATARS_DIR, { recursive: true });
}

function avatarRecord(file) {
  const label = file.replace(/^\d+-/, '').replace(/\.[^.]+$/, '').replace(/-/g, ' ');
  let createdAt = '';
  try {
    createdAt = fs.statSync(path.join(AVATARS_DIR, file)).mtime.toISOString();
  } catch {}
  return { file, label: label || 'Avatar', createdAt };
}

function listAvatars() {
  ensureAvatarsDir();
  return fs
    .readdirSync(AVATARS_DIR)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort()
    .reverse()
    .map(avatarRecord);
}

function serveImageFile(res, absPath) {
  const ext = path.extname(absPath).slice(1).toLowerCase();
  const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
  return fs.createReadStream(absPath).pipe(res);
}

// Compara versões de extensão; 'antiga' conta como a mais baixa.
function versionScore(v) {
  if (!v || v === 'antiga') return [0];
  return String(v)
    .split('.')
    .map((n) => Number(n) || 0);
}

function isNewer(a, b) {
  const va = versionScore(a);
  const vb = versionScore(b);
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const x = va[i] || 0;
    const y = vb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

// Só a versão mais nova ativa pode pegar trabalhos (evita a extensão antiga roubar o job).
function newestActiveVersion() {
  let best = null;
  for (const p of pollers.values()) {
    if (Date.now() - p.at > 6000) continue;
    if (!best || isNewer(p.version, best)) best = p.version;
  }
  return best;
}

function listProfiles() {
  const pollerByProfile = new Map();
  for (const p of pollers.values()) {
    if (Date.now() - p.at > 15000) continue;
    const prev = pollerByProfile.get(p.profileId);
    if (!prev || p.at > prev.at) pollerByProfile.set(p.profileId, p);
  }

  const rows = new Map();
  for (const reg of profilesRegistry.values()) {
    const poller = pollerByProfile.get(reg.profileId);
    const key = `${reg.profileId}|${reg.accountPath || ''}`;
    rows.set(key, {
      profileId: reg.profileId,
      accountPath: reg.accountPath || '',
      version: reg.version || poller?.version || '',
      account: reg.account || '',
      credits: reg.credits ?? null,
      projectId: reg.projectId || '',
      modelo: reg.modelo || '',
      updatedAt: reg.updatedAt || 0,
      lastSeenAt: poller?.at || reg.updatedAt || 0
    });
  }
  for (const p of pollerByProfile.values()) {
    const hasRow = [...rows.values()].some((r) => r.profileId === p.profileId);
    if (!hasRow) {
      rows.set(`${p.profileId}|`, {
        profileId: p.profileId,
        accountPath: '',
        version: p.version,
        account: '',
        credits: null,
        projectId: '',
        modelo: '',
        updatedAt: 0,
        lastSeenAt: p.at
      });
    }
  }
  const all = [...rows.values()];
  const hasUuidProfile = all.some((r) => UUID_RE.test(r.profileId));
  return all
    .filter((r) => {
      const key = `${r.profileId}|${r.accountPath || ''}`;
      if (removedAccounts.has(key)) return false;
      // Perfil fantasma: extensão antiga sem profileId (profileId == versão).
      if (hasUuidProfile && r.profileId === r.version && !UUID_RE.test(r.profileId)) return false;
      return true;
    })
    .sort((a, b) => ((b.credits ?? -1) - (a.credits ?? -1)) || ((b.lastSeenAt || 0) - (a.lastSeenAt || 0)));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    // Painel web servido pela própria ponte: http://127.0.0.1:8765/
    if ((url.pathname === '/' || url.pathname === '/index.html') && req.method === 'GET') {
      const file = fileURLToPath(new URL('../../../index.html', import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(file).pipe(res);
    }

    if (url.pathname === '/health') {
      const pending = [...jobs.values()].filter((j) => j.status === 'pending').length;
      const running = [...jobs.values()].filter((j) => j.status === 'running').length;
      const extensionConnected = Date.now() - lastPollAt < 6000;
      const activeVersions = [...new Set(
        [...pollers.values()]
          .filter((p) => Date.now() - p.at < 6000)
          .map((p) => p.version)
      )];
      return json(res, 200, {
        ok: true,
        pending,
        running,
        extensionConnected,
        activeVersions,
        profiles: listProfiles(),
        preferredAccount,
        minCredits,
        lastPollAt,
        geminiApiConfigured: geminiApiConfigured(),
        textProvider: geminiApiConfigured() ? 'api-local' : 'extensao'
      });
    }

    // Busca de referências no YouTube (vídeos e Shorts) por palavra-chave.
    if (url.pathname === '/api/search/youtube' && req.method === 'GET') {
      const query = (url.searchParams.get('q') || '').trim().slice(0, 120);
      const rawKind = url.searchParams.get('kind') || 'all';
      const kind = ['videos', 'shorts', 'all'].includes(rawKind) ? rawKind : 'all';
      if (!query) return json(res, 400, { error: 'q (palavra-chave) obrigatorio' });
      // Filtros opcionais (caixinha marcada no painel): minLikes, minComments,
      // minViews, maxAgeValue+maxAgeUnit. Sem marcar, o painel nem manda.
      const numParam = (name) => {
        const raw = url.searchParams.get(name);
        if (raw == null || String(raw).trim() === '') return null;
        const n = Number(raw);
        return Number.isFinite(n) && n >= 0 ? n : null;
      };
      const AGE_UNITS = { days: 1, weeks: 7, months: 365 / 12, years: 365 };
      const ageValue = numParam('maxAgeValue');
      const ageUnit = AGE_UNITS[url.searchParams.get('maxAgeUnit')] ? url.searchParams.get('maxAgeUnit') : 'months';
      const filters = {
        minLikes: numParam('minLikes'),
        minComments: numParam('minComments'),
        minViews: numParam('minViews'),
        maxAgeDays: ageValue != null ? ageValue * AGE_UNITS[ageUnit] : null
      };
      const rawSort = url.searchParams.get('sort') || 'relevant';
      const sort = ['relevant', 'likes', 'comments', 'views', 'recent'].includes(rawSort) ? rawSort : 'relevant';

      let results = [];
      try {
        results = await searchYoutube(query, kind, { filters, sort });
      } catch {}
      const cleanFilters = Object.fromEntries(Object.entries(filters).filter(([, v]) => v != null));
      return json(res, 200, {
        query,
        kind,
        results,
        filters: cleanFilters,
        sort,
        youtubeUrl: youtubeSearchUrl(query, kind)
      });
    }

    if (url.pathname === '/enqueue' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.type) return json(res, 400, { error: 'type obrigatorio' });
      const id = randomUUID();
      jobs.set(id, {
        id,
        type: body.type,
        payload: body.payload || {},
        targetProfile: body.payload?.profileId || null,
        status: 'pending',
        createdAt: Date.now()
      });
      return json(res, 200, { id });
    }

    if (url.pathname === '/next' && req.method === 'GET') {
      lastPollAt = Date.now();
      const caps = (url.searchParams.get('caps') || '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const version = url.searchParams.get('v') || 'antiga';
      const profileId = url.searchParams.get('profile') || version;
      pollers.set(`${profileId}|${version}`, { version, profileId, at: Date.now() });

      // a versão antiga não pode reivindicar jobs enquanto a nova estiver ativa
      const newest = newestActiveVersion();
      if (newest && newest !== version) {
        res.writeHead(204, { 'X-Bridge-Version': version });
        return res.end();
      }

      const job = [...jobs.values()].find(
        (j) =>
          j.status === 'pending' &&
          caps.length > 0 &&
          caps.includes(j.type) &&
          (!j.targetProfile || j.targetProfile === profileId)
      );
      if (!job) {
        res.writeHead(204, { 'X-Bridge-Version': version });
        return res.end();
      }
      job.status = 'running';
      job.startedAt = Date.now();
      job.claimedBy = profileId || version || 'unknown';
      job.claimedVersion = version;
      return json(res, 200, { id: job.id, type: job.type, payload: job.payload });
    }

    if (url.pathname === '/result' && req.method === 'POST') {
      const body = await readBody(req);
      const job = jobs.get(body.id);
      if (!job) return json(res, 404, { error: 'job desconhecido' });
      job.status = body.ok ? 'done' : 'error';
      job.result = body.data ?? null;
      job.error = body.error || null;
      job.finishedAt = Date.now();

      // Aprende conta/créditos do perfil que respondeu ao flow_info (pool de contas).
      if (job.type === 'flow_info' && body.ok && body.data && job.claimedBy) {
        const accountPath = body.data.conta || '';
        removedAccounts.delete(`${job.claimedBy}|${accountPath}`);
        profilesRegistry.set(`${job.claimedBy}|${accountPath}`, {
          profileId: job.claimedBy,
          accountPath,
          version: job.claimedVersion || '',
          account: body.data.email || body.data.conta || '',
          credits: body.data.creditos ?? null,
          projectId: body.data.projeto || '',
          modelo: body.data.modelo?.key || '',
          updatedAt: Date.now()
        });
        saveAccountsState();
      }
      return json(res, 200, { ok: true });
    }

    if (url.pathname.startsWith('/result/') && req.method === 'GET') {
      const id = url.pathname.split('/')[2];
      const job = jobs.get(id);
      if (!job) return json(res, 404, { error: 'job desconhecido' });
      // watchdog: se a extensão morreu no meio, libera o cliente em vez de travar.
      // Gerações do Flow podem levar bem mais que os jobs comuns do Gemini.
      const watchdogMs = job.type.startsWith('flow_') ? 20 * 60 * 1000 : 8 * 60 * 1000;
      if (job.status === 'running' && job.startedAt && Date.now() - job.startedAt > watchdogMs) {
        job.status = 'error';
        job.error = 'A extensão não respondeu a tempo (job travado)';
        job.finishedAt = Date.now();
      }
      return json(res, 200, job);
    }

    if (url.pathname === '/register' && req.method === 'POST') {
      const body = await readBody(req);
      const pid = body.profileId || body.version || 'unknown';
      const accountPath = body.accountPath || '';
      const existing = profilesRegistry.get(`${pid}|${accountPath}`);
      profilesRegistry.set(`${pid}|${accountPath}`, {
        profileId: pid,
        accountPath,
        version: body.version || existing?.version || '',
        account: body.account || existing?.account || '',
        credits: body.credits ?? existing?.credits ?? null,
        projectId: body.projectId || existing?.projectId || '',
        modelo: body.modelo || existing?.modelo || '',
        updatedAt: Date.now()
      });
      saveAccountsState();
      return json(res, 200, { ok: true });
    }

    // Lista de contas da pool + preferencial + crédito mínimo do automático.
    if (url.pathname === '/api/accounts' && req.method === 'GET') {
      return json(res, 200, { profiles: listProfiles(), preferredAccount, minCredits });
    }

    if (url.pathname === '/api/accounts/prefer' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      preferredAccount = body.profileId
        ? { profileId: body.profileId, accountPath: body.accountPath || '' }
        : null;
      saveAccountsState();
      return json(res, 200, { preferredAccount, minCredits, profiles: listProfiles() });
    }

    // Remove uma conta/perfil da pool (não faz logout do Google; só limpa a lista).
    if (url.pathname === '/api/accounts/remove' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const pid = String(body.profileId || '');
      const ap = String(body.accountPath || '');
      if (!pid) return json(res, 400, { error: 'profileId obrigatório' });
      if (ap) {
        removedAccounts.add(`${pid}|${ap}`);
        profilesRegistry.delete(`${pid}|${ap}`);
      } else {
        removedAccounts.add(`${pid}|`);
        for (const key of [...profilesRegistry.keys()]) {
          if (key.startsWith(`${pid}|`)) profilesRegistry.delete(key);
        }
      }
      if (preferredAccount && preferredAccount.profileId === pid && (!ap || (preferredAccount.accountPath || '') === ap)) {
        preferredAccount = null;
      }
      saveAccountsState();
      return json(res, 200, { ok: true, profiles: listProfiles(), preferredAccount, minCredits });
    }

    if (url.pathname === '/api/accounts/min-credits' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const value = Math.floor(Number(body.minCredits));
      minCredits = Number.isFinite(value) && value >= 0 ? Math.min(value, 100000) : 20;
      saveAccountsState();
      return json(res, 200, { preferredAccount, minCredits, profiles: listProfiles() });
    }

    // Consulta saldos de um perfil (job flow_info direcionado; o resultado
    // atualiza a pool via /result). Usado pelo botão Atualizar do painel.
    if (url.pathname === '/api/accounts/refresh' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const id = randomUUID();
      jobs.set(id, {
        id,
        type: 'flow_info',
        payload: {
          projectUrl: '',
          aspectRatio: '9:16',
          maxCreditsPerClip: 10,
          ...(body.profileId ? { profileId: body.profileId } : {}),
          ...(body.accountPath ? { accountPath: body.accountPath } : {})
        },
        targetProfile: body.profileId || null,
        status: 'pending',
        createdAt: Date.now()
      });
      return json(res, 200, { id });
    }

    // Abre a tela de login do Google (Adicionar conta) num perfil da extensão.
    // O usuário faz login ali; a nova sessão do Flow (/u/N ou outro perfil)
    // passa a aparecer na pool de contas automaticamente.
    if (url.pathname === '/api/accounts/add' && req.method === 'POST') {
      const body = await readBody(req).catch(() => ({}));
      const id = randomUUID();
      jobs.set(id, {
        id,
        type: 'open_url',
        payload: {
          url: 'https://accounts.google.com/AddSession?continue=https%3A%2F%2Fflow.google.com%2F'
        },
        targetProfile: body.profileId || null,
        status: 'pending',
        createdAt: Date.now()
      });
      return json(res, 200, { id, profileId: body.profileId || null });
    }

    // ---- Biblioteca de avatares ----
    if (url.pathname === '/api/avatars' && req.method === 'GET') {
      return json(res, 200, { avatars: listAvatars() });
    }

    const avatarFileMatch = url.pathname.match(/^\/api\/avatars\/([^/]+)$/);
    if (avatarFileMatch && req.method === 'GET') {
      const file = decodeURIComponent(avatarFileMatch[1]);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file)) return json(res, 400, { error: 'nome de arquivo inválido' });
      const abs = path.join(AVATARS_DIR, file);
      if (!fs.existsSync(abs)) return json(res, 404, { error: 'avatar não encontrado' });
      return serveImageFile(res, abs);
    }

    // Imagem de estilo enviada no projeto (para restaurar os slots após F5)
    const styleMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/style\/(\d+)$/);
    if (styleMatch && req.method === 'GET') {
      try {
        const id = decodeURIComponent(styleMatch[1]);
        const n = Number(styleMatch[2]);
        const project = getProject(id);
        const rel = project.styleImages?.[n - 1];
        if (!rel) return json(res, 404, { error: 'imagem de estilo não encontrada' });
        const file = path.join(PROJECTS_DIR, id, rel);
        if (!fs.existsSync(file)) return json(res, 404, { error: 'imagem de estilo não encontrada' });
        return serveImageFile(res, file);
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Quadro de uma cena (para miniaturas e para salvar como avatar)
    const sceneMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/scene\/(\d+)$/);
    if (sceneMatch && req.method === 'GET') {
      try {
        const id = decodeURIComponent(sceneMatch[1]);
        const n = Number(sceneMatch[2]);
        if (!Number.isInteger(n) || n < 1 || n > 200) return json(res, 400, { error: 'cena inválida' });
        const project = getProject(id);
        const dir = project.output?.dir;
        if (!dir) return json(res, 404, { error: 'projeto ainda sem imagens' });
        const file = path.join(dir, `scene${String(n).padStart(2, '0')}.png`);
        if (!fs.existsSync(file)) return json(res, 404, { error: 'imagem da cena não encontrada' });
        return serveImageFile(res, file);
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Finaliza um projeto: sai das abas abertas no painel (o arquivo continua salvo).
    const finishMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/finish$/);
    if (finishMatch && req.method === 'POST') {
      try {
        const id = decodeURIComponent(finishMatch[1]);
        const project = getProject(id);
        project.status = 'finalizado';
        project.error = null;
        saveProject(project);
        return json(res, 200, { project: getProject(id) });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Fecha/abre a aba do projeto no painel. Fica salvo no servidor (não só no
    // navegador), então a aba não volta ao trocar 127.0.0.1 por localhost.
    const tabMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/tab$/);
    if (tabMatch && req.method === 'POST') {
      try {
        const id = decodeURIComponent(tabMatch[1]);
        const body = await readBody(req);
        const project = getProject(id);
        project.tabClosed = body.closed === true;
        saveProject(project);
        return json(res, 200, { project: getProject(id) });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Retrato de avatar de um personagem do projeto (preview no painel)
    const avatarPreviewMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/avatar\/(\d+)$/);
    if (avatarPreviewMatch && req.method === 'GET') {
      try {
        const id = decodeURIComponent(avatarPreviewMatch[1]);
        const n = Number(avatarPreviewMatch[2]);
        if (!Number.isInteger(n) || n < 1 || n > 50) return json(res, 400, { error: 'avatar inválido' });
        const file = path.join(PROJECTS_DIR, id, 'avatars', `personagem-${String(n).padStart(2, '0')}.png`);
        if (!fs.existsSync(file)) return json(res, 404, { error: 'avatar não encontrado' });
        return serveImageFile(res, file);
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Aprova/reprova um avatar criado para o projeto
    const approveAvatarMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/avatars\/approve$/);
    if (approveAvatarMatch && req.method === 'POST') {
      try {
        const id = decodeURIComponent(approveAvatarMatch[1]);
        const body = await readBody(req);
        const project = approveProjectAvatar(id, body.index, body.approved !== false);
        return json(res, 200, { project });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // Salva um quadro (ou imagem de estilo) do projeto na biblioteca de avatares
    const saveAvatarMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/save-avatar$/);
    if (saveAvatarMatch && req.method === 'POST') {
      try {
        const id = decodeURIComponent(saveAvatarMatch[1]);
        const body = await readBody(req);
        const project = getProject(id);
        const candidates = [];

        const avatarIndex = Number(body.avatarIndex);
        if (Number.isInteger(avatarIndex) && avatarIndex > 0) {
          candidates.push(path.join(PROJECTS_DIR, id, 'avatars', `personagem-${String(avatarIndex).padStart(2, '0')}.png`));
        }

        const sceneIndex = Number(body.sceneIndex);
        if (Number.isInteger(sceneIndex) && sceneIndex > 0 && project.output?.dir) {
          candidates.push(path.join(project.output.dir, `scene${String(sceneIndex).padStart(2, '0')}.png`));
        }
        const styleIndex = Number(body.styleIndex);
        if (Number.isInteger(styleIndex) && styleIndex > 0 && project.styleImages?.[styleIndex - 1]) {
          candidates.push(path.join(PROJECTS_DIR, id, project.styleImages[styleIndex - 1]));
        }

        const source = candidates.find((f) => fs.existsSync(f));
        if (!source) return json(res, 404, { error: 'imagem não encontrada para salvar como avatar' });

        ensureAvatarsDir();
        const label = String(body.label || '').trim() || 'avatar';
        const ext = (path.extname(source).slice(1).toLowerCase() || 'png').replace(/[^a-z0-9]/g, '') || 'png';
        const file = `${Date.now()}-${slugify(label)}.${ext}`;
        fs.copyFileSync(source, path.join(AVATARS_DIR, file));
        return json(res, 200, { avatar: { ...avatarRecord(file), label } });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    // ---- API do Diretor (usada pelo index.html) ----

    // Vídeo final do projeto (streaming com Range, para o player do navegador)
    const videoMatch = url.pathname.match(/^\/api\/projects\/([^/]+)\/video$/);
    if (videoMatch && req.method === 'GET') {
      const id = decodeURIComponent(videoMatch[1]);
      try {
        const project = getProject(id);
        const file = project?.output?.finalPath;
        if (!file || !fs.existsSync(file)) return json(res, 404, { error: 'vídeo ainda não gerado' });
        const stat = fs.statSync(file);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Accept-Ranges', 'bytes');
        const range = req.headers.range;
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          const start = Number(m[1]);
          const end = m[2] ? Number(m[2]) : stat.size - 1;
          res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': end - start + 1
          });
          return fs.createReadStream(file, { start, end }).pipe(res);
        }
        res.writeHead(200, { 'Content-Length': stat.size });
        return fs.createReadStream(file).pipe(res);
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (url.pathname === '/api/projects' && req.method === 'GET') {
      return json(res, 200, { projects: listProjects() });
    }

    if (url.pathname === '/api/projects' && req.method === 'POST') {
      const body = await readBody(req);
      const project = createProject(body);
      return json(res, 200, { project });
    }

    const apiMatch = url.pathname.match(/^\/api\/projects\/([^/]+)(?:\/(analyze|ideas|expand|produce|avatars))?$/);
    if (apiMatch) {
      const id = decodeURIComponent(apiMatch[1]);
      const action = apiMatch[2];
      try {
        if (!action && req.method === 'GET') {
          const project = getProject(id);
          return json(res, 200, { project, running: runningActions.get(id) || null });
        }
        if (action && req.method === 'POST') {
          if (runningActions.has(id)) {
            return json(res, 409, { error: `Já existe uma etapa em andamento: ${runningActions.get(id)}` });
          }
          // O Gemini usa uma única aba: não misture etapas de projetos diferentes.
          const other = [...runningActions.entries()].find(([projectId]) => projectId !== id);
          if (other) {
            return json(res, 409, {
              error: `Outro projeto está executando "${other[1]}". Aguarde terminar antes de iniciar esta etapa.`
            });
          }
          let body = {};
          if (action === 'ideas' || action === 'expand' || action === 'produce' || action === 'avatars') body = await readBody(req);
          const job =
            action === 'analyze'
              ? () => analyzeProject(id)
              : action === 'ideas'
                ? () => suggestIdeas(id, { recreate: body.recreate === true })
                : action === 'expand'
                  ? () => expandIdea(id, body.index ?? 0)
                  : action === 'avatars'
                    ? () => generateProjectAvatars(id, { force: body.force === true })
                    : () =>
                      produceProject(id, {
                        animation: body.animation,
                        flowAudio: body.flowAudio,
                        voiceMode: body.voiceMode,
                        flowProjectUrl: body.flowProjectUrl || '',
                        flowMaxCreditsPerClip: body.flowMaxCreditsPerClip,
                        music: body.music !== false,
                        musicVolume: typeof body.musicVolume === 'number' ? body.musicVolume : undefined
                      });

          runningActions.set(id, action);
          // roda em segundo plano: o site consulta o projeto até a etapa terminar
          job()
            .catch((e) => markProjectError(id, e.message))
            .finally(() => runningActions.delete(id));

          return json(res, 202, { started: action, project: getProject(id) });
        }
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }

    return json(res, 404, { error: 'rota desconhecida' });
  } catch (e) {
    return json(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[bridge] ouvindo em http://127.0.0.1:${PORT}`);
  console.log('[bridge] deixe este processo rodando enquanto a extensão estiver ativa.');
});
