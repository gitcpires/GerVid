import fs from 'node:fs';
import path from 'node:path';
import { PROJECTS_DIR } from './config.js';
import { getProject, loadStyleImages, saveProject } from './director.js';
import { generateImageViaFlow, generateImageWithRefs } from './images.js';

// Avatares dos personagens: retrato gerado no Flow para cada personagem do roteiro.
// Depois de aprovados, viram referência fixa nas imagens de todas as cenas.

function avatarDir(id) {
  return path.join(PROJECTS_DIR, id, 'avatars');
}

function avatarFileName(index) {
  return `personagem-${String(index + 1).padStart(2, '0')}.png`;
}

function fileReady(file, minBytes = 5000) {
  try {
    return fs.statSync(file).size >= minBytes;
  } catch {
    return false;
  }
}

function styleLock(project) {
  const a = project.analysis || {};
  const bits = [
    a.estiloVisual,
    a.paleta?.length ? `palette: ${a.paleta.join(', ')}` : '',
    a.iluminacao
  ].filter(Boolean);
  return bits.length ? `STYLE LOCK (keep this exact visual style): ${bits.join('. ')}` : '';
}

export async function generateProjectAvatars(id, { force = false } = {}) {
  const project = getProject(id);
  // Limpa erro/status travados de uma tentativa anterior (o painel lê isso ao acompanhar).
  project.error = null;
  if (project.status === 'erro') project.status = project.script ? 'expandido' : 'analisado';
  const chars = project.script?.personagens?.length
    ? project.script.personagens
    : project.analysis?.personagens || [];
  if (!chars.length) {
    throw new Error('Nenhum personagem no roteiro/análise para criar avatar');
  }

  const dir = avatarDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const styleRefs = loadStyleImages(project);
  const lock = styleLock(project);
  const previous = Array.isArray(project.avatars) ? project.avatars : [];

  const out = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const nome = String(ch.nome || `Personagem ${i + 1}`).trim();
    const descricao = String(ch.aparenciaFixa || ch.aparencia || ch.roupa || '').trim();
    const fileName = avatarFileName(i);
    const file = path.join(dir, fileName);

    project.progress = {
      stage: 'avatares',
      scene: i + 1,
      percent: Math.round(((i + 1) / chars.length) * 100),
      message: `Criando avatar de ${nome}...`,
      total: chars.length,
      updatedAt: new Date().toISOString()
    };
    saveProject(project);

    if (force && fs.existsSync(file)) {
      fs.rmSync(file, { force: true });
      if (previous[i]) previous[i].approved = false;
    }

    if (!fileReady(file)) {
      const prompt = [
        `Vertical 9:16 character portrait, head and shoulders, facing the camera, plain background.`,
        `Fictional character: ${nome}. ${descricao}`,
        'This is a NEW fictional character inspired only by the story role and the visual style: clearly different face, different hairstyle and hair color, different outfit and outfit colors from the reference person. Do not copy the original person\'s likeness or identity.',
        'Match the reference medium exactly (2D illustration, pixel art, 3D animation, live action or musical style, as described in the style lock).',
        lock,
        'Same exact face, hair, age and clothes as described in this portrait. Mouth closed, calm expression. Clean character reference sheet style, no text.'
      ].filter(Boolean).join(' ');

      let generated;
      try {
        generated = await generateImageViaFlow(prompt, styleRefs, file, {
          width: 1080,
          height: 1920,
          projectUrl: project.flowProjectUrl || ''
        });
      } catch (e) {
        // Ex.: cota diária do modelo de imagem do Flow. Gera pelo Gemini e segue.
        console.warn(`[avatares] Flow falhou (${e.message}); gerando avatar de ${nome} pelo Gemini...`);
        await generateImageWithRefs(prompt, styleRefs, file, { width: 1080, height: 1920, seed: 3000 + i });
        generated = { mediaId: '', modelo: 'gemini' };
      }
      previous[i] = { ...(previous[i] || {}), mediaId: generated.mediaId, modelo: generated.modelo };
    }

    out.push({
      nome,
      file: `avatars/${fileName}`,
      mediaId: previous[i]?.mediaId || '',
      modelo: previous[i]?.modelo || '',
      approved: Boolean(previous[i]?.approved)
    });
  }

  project.avatars = out;
  project.error = null;
  if (project.status === 'erro') project.status = project.script ? 'expandido' : 'analisado';
  project.avatarsGeneratedAt = new Date().toISOString();
  project.progress = {
    stage: 'avatares-pronto',
    percent: 100,
    message: 'Avatares prontos',
    total: chars.length,
    updatedAt: new Date().toISOString()
  };
  saveProject(project);
  return project;
}

export function approveProjectAvatar(id, index, approved = true) {
  const project = getProject(id);
  const i = Number(index);
  if (!Number.isInteger(i) || !project.avatars?.[i]) {
    throw new Error('Avatar não encontrado');
  }
  project.avatars[i].approved = approved !== false;
  saveProject(project);
  return project;
}
