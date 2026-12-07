// GerVid Bridge - service worker
// Consulta a ponte local, executa comandos no Chrome (conta já logada) e devolve o resultado.

const BRIDGE = 'http://127.0.0.1:8765';
const VERSION = '0.9.1';
const CAPS = ['gemini_ask', 'gemini_ask_images', 'gemini_read', 'gemini_image', 'gemini_image_ref', 'flow_animate', 'flow_image', 'flow_info', 'flow_open_project', 'flow_diag', 'open_url'].join(',');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let busy = false;
let PROFILE_ID = '';

// Cada perfil do Chrome é uma conta da pool: este ID persistido identifica
// este perfil para a ponte (rodízio de contas por créditos).
async function ensureProfileId() {
  if (PROFILE_ID) return PROFILE_ID;
  try {
    const stored = await chrome.storage.local.get('gvProfileId');
    PROFILE_ID = stored.gvProfileId || '';
    if (!PROFILE_ID) {
      PROFILE_ID = crypto.randomUUID();
      await chrome.storage.local.set({ gvProfileId: PROFILE_ID });
    }
  } catch {
    PROFILE_ID = 'perfil-local';
  }
  return PROFILE_ID;
}

let lastDiscoverAt = 0;

// Descobre as sessões do Flow abertas neste perfil (inclusive contas recém-logadas
// em /u/N) e cadastra cada uma na ponte — assim a conta nova aparece na lista
// do painel mesmo antes da primeira consulta de créditos.
async function discoverFlowSessions(force = false) {
  const now = Date.now();
  if (!force && now - lastDiscoverAt < 15000) return;
  lastDiscoverAt = now;

  let profileId = '';
  try {
    profileId = await ensureProfileId();
  } catch {
    return;
  }

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ['https://flow.google.com/*'] });
  } catch {
    return;
  }

  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        func: () => {
          const el = [...document.querySelectorAll('[aria-label]')]
            .find((x) => /@/.test(x.getAttribute('aria-label') || '') && /Google/.test(x.getAttribute('aria-label') || ''));
          const email = el ? ((el.getAttribute('aria-label').match(/[\w.+-]+@[\w.-]+/) || [])[0] || '') : '';
          return { href: location.href, email };
        }
      });
      const info = res?.result;
      if (!info?.href) continue;
      const u = new URL(info.href);
      const accountPath = (u.pathname.match(/^\/u\/\d+/) || [])[0] || '';
      const projectId = (info.href.match(/project\/([0-9a-f-]{36})/i) || [])[1] || '';
      await fetch(`${BRIDGE}/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, version: VERSION, account: info.email || '', accountPath, projectId })
      }).catch(() => {});
    } catch {}
  }
}

async function poll() {
  if (busy) return;
  busy = true;
  try {
    const profileId = await ensureProfileId();
    await discoverFlowSessions().catch(() => {});
    const res = await fetch(`${BRIDGE}/next?caps=${CAPS}&v=${VERSION}&profile=${encodeURIComponent(profileId)}`);
    if (res.status !== 200) return;
    const job = await res.json();
    let out;
    try {
      out = await runJob(job);
    } catch (e) {
      out = { ok: false, error: String((e && e.message) || e) };
    }
    if (out && out.queued) return; // o content script devolve o resultado direto na ponte
    await fetch(`${BRIDGE}/result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: job.id, ok: out.ok, data: out.data, error: out.error })
    });
  } catch {
    // ponte desligada: tenta de novo no próximo ciclo
  } finally {
    busy = false;
  }
}

function waitTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete' || Date.now() - started > timeoutMs) return resolve();
      } catch {
        return resolve();
      }
      setTimeout(check, 500);
    };
    check();
  });
}

async function getTab(pattern, urlToOpen) {
  // Prefere a aba ativa no momento (a que o usuário está vendo).
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (activeTab && patternMatches(activeTab.url, pattern)) {
    return activeTab.id;
  }
  const tabs = await chrome.tabs.query({ url: pattern });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId != null) {
      await chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => {});
    }
    return tabs[0].id;
  }
  const tab = await chrome.tabs.create({ url: urlToOpen, active: true });
  await waitTabComplete(tab.id);
  return tab.id;
}

function patternMatches(url, pattern) {
  if (!url) return false;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(url);
}

async function getFlowTab(projectUrl = '', accountPath = '', { activate = false } = {}) {
  const wantedId = String(projectUrl || '').match(/project\/([0-9a-f-]{36})/)?.[1] || '';
  const tabs = await chrome.tabs.query({ url: ['https://flow.google.com/*'] });
  const allUsable = tabs.filter((t) => /\/project\/[0-9a-f-]{36}/i.test(t.url || ''));
  // Sessão da conta dentro do perfil (/u/N): prefere a aba dessa conta.
  const byAccount = accountPath
    ? allUsable.filter((t) => {
        try {
          return new URL(t.url).pathname.startsWith(`${accountPath}/`);
        } catch {
          return false;
        }
      })
    : [];
  const usable = byAccount.length ? byAccount : allUsable;
  usable.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

  const choose = usable.find((t) => wantedId && (t.url || '').includes(wantedId))
    || usable.find((t) => activeTab && t.id === activeTab.id)
    || usable[0];

  if (choose) {
    // Só foca a aba do Flow para gerar (animação/imagem). Consultas de
    // saldo/diagnóstico rodam em segundo plano, sem trocar de aba.
    if (activate) {
      await chrome.tabs.update(choose.id, { active: true });
      if (choose.windowId != null) {
        await chrome.windows.update(choose.windowId, { focused: true }).catch(() => {});
      }
    }
    return choose.id;
  }

  if (activeTab && (activeTab.url || '').startsWith('https://flow.google.com/')) {
    return activeTab.id;
  }

  const url = projectUrl && /^https:\/\/flow\.google\.com\//.test(projectUrl)
    ? projectUrl
    : 'https://flow.google.com/';
  const tab = await chrome.tabs.create({ url, active: true });
  await waitTabComplete(tab.id, 60000);
  return tab.id;
}

async function readFlowMainState(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => ({
      href: location.href,
      bridge: !!window.__gervidFlowBridgeV1,
      trap: !!window.__gervidFlowTrapV1,
      trapExec: typeof window.__gervidFlowTrapV1?.exec === 'function',
      trapError: window.__gervidFlowTrapV1?.error || '',
      wiz: !!window.WIZ_global_data?.SNlM0e,
      proj: (location.href.match(/project\/([0-9a-f-]{36})/i) || [])[1] || ''
    })
  });
  return res?.result || null;
}

async function ensureFlowMain(tabId) {
  let before = null;
  let error = '';
  try {
    before = await readFlowMainState(tabId);
  } catch (e) {
    error = String((e && e.message) || e);
  }
  if (before?.bridge) return { before, injected: false, after: before, error };

  let injected = false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['flow-trap.js', 'flow-main.js'],
      world: 'MAIN'
    });
    injected = true;
    await sleep(600);
  } catch (e) {
    error = String((e && e.message) || e);
  }

  let after = before;
  try {
    after = await readFlowMainState(tabId);
  } catch (e) {
    error = String((e && e.message) || e);
  }
  return { before, injected, after, error };
}

async function runJob(job) {
  // Trabalhos do Gemini rodam no content script da aba (não morrem com o service worker).
  const GEMINI_TYPES = ['gemini_ask', 'gemini_ask_images', 'gemini_image', 'gemini_image_ref', 'gemini_read'];
  if (GEMINI_TYPES.includes(job.type)) {
    const tabId = await getTab('https://gemini.google.com/*', 'https://gemini.google.com/app');
    await sleep(600 + Math.random() * 800);
    const msg = { type: 'gv_job', job };
    try {
      await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      await sleep(600);
      await chrome.tabs.sendMessage(tabId, msg);
    }
    return { ok: true, queued: true };
  }

  if (job.type === 'flow_diag') {
    const tabId = await getFlowTab(job.payload?.projectUrl || '', job.payload?.accountPath || '');
    const state = await ensureFlowMain(tabId);
    return { ok: true, data: { tabId, ...state } };
  }

  // Trabalhos do Flow rodam pelo content script da aba do projeto (executor MAIN).
  const FLOW_TYPES = ['flow_animate', 'flow_info', 'flow_image', 'flow_open_project'];
  if (FLOW_TYPES.includes(job.type)) {
    const tabId = await getFlowTab(job.payload?.projectUrl || '', job.payload?.accountPath || '', {
      activate: job.type === 'flow_animate' || job.type === 'flow_image'
    });
    await ensureFlowMain(tabId);
    await sleep(800 + Math.random() * 800);
    const msg = { type: 'gv_job', job };
    try {
      await chrome.tabs.sendMessage(tabId, msg);
    } catch {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['flow-trap.js', 'flow-main.js'],
          world: 'MAIN'
        });
      } catch {}
      await chrome.scripting.executeScript({ target: { tabId }, files: ['flow-content.js'] });
      await sleep(700);
      await chrome.tabs.sendMessage(tabId, msg);
    }
    return { ok: true, queued: true };
  }

  if (job.type === 'gemini_ask') {
    const prompt = String(job.payload.prompt || '');
    if (!prompt) return { ok: false, error: 'prompt vazio' };
    const tabId = await getTab('https://gemini.google.com/*', 'https://gemini.google.com/app');
    await sleep(1500 + Math.random() * 1200);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: geminiAskInPage,
      args: [prompt]
    });
    return res?.result || { ok: false, error: 'sem resultado do script' };
  }
  if (job.type === 'gemini_ask_images') {
    const prompt = String(job.payload.prompt || '');
    const images = Array.isArray(job.payload.images) ? job.payload.images : [];
    if (!prompt) return { ok: false, error: 'prompt vazio' };
    if (!images.length) return { ok: false, error: 'nenhuma imagem recebida' };
    const tabId = await getTab('https://gemini.google.com/*', 'https://gemini.google.com/app');
    await sleep(1500 + Math.random() * 1200);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: geminiAskImagesInPage,
      args: [prompt, images]
    });
    return res?.result || { ok: false, error: 'sem resultado do script' };
  }
  if (job.type === 'gemini_image') {
    const prompt = String(job.payload.prompt || '');
    if (!prompt) return { ok: false, error: 'prompt vazio' };
    const tabId = await getTab('https://gemini.google.com/*', 'https://gemini.google.com/app');
    await sleep(1500 + Math.random() * 1200);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: geminiImageInPage,
      args: [prompt]
    });
    return res?.result || { ok: false, error: 'sem resultado do script' };
  }
  if (job.type === 'gemini_read') {
    const tabId = await getTab('https://gemini.google.com/*', 'https://gemini.google.com/app');
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: geminiReadInPage
    });
    return res?.result || { ok: false, error: 'sem resultado do script' };
  }
  if (job.type === 'eval') {
    const pattern = String(job.payload.urlPattern || '*://*/*');
    const tabId = await getTab(pattern, job.payload.urlToOpen || 'about:blank');
    await sleep(800 + Math.random() * 600);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (code) => {
        try {
          const out = (0, eval)(code);
          return { ok: true, data: typeof out === 'string' ? out : JSON.stringify(out) };
        } catch (e) {
          return { ok: false, error: String((e && e.message) || e) };
        }
      },
      args: [String(job.payload.script || '')]
    });
    return res?.result || { ok: false, error: 'sem resultado do script' };
  }
  if (job.type === 'open_url') {
    const url = String(job.payload.url || '');
    if (!url) return { ok: false, error: 'url vazia' };
    const tab = await chrome.tabs.create({ url, active: true });
    await waitTabComplete(tab.id, 60000);
    return { ok: true, data: { tabId: tab.id, url } };
  }
  return { ok: false, error: `comando desconhecido: ${job.type}` };
}

// Gera uma imagem no Gemini (Nano Banana) e devolve os bytes em base64.
async function geminiImageInPage(promptText) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const waitFor = async (fn, timeout = 60000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = fn();
        if (v) return v;
        await sleep(400);
      }
      return null;
    };

    const input = await waitFor(() =>
      document.querySelector('rich-textarea div[contenteditable="true"], div[contenteditable="true"]')
    );
    if (!input) return { ok: false, error: 'campo de mensagem do Gemini não encontrado' };

    input.focus();
    await sleep(400 + Math.random() * 500);
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(150 + Math.random() * 250);

    for (const ch of promptText) {
      document.execCommand('insertText', false, ch);
      await sleep(15 + Math.random() * 40);
    }
    await sleep(400 + Math.random() * 600);

    const beforeSrcs = new Set(
      [...document.querySelectorAll('img')].map((i) => i.src).filter(Boolean)
    );

    const send = document.querySelector(
      'button[aria-label*="Enviar"], button[aria-label*="Send"], button.send-button'
    );
    if (send) send.click();
    else {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
      );
    }

    // espera uma imagem nova aparecer (geração leva alguns segundos)
    let img = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      await sleep(1500);
      const imgs = [...document.querySelectorAll('img')].filter(
        (i) => i.src && !beforeSrcs.has(i.src) && (i.naturalWidth > 200 || i.src.startsWith('data:'))
      );
      if (imgs.length) {
        img = imgs[imgs.length - 1];
        // espera carregar de verdade
        if (img.complete && img.naturalWidth > 0) break;
      }
    }
    if (!img) return { ok: false, error: 'nenhuma imagem gerada (talvez o Gemini tenha recusado)' };

    const src = img.src;
    // tenta baixar os bytes aqui mesmo na página
    try {
      const r = await fetch(src, { credentials: 'include' });
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 32768) {
          bin += String.fromCharCode(...buf.subarray(i, i + 32768));
        }
        return {
          ok: true,
          data: {
            mime: r.headers.get('content-type') || 'image/png',
            base64: btoa(bin),
            src
          }
        };
      }
    } catch {
      // segue para o canvas
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const dataUrl = canvas.toDataURL('image/png');
      return { ok: true, data: { mime: 'image/png', dataUrl, src } };
    } catch (e) {
      return { ok: false, error: 'não consegui ler a imagem: ' + String(e.message || e), src };
    }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Lê a última resposta já presente na aba do Gemini, sem enviar nada.
function geminiReadInPage() {
  const url = location.href;
  const text = (document.body.innerText || '').trim();
  const containers = document.querySelectorAll(
    'message-content, model-response, .model-response-text, .markdown'
  );
  let answer = '';
  if (containers.length) {
    answer = (containers[containers.length - 1].innerText || '').trim();
  }
  return {
    ok: true,
    data: {
      url,
      title: document.title,
      foundContainers: containers.length,
      answer: answer.slice(0, 8000),
      pagePreview: text.slice(0, 3000)
    }
  };
}

// Executada DENTRO da página do Gemini: anexa até 6 imagens + prompt e espera a resposta.
async function geminiAskImagesInPage(promptText, images) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const waitFor = async (fn, timeout = 60000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = fn();
        if (v) return v;
        await sleep(400);
      }
      return null;
    };

    // começa uma conversa nova para não acumular contexto (respostas mais rápidas)
    const newChat = document.querySelector(
      '[aria-label*="New chat"], [aria-label*="Nova conversa"], [aria-label*="Novo chat"]'
    );
    if (newChat) {
      newChat.click();
      await sleep(1800 + Math.random() * 1200);
    }

    const b64ToFile = (img, i) => {
      const bin = atob(img.b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      return new File([bytes], img.name || `ref${i + 1}.jpg`, { type: img.mime || 'image/jpeg' });
    };

    const files = (images || []).map(b64ToFile);
    if (!files.length) return { ok: false, error: 'nenhuma imagem recebida' };

    const input = await waitFor(() =>
      document.querySelector('rich-textarea div[contenteditable="true"], div[contenteditable="true"]')
    );
    if (!input) return { ok: false, error: 'campo de mensagem do Gemini não encontrado' };

    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);

    const fileInput = document.querySelector('input[type="file"]');
    if (fileInput) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('input', { bubbles: true }));
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      input.focus();
      await sleep(300);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      input.dispatchEvent(ev);
    }

    // espera o Gemini terminar de processar os anexos
    const beforeImgs = document.querySelectorAll('img').length;
    await waitFor(
      () => document.querySelectorAll('img').length > beforeImgs,
      30000
    );
    await sleep(2500 + files.length * 900);

    input.focus();
    await sleep(300 + Math.random() * 400);
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(200 + Math.random() * 300);

    const chunks = String(promptText).match(/[\s\S]{1,24}/g) || [];
    for (const chunk of chunks) {
      document.execCommand('insertText', false, chunk);
      await sleep(18 + Math.random() * 40);
    }
    await sleep(600 + Math.random() * 700);

    const before = document.body.innerText.length;

    const send = document.querySelector(
      'button[aria-label*="Enviar"], button[aria-label*="Send"], button.send-button'
    );
    if (send) send.click();
    else {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
      );
    }

    await sleep(3000);
    let lastLen = -1;
    let stableSince = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 200000) {
      await sleep(2000);
      const len = document.body.innerText.length;
      const busy = document.querySelector('button[aria-label*="Parar"], button[aria-label*="Stop"]');
      if (len !== lastLen) {
        lastLen = len;
        stableSince = Date.now();
      } else if (!busy && len > before && Date.now() - stableSince > 5000) {
        break;
      }
    }

    let answer = '';
    const containers = document.querySelectorAll(
      'message-content, model-response, .model-response-text, .markdown'
    );
    if (containers.length) {
      answer = (containers[containers.length - 1].innerText || '').trim();
    }
    if (!answer) answer = document.body.innerText.slice(before).trim();

    return {
      ok: true,
      data: {
        answer: answer.slice(0, 12000),
        url: location.href,
        pageLength: document.body.innerText.length,
        attachments: files.length
      }
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Executada DENTRO da página do Gemini.
async function geminiAskInPage(promptText) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const waitFor = async (fn, timeout = 60000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const v = fn();
        if (v) return v;
        await sleep(400);
      }
      return null;
    };

    // começa uma conversa nova para não acumular contexto (respostas mais rápidas)
    const newChat = document.querySelector(
      '[aria-label*="New chat"], [aria-label*="Nova conversa"], [aria-label*="Novo chat"]'
    );
    if (newChat) {
      newChat.click();
      await sleep(1800 + Math.random() * 1200);
    }

    const input = await waitFor(() =>
      document.querySelector('rich-textarea div[contenteditable="true"], div[contenteditable="true"]')
    );
    if (!input) return { ok: false, error: 'campo de mensagem do Gemini não encontrado' };

    input.scrollIntoView({ block: 'center' });
    input.focus();
    await sleep(400 + Math.random() * 600);

    // limpa o campo, se tiver texto anterior
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(200 + Math.random() * 300);

    // digitação humanizada em blocos curtos (rápido, mas não instantâneo)
    const chunks = String(promptText).match(/[\s\S]{1,24}/g) || [];
    for (const chunk of chunks) {
      document.execCommand('insertText', false, chunk);
      await sleep(20 + Math.random() * 45);
    }
    await sleep(500 + Math.random() * 700);

    const before = document.body.innerText.length;

    const send = document.querySelector(
      'button[aria-label*="Enviar"], button[aria-label*="Send"], button.send-button'
    );
    if (send) send.click();
    else {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
      );
    }

    await sleep(2500);
    let lastLen = -1;
    let stableSince = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 150000) {
      await sleep(1500);
      const len = document.body.innerText.length;
      const busy = document.querySelector('button[aria-label*="Parar"], button[aria-label*="Stop"]');
      if (len !== lastLen) {
        lastLen = len;
        stableSince = Date.now();
      } else if (!busy && len > before && Date.now() - stableSince > 4000) {
        break;
      }
    }

    // Prefere o container da última resposta; senão usa o texto novo da página.
    let answer = '';
    const containers = document.querySelectorAll(
      'message-content, model-response, .model-response-text, .markdown'
    );
    if (containers.length) {
      answer = (containers[containers.length - 1].innerText || '').trim();
    }
    if (!answer) {
      answer = document.body.innerText.slice(before).trim();
    }
    // remove o eco do próprio prompt, se aparecer no início
    const echo = promptText.trim().slice(0, 40);
    if (echo && answer.startsWith(echo)) answer = answer.slice(echo.length).trim();

    return {
      ok: true,
      data: {
        answer: answer.slice(0, 8000),
        url: location.href,
        pageLength: document.body.innerText.length
      }
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Mantém o worker acordado com alarmes e faz polling enquanto ativo.
chrome.alarms.create('gervid-poll', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'gervid-poll') poll();
});
setInterval(poll, 2500);
poll();
