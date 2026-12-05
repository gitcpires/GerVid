import fs from 'node:fs';
import path from 'node:path';
import { concatScenes, probeDuration, renderScene } from './video.js';
import { addMusic, generateDarkMusic } from './music.js';

// Remonta um vídeo a partir de uma pasta já gerada, sem gastar créditos:
// reaproveita sceneNN.png, sceneNN.mp3 e sceneNN.ass existentes.
export async function rebuildFromFolder(dir, { music = true, musicVolume = 0.32 } = {}) {
  const abs = path.resolve(dir);
  if (!fs.existsSync(abs)) throw new Error(`Pasta não encontrada: ${abs}`);

  const scenes = fs
    .readdirSync(abs)
    .map((f) => f.match(/^scene(\d+)\.png$/))
    .filter(Boolean)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);

  if (!scenes.length) throw new Error('Nenhuma imagem sceneNN.png encontrada na pasta');

  const clips = [];
  for (let i = 0; i < scenes.length; i++) {
    const n = String(scenes[i]).padStart(2, '0');
    const image = path.join(abs, `scene${n}.png`);
    const audio = path.join(abs, `scene${n}.mp3`);
    const subs = path.join(abs, `scene${n}.ass`);
    const clip = path.join(abs, `scene${n}.mp4`);

    if (!fs.existsSync(audio)) throw new Error(`Áudio faltando: scene${n}.mp3`);
    if (!fs.existsSync(subs)) throw new Error(`Legenda faltando: scene${n}.ass`);

    console.log(`[reuse] remontando cena ${i + 1}/${scenes.length}...`);
    await renderScene({ image, audio, subs, out: clip, index: i });
    clips.push(clip);
  }

  const silentFinal = path.join(abs, 'video-sem-musica.mp4');
  console.log('[reuse] concatenando...');
  await concatScenes(clips, silentFinal);

  let finalPath = silentFinal;
  if (music) {
    const duration = await probeDuration(silentFinal);
    const track = path.join(abs, 'trilha.mp3');
    console.log('[reuse] gerando trilha sombria...');
    await generateDarkMusic(track, duration);

    finalPath = path.join(abs, 'video.mp4');
    console.log('[reuse] mixando trilha...');
    await addMusic(silentFinal, track, finalPath, { volume: musicVolume });
    // cópia com nome explícito, para não restar dúvida de qual versão tem trilha
    fs.copyFileSync(finalPath, path.join(abs, 'video-com-trilha.mp4'));
    fs.rmSync(silentFinal, { force: true });
  } else {
    finalPath = path.join(abs, 'video.mp4');
    fs.renameSync(silentFinal, finalPath);
  }

  return { dir: abs, finalPath, scenes: scenes.length };
}
