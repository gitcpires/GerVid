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
  if (job.type === 'flow_open_project') return openFlowProject(job.payload || {});

  if (job.type !== 'flow_animate' && job.type !== 'flow_info' && job.type !== 'flow_image') {
    return { ok: false, error: `comando do Flow desconhecido: ${job.type}` };
  }

  // Descobre em qual transporte o executor MAIN desta aba responde
  // (CustomEvent no DOM ou window.postMessage) antes de enviar o trabalho.
  let transport = null;
  if ((await callMain('ping', {}, 3000, 'event')).ok) transport = 'event';
  else if ((await callMain('ping', {}, 3000, 'post')).ok) transport = 'post';

  if (!transport) {
    return {
      ok: false,
      error: 'O executor do Flow não respondeu nesta aba. Recarregue a aba do projeto do Flow (o trap precisa nascer no carregamento) e tente de novo.'
    };
  }

  const timeoutMs = job.type === 'flow_info' ? 90 * 1000 : job.type === 'flow_image' ? 6 * 60 * 1000 : 15 * 60 * 1000;
  return callMain(job.type, job.payload || {}, timeoutMs, transport);
}

// Garante um projeto do Flow aberto nesta aba: se já houver, devolve a URL;
// se não, clica em "New project" (e confirma um eventual diálogo) até a URL
// ganhar /project/<id>. O Flow é SPA: criar projeto não recarrega o documento.
async function openFlowProject(payload = {}) {
  const wanted = String(payload.projectUrl || '').match(/project\/([0-9a-f-]{36})/i)?.[1] || '';
  const currentId = () => (location.href.match(/project\/([0-9a-f-]{36})/i) || [])[1] || '';

  if (currentId() && (!wanted || currentId() === wanted)) {
    return { ok: true, data: { projectUrl: location.href, projectId: currentId(), alreadyOpen: true } };
  }
  if (wanted && currentId() && currentId() !== wanted) {
    return { ok: false, error: 'A aba do Flow está aberta em outro projeto. Abra o projeto desejado e tente de novo.' };
  }

  const textOf = (el) => (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim().toLowerCase();
  const clickable = () => [...document.querySelectorAll('button, a, [role="button"]')];

  const deadline = Date.now() + 90000;
  let clickedNew = false;
  while (Date.now() < deadline) {
    if (currentId() && (!wanted || currentId() === wanted)) {
      return { ok: true, data: { projectUrl: location.href, projectId: currentId(), created: clickedNew } };
    }

    if (!clickedNew) {
      const btn = clickable().find((el) => /new project|create project|novo projeto|criar projeto/.test(textOf(el)));
      if (btn) {
        clickedNew = true;
        btn.click();
      }
    } else {
      // Diálogo opcional de criação (nome + criar/concluir).
      const confirm = clickable().find((el) => /^(create|criar|done|concluído|concluido|ok)$/.test(textOf(el)));
      if (confirm) confirm.click();
    }
    await sleep(1000);
  }

  if (currentId()) {
    return { ok: true, data: { projectUrl: location.href, projectId: currentId(), created: clickedNew } };
  }
  return {
    ok: false,
    error: 'Não encontrei o botão de criar projeto no Flow nesta aba. Abra manualmente um projeto uma vez e tente de novo.'
  };
}

function callMain(action, payload, timeoutMs = 15 * 60 * 1000, transport = 'event') {
  return new Promise((resolve) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timeout = setTimeout(() => {
      cleanup();
      resolve({ ok: false, error: `Tempo esgotado esperando o executor do Flow (${action}).` });
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timeout);
      window.removeEventListener('message', onWindowMessage);
      document.removeEventListener('gervid-flow-response', onDocumentMessage);
    }

    function finish(data) {
      cleanup();
      if (data.kind === 'result') resolve({ ok: true, data: data.result });
      else resolve({ ok: false, error: data.error || 'Erro no executor do Flow.' });
    }

    function onWindowMessage(e) {
      if (e.source !== window || e.origin !== location.origin) return;
      const data = e.data || {};
      if (data.gervidFlowBridge !== FLOW_BRIDGE_PROTOCOL || data.id !== id) return;
      finish(data);
    }

    function onDocumentMessage(e) {
      const data = e.detail || {};
      if (data.gervidFlowBridge !== FLOW_BRIDGE_PROTOCOL || data.id !== id) return;
      finish(data);
    }

    if (transport === 'event') {
      document.addEventListener('gervid-flow-response', onDocumentMessage);
      document.dispatchEvent(new CustomEvent('gervid-flow-request', {
        detail: { gervidFlowBridge: FLOW_BRIDGE_PROTOCOL, id, action, payload }
      }));
    } else {
      window.addEventListener('message', onWindowMessage);
      window.postMessage({ gervidFlowBridge: FLOW_BRIDGE_PROTOCOL, kind: 'request', id, action, payload }, location.origin);
    }
  });
}
