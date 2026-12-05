import fs from 'node:fs';
import path from 'node:path';
import { OUTPUT_DIR } from './config.js';
import { slugify } from './util.js';
import { analyzeReference, styleToPrompt } from './analyze.js';
import { generateScript } from './text.js';
import { generateImage } from './images.js';
import { generateVoice } from './voice.js';
import { concatScenes, renderScene, probeDuration } from './video.js';
import { addMusic, generateDarkMusic } from './music.js';

export async function runPipeline({
  topic,
  scenes = 8,
  language = 'Português',
  style = '',
  reference = '',
  ytLink = '',
  outName = '',
  music = true,
  musicVolume = 0.32
}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(OUTPUT_DIR, `${stamp}-${slugify(outName || topic)}`);
  fs.mkdirSync(dir, { recursive: true });

  let refPrompt = reference;

  if (ytLink) {
    console.log('[0/5] Analisando o vídeo de referência no Gemini (aba do Chrome)...');
    const analysis = await analyzeReference(ytLink);
    fs.writeFileSync(path.join(dir, 'reference.json'), JSON.stringify(analysis, null, 2), 'utf8');
    refPrompt = styleToPrompt(analysis);
    console.log('      Análise concluída e salva em reference.json');
    if (analysis.style?.estiloVisual && !style) {
      style = analysis.style.estiloVisual;
    }
  }

  console.log(`[1/5] Gerando roteiro com ${scenes} cenas...`);
  const script = await generateScript({ topic, scenes, language, style, reference: refPrompt });
  fs.writeFileSync(path.join(dir, 'script.json'), JSON.stringify(script, null, 2), 'utf8');
  console.log(`      Título: ${script.title || '(sem título)'}`);

  const sceneFiles = [];
  const total = script.scenes.length;

  for (let i = 0; i < total; i++) {
    const scene = script.scenes[i];
    const n = String(i + 1).padStart(2, '0');
    const image = path.join(dir, `scene${n}.png`);
    const audio = path.join(dir, `scene${n}.mp3`);
    const subs = path.join(dir, `scene${n}.ass`);
    const clip = path.join(dir, `scene${n}.mp4`);

    console.log(`[2/5] Cena ${i + 1}/${total}: gerando imagem...`);
    await generateImage(scene.imagePrompt, image, 1000 + i);

    console.log(`[3/5] Cena ${i + 1}/${total}: narrando...`);
    await generateVoice(scene.narration, audio, subs);

    console.log(`[4/5] Cena ${i + 1}/${total}: montando clipe...`);
    await renderScene({ image, audio, subs, out: clip, index: i });
    sceneFiles.push(clip);
  }

  console.log('[5/5] Concatenando cenas...');
  const silentPath = path.join(dir, 'video-sem-musica.mp4');
  await concatScenes(sceneFiles, silentPath);

  let finalPath = silentPath;
  if (music) {
    const duration = await probeDuration(silentPath);
    const track = path.join(dir, 'trilha.mp3');
    console.log('[5/5] Gerando trilha sombria...');
    await generateDarkMusic(track, duration);

    finalPath = path.join(dir, 'video.mp4');
    console.log('[5/5] Mixando trilha...');
    await addMusic(silentPath, track, finalPath, { volume: musicVolume });
    fs.rmSync(silentPath, { force: true });
  } else {
    finalPath = path.join(dir, 'video.mp4');
    fs.renameSync(silentPath, finalPath);
  }

  return { dir, finalPath, script };
}
