import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const WORKER_ROOT = path.resolve(here, '..');
export const OUTPUT_DIR = path.join(WORKER_ROOT, 'output');
export const PROJECTS_DIR = path.join(WORKER_ROOT, 'projects');
export const AVATARS_DIR = path.join(WORKER_ROOT, 'avatars');

// Carrega o .env local, se existir (variáveis já definidas no shell têm prioridade).
try {
  process.loadEnvFile(path.join(WORKER_ROOT, '.env'));
} catch {
  // sem .env: segue com as variáveis do ambiente
}

export const VIDEO = {
  width: 1920,
  height: 1080,
  fps: 30
};

// Presets por plataforma: o site escolhe e o pipeline usa as dimensões certas.
export const PLATFORMS = {
  tiktok: { label: 'TikTok', width: 1080, height: 1920, aspect: '9:16' },
  youtube: { label: 'YouTube', width: 1920, height: 1080, aspect: '16:9' }
};

export function platformConfig(key) {
  return PLATFORMS[key] || PLATFORMS.tiktok;
}

export const TTS = {
  voice: process.env.GERVID_VOICE || 'pt-BR-AntonioNeural',
  rate: process.env.GERVID_RATE || '+0%'
};

export const TEXT = {
  geminiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash'
};

export const IMAGES = {
  provider: process.env.GERVID_IMAGE_PROVIDER || 'auto',
  pollinationsToken: process.env.POLLINATIONS_TOKEN || '',
  allowPlaceholder: process.env.GERVID_ALLOW_PLACEHOLDER === '1'
};
