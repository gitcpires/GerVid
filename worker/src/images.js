import fs from 'node:fs';
import { IMAGES, VIDEO } from './config.js';
import { execFileP, retry } from './util.js';
import { bridgeAvailable, generateImageViaGemini } from './analyze.js';

const STYLE_SUFFIX =
  'cinematic, dramatic lighting, highly detailed, dark atmospheric digital painting, 35mm film look, no text, no watermark';

async function makePlaceholder(filePath, label) {
  console.warn(`[imagens] usando imagem reserva para: ${label}`);
  await execFileP('ffmpeg', [
    '-y', '-f', 'lavfi',
    '-i', `gradients=s=${VIDEO.width}x${VIDEO.height}:c0=0x050508:c1=0x1a1005:x0=960:y0=540:x1=1920:y1=1080`,
    '-frames:v', '1',
    filePath
  ]);
}

async function viaGemini(prompt, filePath) {
  const { buffer } = await generateImageViaGemini(`${prompt}, ${STYLE_SUFFIX}`);
  if (buffer.length < 5000) throw new Error('imagem do Gemini muito pequena');
  fs.writeFileSync(filePath, buffer);
}

async function viaPollinations(prompt, filePath, seed) {
  const full = `${prompt}, ${STYLE_SUFFIX}`;
  const url =
    `https://image.pollinations.ai/prompt/${encodeURIComponent(full)}` +
    `?width=${VIDEO.width}&height=${VIDEO.height}&nologo=true&seed=${seed}&model=flux`;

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

export async function generateImage(prompt, filePath, seed = 42) {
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
    await viaPollinations(prompt, filePath, seed);
    return;
  } catch (err) {
    if (!IMAGES.allowPlaceholder) throw err;
    await makePlaceholder(filePath, prompt.slice(0, 60));
  }
}
