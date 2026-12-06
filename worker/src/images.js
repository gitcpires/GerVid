import fs from 'node:fs';
import { IMAGES, VIDEO } from './config.js';
import { execFileP, retry } from './util.js';
import { bridgeAvailable, generateImageViaFlowRefs, generateImageViaGemini, generateImageViaGeminiRefs } from './analyze.js';

// Sufixo neutro: o meio/estilo (2D, pixel art, 3D, live-action, musical...)
// vem do prompt e da trava de estilo da análise — nunca forçar um visual só.
const STYLE_SUFFIX =
  'highly detailed, consistent character design, clean composition, no text, no watermark';

async function makePlaceholder(filePath, label, width = VIDEO.width, height = VIDEO.height) {
  console.warn(`[imagens] usando imagem reserva para: ${label}`);
  await execFileP('ffmpeg', [
    '-y', '-f', 'lavfi',
    '-i', `gradients=s=${width}x${height}:c0=0x050508:c1=0x1a1005:x0=0:y0=0:x1=${width}:y1=${height}`,
    '-frames:v', '1',
    filePath
  ]);
}

async function viaGemini(prompt, filePath) {
  const { buffer } = await generateImageViaGemini(`${prompt}, ${STYLE_SUFFIX}`);
  if (buffer.length < 5000) throw new Error('imagem do Gemini muito pequena');
  fs.writeFileSync(filePath, buffer);
}

async function viaPollinations(prompt, filePath, seed, width = VIDEO.width, height = VIDEO.height) {
  const full = `${prompt}, ${STYLE_SUFFIX}`;
  const url =
    `https://image.pollinations.ai/prompt/${encodeURIComponent(full)}` +
    `?width=${width}&height=${height}&nologo=true&seed=${seed}&model=flux`;

  const headers = IMAGES.pollinationsToken
    ? { Authorization: `Bearer ${IMAGES.pollinationsToken}` }
    : {};

  await retry(
    async () => {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(240000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 5000) throw new Error('imagem inválida (muito pequena)');
      fs.writeFileSync(filePath, buf);
    },
    { label: 'imagem', attempts: 2, delay: 8000 }
  );
}

export async function generateImage(prompt, filePath, seed = 42, { width = VIDEO.width, height = VIDEO.height } = {}) {
  const provider = IMAGES.provider;

  if (provider === 'gemini' || (provider === 'auto' && (await bridgeAvailable()))) {
    try {
      await viaGemini(prompt, filePath);
      return;
    } catch (err) {
      console.warn(`[imagens] Gemini falhou (${err.message}); tentando Pollinations...`);
    }
  }

  try {
    await viaPollinations(prompt, filePath, seed, width, height);
    return;
  } catch (err) {
    if (!IMAGES.allowPlaceholder) throw err;
    await makePlaceholder(filePath, prompt.slice(0, 60), width, height);
  }
}

// Gera o primeiro quadro dentro do Flow (Nano Banana) usando as referências de estilo.
// Devolve também o mediaId do quadro no projeto, para animar sem reenviar a imagem.
export async function generateImageViaFlow(prompt, refs, filePath, { width = VIDEO.width, height = VIDEO.height, projectUrl = '', profileId = '', accountPath = '' } = {}) {
  const vertical = height > width;
  const orientation = vertical ? 'vertical 9:16 composition, ' : '';
  const full = `${orientation}${prompt}, ${STYLE_SUFFIX}`;
  const { buffer, mediaId, modelo, mime } = await generateImageViaFlowRefs({
    prompt: full,
    refs,
    aspectRatio: vertical ? '9:16' : '16:9',
    projectUrl,
    profileId,
    accountPath
  });
  if (buffer.length < 5000) throw new Error('imagem do Flow muito pequena');
  fs.writeFileSync(filePath, buffer);
  return { mediaId, modelo, mime };
}

// Gera a imagem da cena usando as imagens de estilo como referência (consistência).
export async function generateImageWithRefs(prompt, refs, filePath, { width = VIDEO.width, height = VIDEO.height, seed = 42 } = {}) {
  const vertical = height > width;
  const orientation = vertical ? 'vertical 9:16 composition, ' : '';
  const full = `${orientation}${prompt}, ${STYLE_SUFFIX}`;

  if ((refs?.length || 0) > 0 && (await bridgeAvailable())) {
    try {
      const { buffer } = await generateImageViaGeminiRefs(full, refs);
      if (buffer.length < 5000) throw new Error('imagem do Gemini muito pequena');
      fs.writeFileSync(filePath, buffer);
      return;
    } catch (err) {
      console.warn(`[imagens] referência falhou (${err.message}); tentando sem referência...`);
    }
  }

  await generateImage(prompt, filePath, seed, { width, height });
}
