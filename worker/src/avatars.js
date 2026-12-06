import fs from 'node:fs';
import path from 'node:path';
import { PROJECTS_DIR } from './config.js';
import { getProject, loadStyleImages, saveProject } from './director.js';
import { generateImageViaFlow, generateImageWithRefs } from './images.js';
import { ensureFlowProject, pickFlowProfile } from './analyze.js';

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

// Diretiva de meio a partir da análise: o avatar deve nascer no MESMO meio
// do vídeo (2D, pixel art, 3D, musical...), nunca virar foto/pessoa real por padrão.
function mediumDirective(project) {
  const a = project.analysis || {};
  const scriptText = (project.script?.cenas || [])
    .map((c) => `${c.imagemPrompt || ''} ${c.videoPrompt || ''}`)
    .join(' ');
  const text = JSON.stringify({
    estilo: a.estiloVisual || '',
    tom: a.tom || '',
    cenario: a.cenario || '',
    ritmo: a.ritmo || '',
    scriptText
  }).toLowerCase();

  if (/pixel/.test(text)) {
    return 'Exact same medium as the reference: pixel art, visible square pixels, retro sprite look. NOT photorealistic.';
  }
  if (/\b2d\b|ilustra|cartoon|desenho|flat illustration/.test(text)) {
    return 'Exact same medium as the reference: flat 2D illustration/animation, bold outlines, flat colors. NOT photorealistic, NOT a real person.';
  }
  if (/\b3d\b|animaç|animaçã|animacao|pixar/.test(text)) {
    return 'Exact same medium as the reference: stylized 3D animation movie look, soft 3D render, rounded features. NOT photorealistic, NOT a real person/child, no live action.';
  }
  if (/live action|pessoa real|filmado|gravaçãoreal/.test(text)) {
    return 'Exact same medium as the reference: live action / photorealistic.';
  }
  return 'Match the reference medium exactly (2D illustration, pixel art, 3D animation, live action or musical style). Do NOT default to photorealism or a real person/child unless the reference is live action.';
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

  try {
    const picked = await pickFlowProfile({ projectUrl: '' }).catch(() => null);
    if (picked) {
      project.flowAccountProfile = picked.profileId || '';
      project.flowAccountPath = picked.info?.conta || '';
      if (picked.info?.projeto) project.flowProjectUrl = picked.info.projeto;
      saveProject(project);
    }
  } catch {}

  try {
    const opened = await ensureFlowProject({
      projectUrl: project.flowProjectUrl || '',
      profileId: project.flowAccountProfile || '',
      accountPath: project.flowAccountPath || ''
    });
    if (opened?.projectUrl && !project.flowProjectUrl) {
      project.flowProjectUrl = opened.projectUrl;
      saveProject(project);
    }
  } catch (e) {
    console.warn(`[avatares] abertura automática do projeto falhou (${e.message}); seguindo para o fallback...`);
  }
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
        mediumDirective(project),
        lock,
        'Same exact face, hair, age and clothes as described in this portrait. Mouth closed, calm expression. Clean character reference sheet style, no text.'
      ].filter(Boolean).join(' ');

      let generated;
      try {
        generated = await generateImageViaFlow(prompt, styleRefs, file, {
          width: 1080,
          height: 1920,
          projectUrl: project.flowProjectUrl || '',
          profileId: project.flowAccountProfile || '',
          accountPath: project.flowAccountPath || ''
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
