import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OUTPUT_DIR, platformConfig } from './config.js';
import { slugify } from './util.js';
import { getProject, loadStyleImages, saveProject } from './director.js';
import { generateImageWithRefs } from './images.js';
import { generateVoice } from './voice.js';
import { concatScenes, probeDuration, renderScene } from './video.js';
import { addMusic, generateDarkMusic } from './music.js';

function fileReady(file, minBytes = 1) {
  try {
    return fs.statSync(file).size >= minBytes;
  } catch {
    return false;
  }
}

// Produz o vídeo final (9:16) a partir do roteiro do projeto:
// imagem por cena (com referência de estilo) -> narração + legenda -> clipe -> trilha.
// Se uma etapa falhar, uma nova chamada reaproveita as cenas já concluídas.
export async function produceProject(id, { music = true, musicVolume = 0.32, resume = true } = {}) {
  const project = getProject(id);
  const script = project.script;
  if (!script?.cenas?.length) throw new Error('O projeto ainda não tem roteiro');

  const plat = platformConfig(project.platform);
  const { width, height } = plat;
  const scriptHash = createHash('sha256')
    .update(JSON.stringify({ script, width, height, styleImages: project.styleImages }))
    .digest('hex')
    .slice(0, 16);

  if (resume && project.status === 'pronto' && project.output?.scriptHash === scriptHash && fileReady(project.output.finalPath, 10000)) {
    return project;
  }

  const canResume =
    resume &&
    project.output?.scriptHash === scriptHash &&
    project.output?.dir &&
    fs.existsSync(project.output.dir);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = canResume
    ? project.output.dir
    : path.join(OUTPUT_DIR, `${stamp}-${slugify(script.titulo || project.id)}`);
  fs.mkdirSync(dir, { recursive: true });

  const styleRefs = loadStyleImages(project);
  const total = script.cenas.length;

  const setProgress = (patch) => {
    project.progress = {
      ...(project.progress || {}),
      ...patch,
      total,
      updatedAt: new Date().toISOString()
    };
    saveProject(project);
  };

  project.status = 'produzindo';
  project.error = null;
  project.output = {
    dir,
    scriptHash,
    width,
    height,
    aspect: plat.aspect
  };
  setProgress({
    stage: 'inicio',
    percent: 0,
    message: canResume ? 'Retomando a produção sem repetir cenas prontas...' : 'Preparando a produção...'
  });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');

  const sceneFiles = [];

  for (let i = 0; i < total; i++) {
    const scene = script.cenas[i];
    const n = String(i + 1).padStart(2, '0');
    const image = path.join(dir, `scene${n}.png`);
    const audio = path.join(dir, `scene${n}.mp3`);
    const subs = path.join(dir, `scene${n}.ass`);
    const clip = path.join(dir, `scene${n}.mp4`);
    const base = Math.round((i / total) * 100);

    setProgress({
      stage: 'imagem',
      scene: i + 1,
      percent: base,
      message: fileReady(image, 5000)
        ? `Cena ${i + 1}/${total}: imagem já pronta, reaproveitando...`
        : `Cena ${i + 1}/${total}: gerando imagem (${styleRefs.length} referência(s))...`
    });
    if (!fileReady(image, 5000)) {
      await generateImageWithRefs(scene.imagemPrompt, styleRefs, image, { width, height, seed: 1000 + i });
    }

    setProgress({
      stage: 'voz',
      scene: i + 1,
      percent: base + Math.round(30 / total),
      message: fileReady(audio, 1000) && fileReady(subs)
        ? `Cena ${i + 1}/${total}: narração já pronta...`
        : `Cena ${i + 1}/${total}: narração e legendas...`
    });
    if (!fileReady(audio, 1000) || !fileReady(subs)) {
      await generateVoice(scene.narracao, audio, subs, { width, height });
    }

    setProgress({
      stage: 'render',
      scene: i + 1,
      percent: base + Math.round(60 / total),
      message: fileReady(clip, 10000)
        ? `Cena ${i + 1}/${total}: clipe já montado...`
        : `Cena ${i + 1}/${total}: montando o clipe...`
    });
    if (!fileReady(clip, 10000)) {
      await renderScene({ image, audio, subs, out: clip, index: i, width, height });
    }
    sceneFiles.push(clip);
  }

  setProgress({ stage: 'concat', percent: 96, message: 'Juntando as cenas...' });
  const silent = path.join(dir, 'video-sem-musica.mp4');
  await concatScenes(sceneFiles, silent);

  let finalPath;
  if (music) {
    setProgress({ stage: 'trilha', percent: 98, message: 'Gerando trilha e mixando...' });
    const duration = await probeDuration(silent);
    const track = path.join(dir, 'trilha.mp3');
    await generateDarkMusic(track, duration);
    finalPath = path.join(dir, 'video.mp4');
    await addMusic(silent, track, finalPath, { volume: musicVolume });
    fs.rmSync(silent, { force: true });
  } else {
    finalPath = path.join(dir, 'video.mp4');
    fs.rmSync(finalPath, { force: true });
    fs.renameSync(silent, finalPath);
  }

  project.output = {
    dir,
    scriptHash,
    finalPath,
    file: path.basename(finalPath),
    width,
    height,
    aspect: plat.aspect
  };
  project.status = 'pronto';
  setProgress({ stage: 'pronto', percent: 100, message: 'Vídeo pronto!' });

  return project;
}
