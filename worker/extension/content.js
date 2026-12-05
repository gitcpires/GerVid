// GerVid - content script da aba do Gemini.
// Executa o trabalho na página e devolve o resultado DIRETO para a ponte local.
// Assim o job não depende da vida do service worker (que o Chrome encerra).

const BRIDGE = 'http://127.0.0.1:8765';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!globalThis.__gvContentLoaded) {
  globalThis.__gvContentLoaded = true;
  globalThis.__gvChain = Promise.resolve();

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'gv_job' || !msg.job) return;
    reply({ accepted: true });
    // enfileira: um trabalho por vez na página
    globalThis.__gvChain = globalThis.__gvChain.then(() => run(msg.job));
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
    } catch {
      // ponte offline: tenta de novo
    }
    await sleep(2000);
  }
}

async function execute(job) {
  if (job.type === 'gemini_ask') {
    return geminiAskInPage(String(job.payload?.prompt || ''));
  }
  if (job.type === 'gemini_ask_images') {
    return geminiAskImagesInPage(
      String(job.payload?.prompt || ''),
      Array.isArray(job.payload?.images) ? job.payload.images : []
    );
  }
  if (job.type === 'gemini_image') {
    return geminiImageInPage(String(job.payload?.prompt || ''));
  }
  if (job.type === 'gemini_image_ref') {
    return geminiImageRefInPage(
      String(job.payload?.prompt || ''),
      Array.isArray(job.payload?.images) ? job.payload.images : []
    );
  }
  if (job.type === 'gemini_read') {
    return geminiReadInPage();
  }
  return { ok: false, error: `comando desconhecido: ${job.type}` };
}

function waitForFactory() {
  return async (fn, timeout = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(400);
    }
    return null;
  };
}

async function startNewChat() {
  const newChat = document.querySelector(
    '[aria-label*="New chat"], [aria-label*="Nova conversa"], [aria-label*="Novo chat"]'
  );
  if (newChat) {
    newChat.click();
    await sleep(1800 + Math.random() * 1200);
  }
}

function lastAnswer() {
  const containers = document.querySelectorAll(
    'message-content, model-response, .model-response-text, .markdown'
  );
  if (containers.length) return (containers[containers.length - 1].innerText || '').trim();
  return '';
}

async function sendPrompt(promptText) {
  const waitFor = waitForFactory();
  const input = await waitFor(() =>
    document.querySelector('rich-textarea div[contenteditable="true"], div[contenteditable="true"]')
  );
  if (!input) return { ok: false, error: 'campo de mensagem do Gemini não encontrado' };

  input.scrollIntoView({ block: 'center' });
  input.focus();
  await sleep(400 + Math.random() * 500);
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  await sleep(200 + Math.random() * 300);

  const chunks = String(promptText).match(/[\s\S]{1,24}/g) || [];
  for (const chunk of chunks) {
    document.execCommand('insertText', false, chunk);
    await sleep(16 + Math.random() * 34);
  }
  await sleep(500 + Math.random() * 600);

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

  let answer = lastAnswer();
  if (!answer) answer = document.body.innerText.slice(before).trim();
  const echo = String(promptText).trim().slice(0, 40);
  if (echo && answer.startsWith(echo)) answer = answer.slice(echo.length).trim();
  return { ok: true, data: { answer: answer.slice(0, 12000), url: location.href } };
}

async function geminiAskInPage(promptText) {
  try {
    if (!promptText) return { ok: false, error: 'prompt vazio' };
    await startNewChat();
    return await sendPrompt(promptText);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function geminiAskImagesInPage(promptText, images) {
  try {
    if (!promptText) return { ok: false, error: 'prompt vazio' };
    const waitFor = waitForFactory();
    await startNewChat();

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
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }

    const beforeImgs = document.querySelectorAll('img').length;
    await waitFor(() => document.querySelectorAll('img').length > beforeImgs, 30000);
    await sleep(2500 + files.length * 900);

    const sent = await sendPrompt(promptText);
    if (sent.ok) sent.data.attachments = files.length;
    return sent;
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function geminiImageRefInPage(promptText, images) {
  const waitFor = waitForFactory();
  try {
    if (!promptText) return { ok: false, error: 'prompt vazio' };
    await startNewChat();

    const input = await waitFor(() =>
      document.querySelector('rich-textarea div[contenteditable="true"], div[contenteditable="true"]')
    );
    if (!input) return { ok: false, error: 'campo de mensagem do Gemini não encontrado' };

    // anexa as imagens de referência
    const files = (images || []).map((img, i) => {
      const bin = atob(img.b64);
      const bytes = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
      return new File([bytes], img.name || `ref${i + 1}.jpg`, { type: img.mime || 'image/jpeg' });
    });

    if (files.length) {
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
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }
      const beforeImgs = document.querySelectorAll('img').length;
      await waitFor(() => document.querySelectorAll('img').length > beforeImgs, 30000);
      await sleep(2000 + files.length * 800);
    }

    // marca as imagens já presentes (inclui as referências anexadas)
    const beforeSrcs = new Set([...document.querySelectorAll('img')].map((i) => i.src).filter(Boolean));

    input.scrollIntoView({ block: 'center' });
    input.focus();
    await sleep(400 + Math.random() * 500);
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    await sleep(150 + Math.random() * 250);

    const chunks = String(promptText).match(/[\s\S]{1,24}/g) || [];
    for (const chunk of chunks) {
      document.execCommand('insertText', false, chunk);
      await sleep(16 + Math.random() * 34);
    }
    await sleep(500 + Math.random() * 600);

    const send = document.querySelector(
      'button[aria-label*="Enviar"], button[aria-label*="Send"], button.send-button'
    );
    if (send) send.click();
    else {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
      );
    }

    // espera a imagem gerada (ignora miniaturas das referências, que são pequenas)
    let img = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 210000) {
      await sleep(1500);
      const imgs = [...document.querySelectorAll('img')].filter(
        (i) => i.src && !beforeSrcs.has(i.src) && i.naturalWidth >= 400
      );
      if (imgs.length) {
        img = imgs[imgs.length - 1];
        if (img.complete && img.naturalWidth > 0) break;
      }
    }
    if (!img) return { ok: false, error: 'nenhuma imagem gerada (o Gemini pode ter recusado)' };

    const src = img.src;
    try {
      const r = await fetch(src, { credentials: 'include' });
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
        return { ok: true, data: { mime: r.headers.get('content-type') || 'image/png', base64: btoa(bin), src } };
      }
    } catch {
      // segue para o canvas
    }
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return { ok: true, data: { mime: 'image/png', dataUrl: canvas.toDataURL('image/png'), src } };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function geminiImageInPage(promptText) {
  const waitFor = waitForFactory();
  try {
    if (!promptText) return { ok: false, error: 'prompt vazio' };
    await startNewChat();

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

    const beforeSrcs = new Set([...document.querySelectorAll('img')].map((i) => i.src).filter(Boolean));

    const send = document.querySelector(
      'button[aria-label*="Enviar"], button[aria-label*="Send"], button.send-button'
    );
    if (send) send.click();
    else {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true })
      );
    }

    let img = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      await sleep(1500);
      const imgs = [...document.querySelectorAll('img')].filter(
        (i) => i.src && !beforeSrcs.has(i.src) && (i.naturalWidth > 200 || i.src.startsWith('data:'))
      );
      if (imgs.length) {
        img = imgs[imgs.length - 1];
        if (img.complete && img.naturalWidth > 0) break;
      }
    }
    if (!img) return { ok: false, error: 'nenhuma imagem gerada (talvez o Gemini tenha recusado)' };

    const src = img.src;
    try {
      const r = await fetch(src, { credentials: 'include' });
      if (r.ok) {
        const buf = new Uint8Array(await r.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode(...buf.subarray(i, i + 32768));
        return { ok: true, data: { mime: r.headers.get('content-type') || 'image/png', base64: btoa(bin), src } };
      }
    } catch {
      // segue para o canvas
    }
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return { ok: true, data: { mime: 'image/png', dataUrl: canvas.toDataURL('image/png'), src } };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function geminiReadInPage() {
  const containers = document.querySelectorAll(
    'message-content, model-response, .model-response-text, .markdown'
  );
  let answer = '';
  if (containers.length) answer = (containers[containers.length - 1].innerText || '').trim();
  return {
    ok: true,
    data: {
      url: location.href,
      title: document.title,
      foundContainers: containers.length,
      answer: answer.slice(0, 12000),
      pagePreview: (document.body.innerText || '').slice(0, 3000)
    }
  };
}
