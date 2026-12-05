import fs from 'node:fs';
import path from 'node:path';
import { TTS, WORKER_ROOT } from './config.js';
import { execFileP, retry } from './util.js';
import { buildKaraokeAss } from './subtitle.js';

// Gera a narração (mp3) e a legenda karaokê (ass) da cena.
export async function generateVoice(text, mp3Path, assPath, { width, height } = {}) {
  const txtPath = mp3Path.replace(/\.mp3$/, '.txt');
  const wordsPath = mp3Path.replace(/\.mp3$/, '.words.json');
  fs.writeFileSync(txtPath, text, 'utf8');

  const script = path.join(WORKER_ROOT, 'scripts', 'tts.py');

  await retry(
    () =>
      execFileP('python', [
        script,
        txtPath,
        mp3Path,
        wordsPath,
        TTS.voice,
        TTS.rate
      ]),
    { label: 'voz', attempts: 3 }
  );

  const words = JSON.parse(fs.readFileSync(wordsPath, 'utf8'));
  if (!Array.isArray(words) || !words.length) {
    throw new Error('edge-tts não retornou timestamps de palavras');
  }
  buildKaraokeAss(words, assPath, { width, height });
}
