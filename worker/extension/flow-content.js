// GerVid - content script isolado da aba do Flow.
// Repassa o job para o executor MAIN (que fala o protocolo do Flow) e devolve
// o resultado diretamente para a ponte local. Assim o service worker não
// precisa continuar vivo durante uma geração longa.
const BRIDGE = 'http://127.0.0.1:8765';
const FLOW_BRIDGE_PROTOCOL = 'gervid-flow-bridge-v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!globalThis.__gvFlowContentLoaded) {
  globalThis.__gvFlowContentLoaded = true;
  globalThis.__gvFlowChain = Promise.resolve();

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'gv_job' || !msg.job) return;
    reply({ accepted: true });
    globalThis.__gvFlowChain = globalThis.__gvFlowChain
      .then(() => run(msg.job))
      .catch(() => {});
    return true;
  });
}

async function run(job) {
  let out;
  try {
    out = await execute(job);
  } catch (e) {
    out = { ok: false, error: String((e && e.message) || e) };
  }
  await postResult(job.id, out);
}

async function postResult(id, out) {
  const body = JSON.stringify({ id, ok: out.ok, data: out.data, error: out.error });
  for (let i = 0; i < 15; i++) {
    try {
      const r = await fetch(BRIDGE + '/result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body
      });
      if (r.ok) return;
    } catch {}
    await sleep(2000);
  }
}

async function execute(job) {
  if (job.type !== 'flow_animate' && job.type !== 'flow_info') {
    return { ok: false, error: `comando do Flow desconhecido: ${job.type}` };
  }

  const ping = await callMain('ping', {}, 5000);
  if (!ping.ok) {
    return {
      ok: false,
      error: 'O executor do Flow não respondeu nesta aba. Recarregue a aba do projeto do Flow (o trap precisa nascer no carregamento) e tente de novo.'
    };
  }

  return callMain(job.type, job.payload || {}, job.type === 'flow_info' ? 90 * 1000 : 15 * 60 * 1000);
}

function callMain(action, payload, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timeout = setTimeout(() => {
      cleanup();
      resolve({ ok: false, error: `Tempo esgotado esperando o executor do Flow (${action}).` });
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
    }

    function onMessage(e) {
      if (e.source !== window || e.origin !== location.origin) return;
      const data = e.data || {};
      if (data.gervidFlowBridge !== FLOW_BRIDGE_PROTOCOL || data.id !== id) return;
      cleanup();
      if (data.kind === 'result') resolve({ ok: true, data: data.result });
      else resolve({ ok: false, error: data.error || 'Erro no executor do Flow.' });
    }

    window.addEventListener('message', onMessage);
    window.postMessage({ gervidFlowBridge: FLOW_BRIDGE_PROTOCOL, kind: 'request', id, action, payload }, location.origin);
  });
}
