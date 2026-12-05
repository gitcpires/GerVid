// GerVid Bridge - service worker
// Consulta a ponte local, executa comandos no Chrome (conta já logada) e devolve o resultado.

const BRIDGE = 'http://127.0.0.1:8765';
const VERSION = '0.3.0';
const CAPS = ['gemini_ask', 'gemini_read', 'gemini_image', 'open_url'].join(',');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll() {
  try {
    const res = await fetch(`${BRIDGE}/next?caps=${CAPS}&v=${VERSION}`);
    if (res.status !== 200) return;
    const job = await res.json();
    let out;
    try {
      out = await runJob(job);
    } catch (e) {
      out = { ok: false, error: String((e && e.message) || e) };
    }
    await fetch(`${BRIDGE}/result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: job.id, ok: out.ok, data: out.data, error: out.error })
    });
  } catch {
    // ponte desligada: tenta de novo no próximo ciclo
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

async function runJob(job) {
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

    // digitação humanizada: caractere por caractere, com variação
    for (const ch of promptText) {
      document.execCommand('insertText', false, ch);
      await sleep(20 + Math.random() * 55);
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
    while (Date.now() - t0 < 180000) {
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
