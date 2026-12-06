import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  analyzeProject,
  createProject,
  expandIdea,
  getProject,
  listProjects,
  markProjectError,
  suggestIdeas
} from '../director.js';
import { geminiApiConfigured } from '../analyze.js';
import { produceProject } from '../produce.js';

const PORT = Number(process.env.GERVID_BRIDGE_PORT || 8765);
const jobs = new Map();
const runningActions = new Map(); // projectId -> etapa em andamento
let lastPollAt = 0;
const pollers = new Map(); // versão -> timestamp da última consulta

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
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
  for (const [v, at] of pollers.entries()) {
    if (Date.now() - at > 6000) continue;
    if (!best || isNewer(v, best)) best = v;
  }
  return best;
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
      const activeVersions = [...pollers.entries()]
        .filter(([, at]) => Date.now() - at < 6000)
        .map(([v]) => v);
      return json(res, 200, {
        ok: true,
        pending,
        running,
        extensionConnected,
        activeVersions,
        lastPollAt,
        geminiApiConfigured: geminiApiConfigured(),
        textProvider: geminiApiConfigured() ? 'api-local' : 'extensao'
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
      pollers.set(version, Date.now());

      // a versão antiga não pode reivindicar jobs enquanto a nova estiver ativa
      const newest = newestActiveVersion();
      if (newest && newest !== version) {
        res.writeHead(204, { 'X-Bridge-Version': version });
        return res.end();
      }

      const job = [...jobs.values()].find(
        (j) => j.status === 'pending' && caps.length > 0 && caps.includes(j.type)
      );
      if (!job) {
        res.writeHead(204, { 'X-Bridge-Version': version });
        return res.end();
      }
      job.status = 'running';
      job.startedAt = Date.now();
      job.claimedBy = version || 'unknown';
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

    const apiMatch = url.pathname.match(/^\/api\/projects\/([^/]+)(?:\/(analyze|ideas|expand|produce))?$/);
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
          if (action === 'expand' || action === 'produce') body = await readBody(req);
          const job =
            action === 'analyze'
              ? () => analyzeProject(id)
              : action === 'ideas'
                ? () => suggestIdeas(id)
                : action === 'expand'
                  ? () => expandIdea(id, body.index ?? 0)
                  : () =>
                      produceProject(id, {
                        animation: body.animation,
                        flowAudio: body.flowAudio,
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
