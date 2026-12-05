import http from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.GERVID_BRIDGE_PORT || 8765);
const jobs = new Map();
let lastPollAt = 0;
const pollers = new Map(); // versão -> timestamp da última consulta

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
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
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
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
        lastPollAt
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
      return json(res, 200, job);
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
