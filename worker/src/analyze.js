import { retry } from './util.js';

const BRIDGE = `http://127.0.0.1:${process.env.GERVID_BRIDGE_PORT || 8765}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bridgeHealth() {
  try {
    const res = await fetch(`${BRIDGE}/health`, { signal: AbortSignal.timeout(3000) });
    return await res.json();
  } catch {
    return null;
  }
}

// Envia um prompt ao Gemini usando a aba do Chrome (conta logada do usuário).
export async function askGemini(prompt, { timeoutSec = 300 } = {}) {
  const result = await enqueueAndWait('gemini_ask', { prompt }, timeoutSec);
  return result?.data?.answer || result?.answer || '';
}

// Envia um prompt + até 6 imagens de referência (anexadas no chat do Gemini).
export async function askGeminiWithImages(prompt, images, { timeoutSec = 420 } = {}) {
  const payload = {
    prompt,
    images: (images || []).slice(0, 6).map((img, i) => ({
      b64: img.b64,
      mime: img.mime || 'image/jpeg',
      name: img.name || `ref${i + 1}.jpg`
    }))
  };
  const result = await enqueueAndWait('gemini_ask_images', payload, timeoutSec);
  return result?.data?.answer || result?.answer || '';
}

function extractJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

// Analisa um vídeo do YouTube via Gemini e devolve um guia de estilo estruturado.
export async function analyzeReference(link) {
  const prompt = [
    `Assista e analise este vídeo do YouTube: ${link}`,
    'Responda SOMENTE com JSON válido, sem markdown, no formato:',
    '{',
    '  "tema": "...",',
    '  "publico": "...",',
    '  "gancho": "como o vídeo prende a atenção nos primeiros segundos",',
    '  "estrutura": "os atos/blocos da narrativa",',
    '  "ritmo": "duração das cenas e cadência dos cortes",',
    '  "estiloVisual": "descrição visual em detalhes (cores, iluminação, personagens, cenários, câmera)",',
    '  "formula": "fórmula replicável da história",',
    '  "tom": "emocional e narrativo",',
    '  "evitar": "o que não fazer para não copiar o original"',
    '}'
  ].join('\n');

  const raw = await retry(() => askGemini(prompt, { timeoutSec: 360 }), {
    label: 'análise do vídeo',
    attempts: 2,
    delay: 5000
  });

  const parsed = extractJson(raw);
  return {
    link,
    analyzedAt: new Date().toISOString(),
    raw,
    style: parsed || null
  };
}

export function styleToPrompt(analysis) {
  const s = analysis.style;
  if (!s) return analysis.raw.slice(0, 1500);
  return [
    `Gancho: ${s.gancho || ''}`,
    `Estrutura: ${s.estrutura || ''}`,
    `Ritmo: ${s.ritmo || ''}`,
    `Estilo visual: ${s.estiloVisual || ''}`,
    `Fórmula: ${s.formula || ''}`,
    `Tom: ${s.tom || ''}`,
    `Evitar: ${s.evitar || ''}`
  ].filter((l) => l.split(': ')[1]).join('\n');
}

async function enqueueAndWait(type, payload, timeoutSec = 300) {
  const health = await bridgeHealth();
  if (!health) throw new Error('Ponte offline. Rode: npm run bridge');
  if (!health.extensionConnected) {
    throw new Error('Extensão GerVid Bridge não conectada. Carregue/recarregue a extensão no Chrome.');
  }

  const res = await fetch(`${BRIDGE}/enqueue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, payload })
  });
  if (!res.ok) throw new Error(`Ponte respondeu HTTP ${res.status}`);
  const { id } = await res.json();

  const started = Date.now();
  while (Date.now() - started < timeoutSec * 1000) {
    await sleep(2000);
    const r = await fetch(`${BRIDGE}/result/${id}`);
    if (!r.ok) continue;
    const job = await r.json();
    if (job.status === 'done') return job.result;
    if (job.status === 'error') throw new Error(job.error || 'falha no comando');
  }
  throw new Error('Tempo esgotado esperando a extensão');
}

// Gera uma imagem no Gemini (Nano Banana) com a conta do usuário e devolve um Buffer.
export async function generateImageViaGemini(prompt) {
  const result = await retry(
    () => enqueueAndWait('gemini_image', { prompt }, 300),
    { label: 'imagem no Gemini', attempts: 2, delay: 5000 }
  );
  return imageFromResult(result);
}

// Gera uma imagem usando até 6 imagens de referência (mantém personagem/estilo).
export async function generateImageViaGeminiRefs(prompt, images) {
  const payload = {
    prompt,
    images: (images || []).slice(0, 6).map((img, i) => ({
      b64: img.b64,
      mime: img.mime || 'image/jpeg',
      name: img.name || `ref${i + 1}.jpg`
    }))
  };
  const result = await retry(
    () => enqueueAndWait('gemini_image_ref', payload, 420),
    { label: 'imagem com referência no Gemini', attempts: 2, delay: 5000 }
  );
  return imageFromResult(result);
}

function imageFromResult(result) {
  const data = result?.data || result;
  if (data?.base64) {
    return { buffer: Buffer.from(data.base64, 'base64'), mime: data.mime || 'image/png' };
  }
  if (data?.dataUrl) {
    const b64 = String(data.dataUrl).split(',')[1] || '';
    return { buffer: Buffer.from(b64, 'base64'), mime: 'image/png' };
  }
  if (data?.src) {
    return fetchImage(data.src);
  }
  throw new Error('Gemini não devolveu bytes de imagem');
}

async function fetchImage(src) {
  const r = await fetch(src, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`download da imagem falhou: HTTP ${r.status}`);
  return { buffer: Buffer.from(await r.arrayBuffer()), mime: r.headers.get('content-type') || 'image/png' };
}

export async function bridgeAvailable() {
  const health = await bridgeHealth();
  return Boolean(health?.extensionConnected);
}
