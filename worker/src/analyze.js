import { retry } from './util.js';
import { TEXT } from './config.js';

const BRIDGE = `http://127.0.0.1:${process.env.GERVID_BRIDGE_PORT || 8765}`;
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
let cachedGeminiModel = null;
let geminiModelPromise = null;

// A chave fica somente no processo local do worker (.env); nunca é enviada ao navegador.
export function geminiApiConfigured() {
  return Boolean(String(TEXT.geminiKey || '').trim());
}

function geminiApiError(status, data) {
  const detail = data?.error?.message || `HTTP ${status}`;
  if (status === 429) {
    return new Error(`A cota gratuita da API do Gemini foi atingida. Aguarde e tente de novo. Detalhe: ${detail}`);
  }
  if (status === 401 || status === 403) {
    return new Error(`A chave local da API do Gemini foi recusada. Confira GEMINI_API_KEY no worker/.env. Detalhe: ${detail}`);
  }
  if (status === 400 && /api key|key invalid|api_key/i.test(detail)) {
    return new Error(`A chave local da API do Gemini parece inválida. Gere uma nova no AI Studio e atualize worker/.env. Detalhe: ${detail}`);
  }
  return new Error(detail);
}

async function geminiApiJson(pathname, options = {}) {
  const res = await fetch(`${GEMINI_API}${pathname}`, {
    ...options,
    headers: {
      'x-goog-api-key': String(TEXT.geminiKey || '').trim(),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw geminiApiError(res.status, data);
  return data;
}

async function resolveGeminiModel(force = false) {
  if (!geminiApiConfigured()) throw new Error('GEMINI_API_KEY não configurada no worker/.env');
  if (!force && cachedGeminiModel) return cachedGeminiModel;
  if (!force && geminiModelPromise) return geminiModelPromise;

  geminiModelPromise = (async () => {
    const data = await geminiApiJson('/models?pageSize=100', {
      signal: AbortSignal.timeout(30000)
    });
    const names = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((n) => n && !/embedding|aqa|tts|image|imagen|veo|robot|ocr/i.test(n));

    const configured = String(TEXT.geminiModel || '').trim().replace(/^models\//, '');
    const preferred = [
      configured,
      'gemini-3.8-flash',
      'gemini-3.5-flash',
      'gemini-2.5-flash',
      'gemini-2.0-flash'
    ].filter(Boolean);
    const model =
      preferred.find((n) => names.includes(n)) ||
      names.find((n) => /flash/i.test(n) && !/lite/i.test(n)) ||
      names.find((n) => /flash/i.test(n)) ||
      names[0];

    if (!model) throw new Error('Nenhum modelo de texto do Gemini está disponível para esta chave.');
    cachedGeminiModel = model;
    return model;
  })();

  try {
    return await geminiModelPromise;
  } catch (e) {
    geminiModelPromise = null;
    cachedGeminiModel = null;
    throw e;
  }
}

function normalizeYouTubeForApi(link) {
  const value = String(link || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    let id = url.searchParams.get('v') || '';
    if (!id && url.hostname.includes('youtu.be')) id = url.pathname.split('/').filter(Boolean)[0] || '';
    if (!id) {
      const match = url.pathname.match(/\/(?:shorts|embed|live)\/([\w-]+)/);
      id = match ? match[1] : '';
    }
    return id ? `youtube.com/watch?v=${id}` : '';
  } catch {
    return '';
  }
}

// Pergunta ao Gemini pela API oficial. A chave é usada somente pelo worker local.
export async function askGeminiApi(prompt, { link = '', images = [], maxOutputTokens = 8192, timeoutMs = 300000 } = {}) {
  if (!geminiApiConfigured()) throw new Error('GEMINI_API_KEY não configurada no worker/.env');

  const parts = [{ text: String(prompt || '') }];
  const video = normalizeYouTubeForApi(link);
  if (video) parts.push({ file_data: { file_uri: video } });
  for (const img of (images || []).slice(0, 6)) {
    if (!img?.b64) continue;
    parts.push({ inline_data: { mime_type: img.mime || 'image/jpeg', data: img.b64 } });
  }

  let model = await resolveGeminiModel();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await geminiApiJson(`/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature: 0.7, maxOutputTokens }
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      const text = (data.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '')
        .join('\n')
        .trim();
      if (!text) {
        const reason = data.promptFeedback?.blockReason || data.candidates?.[0]?.finishReason || 'resposta vazia';
        throw new Error(`A API do Gemini não devolveu texto (${reason}).`);
      }
      return text;
    } catch (e) {
      // Se o modelo em cache saiu do ar, descobre outro uma única vez.
      if (attempt === 0 && /404|not found|not supported/i.test(e.message)) {
        cachedGeminiModel = null;
        geminiModelPromise = null;
        model = await resolveGeminiModel(true);
        continue;
      }
      throw e;
    }
  }
  throw new Error('Não foi possível concluir a chamada à API do Gemini.');
}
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

// Caminho preferencial do Diretor: API gratuita no worker; fallback para a extensão.
export async function askGeminiBest(prompt, { link = '', images = [], timeoutSec = 600, maxOutputTokens = 8192 } = {}) {
  let apiError = null;

  if (geminiApiConfigured()) {
    try {
      return await askGeminiApi(prompt, {
        link,
        images,
        maxOutputTokens,
        timeoutMs: Math.max(60000, timeoutSec * 1000)
      });
    } catch (e) {
      apiError = e;
      console.warn(`[gemini-api] falhou (${e.message}); tentando a extensão do Chrome...`);
    }
  }

  try {
    const extensionPrompt = link && !String(prompt).includes(link)
      ? `${prompt}\nReferência do YouTube: ${link}`
      : prompt;
    if ((images || []).length) {
      return await askGeminiWithImages(extensionPrompt, images, { timeoutSec });
    }
    return await askGemini(extensionPrompt, { timeoutSec });
  } catch (e) {
    if (apiError) {
      throw new Error(`${apiError.message} A alternativa pela extensão também falhou: ${e.message}`);
    }
    throw e;
  }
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

// Garante um projeto do Flow aberto na aba (cria um novo se não houver nenhum).
export async function ensureFlowProject({ projectUrl = '', profileId = '', accountPath = '' } = {}) {
  const payload = { projectUrl, ...(profileId ? { profileId } : {}), ...(accountPath ? { accountPath } : {}) };
  const result = await enqueueAndWait('flow_open_project', payload, 180);
  return result?.data || result || {};
}

export async function getFlowProfiles() {
  const health = await bridgeHealth();
  return health?.profiles || [];
}

// Escolhe a conta/perfil do Chrome com créditos para gerar (pool de contas).
// Consulta cada perfil online (flow_info direcionado) e devolve o primeiro
// com projeto+modelo e créditos >= custo do clipe. Sem perfis, usa qualquer um.
export async function pickFlowProfile({ excludeProfile = '', aspectRatio = '9:16', maxCreditsPerClip = 10, projectUrl = '' } = {}) {
  let profiles = [];
  try {
    profiles = await getFlowProfiles();
  } catch {}

  // Conta preferencial escolhida manualmente no painel tem prioridade.
  // No automático, só entram contas com créditos >= mínimo definido pelo usuário (padrão 20).
  let preferred = null;
  let minCredits = 20;
  try {
    const data = await (await fetch(`${BRIDGE}/api/accounts`, { signal: AbortSignal.timeout(5000) })).json();
    preferred = data?.preferredAccount || null;
    const mc = Number(data?.minCredits);
    if (Number.isFinite(mc) && mc >= 0) minCredits = mc;
  } catch {}

  const now = Date.now();
  const candidates = (profiles || [])
    .filter((p) => p.profileId && p.profileId !== excludeProfile && (!p.lastSeenAt || now - p.lastSeenAt < 15000))
    .sort((a, b) => ((b.credits ?? -1) - (a.credits ?? -1)) || ((b.lastSeenAt || 0) - (a.lastSeenAt || 0)));

  const attempts = [];
  const seen = new Set();
  const pushAttempt = (profileId, accountPath, isPreferred = false) => {
    const key = `${profileId || ''}|${accountPath || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({ profileId: profileId || '', accountPath: accountPath || '', isPreferred });
  };
  if (preferred?.profileId && preferred.profileId !== excludeProfile) {
    pushAttempt(preferred.profileId, preferred.accountPath || '', true);
  }
  for (const p of candidates) pushAttempt(p.profileId, p.accountPath || '');
  pushAttempt('', '');

  for (const att of attempts) {
    try {
      const info = await getFlowInfo({
        projectUrl,
        aspectRatio,
        maxCreditsPerClip,
        profileId: att.profileId,
        accountPath: att.accountPath
      });
      if (info?.ok && info.projeto && info.modelo) {
        const clipNeed = info.modelo.custoMinimo ?? 0;
        const need = att.isPreferred ? clipNeed : Math.max(clipNeed, minCredits || 0);
        if (info.creditos == null || info.creditos >= need) {
          return { profileId: att.profileId || null, accountPath: info.conta || att.accountPath || '', info };
        }
      }
    } catch {}
  }
  return null;
}

// Diagnóstico da aba do Flow (projeto, trap, WIZ e executor MAIN), sem gerar nada.
export async function getFlowDiag({ projectUrl = '' } = {}) {
  const result = await enqueueAndWait('flow_diag', { projectUrl }, 120);
  return result?.data || result || {};
}

// Consulta projeto/modelo/créditos do Flow sem gerar nada (leitura).
export async function getFlowInfo({ projectUrl = '', aspectRatio = '9:16', maxCreditsPerClip = 10, profileId = '', accountPath = '' } = {}) {
  const payload = { projectUrl, aspectRatio, maxCreditsPerClip, ...(profileId ? { profileId } : {}), ...(accountPath ? { accountPath } : {}) };
  const result = await enqueueAndWait('flow_info', payload, 180);
  return result?.data || result || {};
}

// Gera o primeiro quadro dentro do Flow (Nano Banana), com referências de estilo.
// Devolve Buffer + mediaId para animar em seguida sem reenviar a imagem.
export async function generateImageViaFlowRefs({ prompt, refs = [], aspectRatio = '9:16', projectUrl = '', profileId = '', accountPath = '' } = {}) {
  if (!prompt) throw new Error('Prompt de imagem do Flow vazio.');
  const result = await enqueueAndWait(
    'flow_image',
    {
      prompt,
      refs: (refs || []).slice(0, 6).map((img, i) => ({
        b64: img.b64,
        mime: img.mime || 'image/jpeg',
        name: img.name || `ref${i + 1}.jpg`
      })),
      aspectRatio,
      projectUrl,
      ...(profileId ? { profileId } : {}),
      ...(accountPath ? { accountPath } : {})
    },
    420
  );
  const data = result?.data || result;
  if (!data?.base64) throw new Error('O Flow não devolveu os bytes da imagem gerada.');
  return {
    buffer: Buffer.from(data.base64, 'base64'),
    mime: data.mimeType || data.mime || 'image/jpeg',
    mediaId: data.mediaId || '',
    modelo: data.modelo || '',
    projeto: data.projeto || ''
  };
}

// Anima um primeiro quadro no Flow/Veo e devolve o Buffer do MP4.
// Aceita a imagem em base64 (upload) ou um mediaId já criado no projeto do Flow.
// Sem retry automático: repetir após timeout poderia gastar créditos duas vezes.
export async function animateImageViaFlow({ prompt, image = null, imageMediaId = '', projectUrl = '', aspectRatio = '9:16', maxCreditsPerClip = 10, profileId = '', accountPath = '' } = {}) {
  if (!prompt) throw new Error('Prompt de animação do Flow vazio.');
  if (!image?.b64 && !imageMediaId) throw new Error('Imagem da cena não recebida para animar no Flow.');

  const result = await enqueueAndWait(
    'flow_animate',
    {
      prompt,
      imageB64: image?.b64 || '',
      mime: image?.mime || 'image/jpeg',
      name: image?.name || 'cena.jpg',
      imageMediaId,
      projectUrl,
      aspectRatio,
      maxCreditsPerClip,
      ...(profileId ? { profileId } : {}),
      ...(accountPath ? { accountPath } : {})
    },
    900
  );

  const data = result?.data || result;
  if (!data?.base64) throw new Error('O Flow não devolveu os bytes do clipe animado.');
  return {
    buffer: Buffer.from(data.base64, 'base64'),
    mime: data.mimeType || data.mime || 'video/mp4',
    mediaId: data.mediaId || '',
    imageMediaId: data.imageMediaId || '',
    modelo: data.modelo || '',
    modeloNome: data.modeloNome || data.modelo || '',
    custoPrevisto: data.custoPrevisto ?? null,
    custoMaximoPublicado: data.custoMaximoPublicado ?? null,
    custoMedido: data.custoMedido ?? null,
    projeto: data.projeto || '',
    conta: data.conta || ''
  };
}

export async function bridgeAvailable() {
  const health = await bridgeHealth();
  return Boolean(health?.extensionConnected);
}
