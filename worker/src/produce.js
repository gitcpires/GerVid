import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OUTPUT_DIR, PROJECTS_DIR, platformConfig } from './config.js';
import { slugify } from './util.js';
import { getProject, loadStyleImages, saveProject } from './director.js';
import { generateImageViaFlow, generateImageWithRefs } from './images.js';
import { generateVoice } from './voice.js';
import { buildEstimatedAss } from './subtitle.js';
import {
  audioMeanVolume,
  concatScenes,
  prepareExternalScene,
  probeDuration,
  probeMedia,
  renderScene
} from './video.js';
import { addMusic, generateDarkMusic } from './music.js';
import { animateImageViaFlow, ensureFlowProject, getFlowInfo, pickFlowProfile } from './analyze.js';

function fileReady(file, minBytes = 1) {
  try {
    return fs.statSync(file).size >= minBytes;
  } catch {
    return false;
  }
}

function imagePayload(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return {
    b64: fs.readFileSync(file).toString('base64'),
    mime,
    name: path.basename(file)
  };
}

function flowPrompt(scene, useFlowAudio, characterSpeak = false) {
  const base = String(scene.videoPrompt || scene.imagemPrompt || '').trim();
  const line = String(scene.narracao || '').replace(/"/g, "'").trim();
  if (characterSpeak) {
    return `${base} Vertical 9:16 cinematic animation, one continuous shot. Audio: the on-screen character speaks clearly in Brazilian Portuguese, naturally lip-syncing exactly this line and nothing else: "${line}". The mouth moves naturally only while speaking this line. No narrator voice-over and no other voices.`;
  }
  if (!useFlowAudio) {
    return `${base} Vertical 9:16 cinematic animation, one continuous shot. No dialogue, no singing and no narration; natural ambient sound only.`;
  }
  return `${base} Vertical 9:16 cinematic animation, one continuous shot. Audio: ONLY one consistent adult male Brazilian Portuguese narrator voice-over (off-screen) speaks clearly and naturally, exactly this line and nothing else: "${line}". The on-screen character keeps the mouth completely closed and still for the whole clip (no talking, no singing, no lip-sync, no mouth movement), even while the narrator speaks. No other voices.`;
}

// Diretiva de meio: copiar o meio da referência (2D, pixel art, 3D, musical...),
// nunca cair no fotorealismo por padrão.
function mediumLock(project) {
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
    return 'MEDIUM LOCK: exact same pixel art style as the reference, visible square pixels. NOT photorealistic.';
  }
  if (/\b2d\b|ilustra|cartoon|desenho|flat illustration/.test(text)) {
    return 'MEDIUM LOCK: exact same flat 2D illustration/animation style as the reference, bold outlines, flat colors. NOT photorealistic, NOT real people.';
  }
  if (/\b3d\b|animaç|animaçã|animacao|pixar/.test(text)) {
    return 'MEDIUM LOCK: exact same stylized 3D animation movie style as the reference, soft 3D render, rounded features. NOT photorealistic, NOT real people, no live action.';
  }
  if (/live action|pessoa real|filmado|gravaçãoreal/.test(text)) {
    return 'MEDIUM LOCK: exact same live action / photorealistic medium as the reference.';
  }
  return 'MEDIUM LOCK: match the reference medium exactly (2D, pixel art, 3D animation, live action or musical). Do NOT default to photorealism or real people unless the reference is live action.';
}

// Travas de consistência repetidas em todos os prompts: mesmo personagem e
// mesmo estilo visual do primeiro ao último quadro (o personagem não muda).
function buildLocks(project) {
  const parts = [];
  const chars = (project.script?.personagens || [])
    .map((c) => [c.nome, c.aparenciaFixa || c.aparencia || ''].filter(Boolean).join(': '))
    .filter(Boolean);
  if (chars.length) {
    parts.push(`CHARACTER LOCK (identical in every scene, same face, hair, age and clothes): ${chars.join(' | ')}`);
  }
  const a = project.analysis || {};
  const styleBits = [
    a.estiloVisual,
    a.paleta?.length ? `palette: ${a.paleta.join(', ')}` : '',
    a.iluminacao
  ].filter(Boolean);
  if (styleBits.length) {
    parts.push(`STYLE LOCK (keep this exact visual style in every scene, same trace, textures and lighting): ${styleBits.join('. ')}`);
  }
  if (a.regrasConsistencia?.length) {
    parts.push(`CONSISTENCY RULES: ${a.regrasConsistencia.join('; ')}`);
  }
  parts.push(mediumLock(project));
  // Trava de movimento/objetos: reduz boca mexendo com a narração e objetos sumindo/duplicando.
  const mouthRule = project.voiceMode === 'personagens'
    ? 'The character speaks only the scripted line with natural lip-sync (mouth moves only while speaking); otherwise silent, moving only subtly (blinking, breathing, slight head or body shift). No narrator voice-over.'
    : 'The character stays silent with mouth completely closed and still (no talking, no singing, no lip-sync), moving only subtly (blinking, breathing, slight head or body shift).';
  parts.push(
    'MOTION LOCK: stable framing, only very slow gentle camera movement and one simple continuous action. ' +
    'Every object from the first frame stays present exactly once, in the same position and shape, for the whole clip: nothing appears, disappears, duplicates, melts or morphs. ' +
    mouthRule
  );
  return parts;
}

function withLocks(prompt, locks) {
  return [prompt, ...(locks || [])].filter(Boolean).join(' ');
}

// Reformula um prompt barrado pelos filtros do Veo (MEDO/PERIGO costumam ser
// falso positivo em cenas ilustradas): troca palavras de desastre/violência
// por descrições calmas e reduz a ação ao essencial.
function sanitizeFlowPrompt(scene, useFlowAudio, characterSpeak = false) {
  const replacements = [
    [/\bcollaps\w*/gi, 'fade'],
    [/\bcrumbl\w*/gi, 'shift gently'],
    [/\bearthquake\b/gi, 'low rumble'],
    [/\btremor\b/gi, 'gentle rumble'],
    [/\bdestroy\w*/gi, 'fade'],
    [/\bdebris\b/gi, 'rain drops'],
    [/\bfalling\b/gi, 'moving'],
    [/\bbroken\b/gi, 'worn'],
    [/\bcracked\b/gi, 'lined'],
    [/\bshattered\b/gi, 'marked'],
    [/\bdanger\w*/gi, 'unease'],
    [/\bpanic\w*/gi, 'unease'],
    [/\bterrified\b/gi, 'worried'],
    [/\bscream\w*/gi, 'gasp'],
    [/\bblood\w*/gi, 'shadow'],
    [/\bdeath\b/gi, 'silence'],
    [/\bkill\w*/gi, 'fade'],
    [/\bdesabamento\b/gi, 'barulho estranho'],
    [/\btremor\b/gi, 'som baixo'],
    [/\bperigo\b/gi, 'suspeita'],
    [/\bgrito\b/gi, 'suspiro'],
    [/\bmedo\b/gi, 'inquietação']
  ];
  const apply = (text) => replacements.reduce((acc, [re, val]) => acc.replace(re, val), String(text || ''));
  const calmScene = {
    ...scene,
    videoPrompt: apply(scene.videoPrompt || scene.imagemPrompt || ''),
    narracao: apply(scene.narracao || '')
  };
  return `${flowPrompt(calmScene, useFlowAudio, characterSpeak)} Calm safe indoor atmosphere, gentle motion only, no danger, no disaster, no falling objects. ${characterSpeak ? 'Only the on-screen character speaks this line; no narrator voice-over.' : 'Only the narrator speaks; characters never talk or sing.'}`;
}

function hashOf(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

// Produz o vídeo final a partir do roteiro do projeto.
// - slideshow: imagem + TTS + legenda + zoompan (comportamento anterior)
// - flow: imagem -> animação i2v no Flow/Veo -> áudio do Flow (quando audível) ou TTS -> montagem
// Se uma etapa falhar, uma nova chamada reaproveita imagens/clipes já concluídos.
export async function produceProject(id, {
  animation = undefined,
  flowAudio = undefined,
  voiceMode = undefined,
  flowProjectUrl = '',
  flowMaxCreditsPerClip = 10,
  music = true,
  musicVolume = null,
  resume = true
} = {}) {
  const project = getProject(id);
  const script = project.script;
  if (!script?.cenas?.length) throw new Error('O projeto ainda não tem roteiro');

  const mode = animation === 'flow' || animation === 'slideshow'
    ? animation
    : project.animation === 'flow'
      ? 'flow'
      : 'slideshow';
  const resolvedVoiceMode =
    voiceMode === 'personagens' || voiceMode === 'tts' || voiceMode === 'narrador'
      ? voiceMode
      : flowAudio === undefined
        ? project.voiceMode === 'personagens' || project.voiceMode === 'tts'
          ? project.voiceMode
          : 'narrador'
        : flowAudio === false
          ? 'tts'
          : 'narrador';
  const characterSpeak = resolvedVoiceMode === 'personagens';
  const useFlowAudio = resolvedVoiceMode !== 'tts';
  const effectiveMusicVolume = typeof musicVolume === 'number'
    ? musicVolume
    : mode === 'flow' && useFlowAudio
      ? 0.15
      : 0.32;

  const plat = platformConfig(project.platform);
  const { width, height } = plat;
  const baseScriptHash = hashOf({ script, width, height, styleImages: project.styleImages });
  const scriptHash = hashOf({
    baseScriptHash,
    mode,
    useFlowAudio,
    voiceMode: resolvedVoiceMode,
    width,
    height
  });

  if (
    resume &&
    project.status === 'pronto' &&
    project.output?.scriptHash === scriptHash &&
    fileReady(project.output.finalPath, 10000)
  ) {
    return project;
  }

  const canResumeDir =
    resume &&
    project.output?.dir &&
    project.output?.baseScriptHash === baseScriptHash &&
    fs.existsSync(project.output.dir);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = canResumeDir
    ? project.output.dir
    : path.join(OUTPUT_DIR, `${stamp}-${slugify(script.titulo || project.id)}`);
  fs.mkdirSync(dir, { recursive: true });

  const styleRefs = loadStyleImages(project);
  // Avatares aprovados do projeto entram primeiro: são a referência do personagem em todas as cenas.
  const approvedAvatarRefs = (project.avatars || [])
    .filter((a) => a.approved)
    .map((a) => path.join(PROJECTS_DIR, project.id, a.file))
    .filter((f) => fileReady(f, 5000))
    .map((f) => {
      try {
        return imagePayload(f);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const imageRefs = [...approvedAvatarRefs, ...styleRefs];
  const total = script.cenas.length;

  project.animation = mode;
  project.voiceMode = resolvedVoiceMode;
  project.flowAudio = useFlowAudio;
  project.flowProjectUrl = String(flowProjectUrl || project.flowProjectUrl || '').trim();
  if (!canResumeDir || !Array.isArray(project.flowScenes)) {
    project.flowScenes = Array.from({ length: total }, () => ({}));
  }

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
    baseScriptHash,
    width,
    height,
    aspect: plat.aspect,
    animation: mode,
    flowAudio: useFlowAudio
  };
  setProgress({
    stage: 'inicio',
    percent: 0,
    message: canResumeDir
      ? 'Retomando a produção sem repetir cenas prontas...'
      : mode === 'flow'
        ? 'Preparando a produção animada no Flow...'
        : 'Preparando a produção...'
  });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');

  if (mode === 'flow') {
    const needsNewClip = script.cenas.some((_, i) => {
      const raw = path.join(dir, `flow${String(i + 1).padStart(2, '0')}.mp4`);
      return !fileReady(raw, 10000);
    });

    if (needsNewClip) {
      setProgress({
        stage: 'flow-check',
        percent: 1,
        message: 'Verificando projeto, modelo e créditos do Flow...'
      });
      try {
        const opened = await ensureFlowProject({
          projectUrl: project.flowProjectUrl,
          profileId: project.flowAccountProfile || '',
          accountPath: project.flowAccountPath || ''
        });
        if (opened?.projectUrl && !project.flowProjectUrl) project.flowProjectUrl = opened.projectUrl;
      } catch (e) {
        console.warn(`[flow] abertura automática do projeto falhou (${e.message}); seguindo para a verificação...`);
      }
      // Pool de contas: escolhe o perfil/conta do Chrome com créditos para gerar.
      let flowInfo = null;
      try {
        const picked = await pickFlowProfile({
          aspectRatio: plat.aspect === '16:9' ? '16:9' : '9:16',
          maxCreditsPerClip: flowMaxCreditsPerClip,
          projectUrl: ''
        });
        if (picked) {
          project.flowAccountProfile = picked.profileId || '';
          project.flowAccountPath = picked.info.conta || '';
          if (picked.info.projeto) project.flowProjectUrl = picked.info.projeto;
          flowInfo = picked.info;
        }
      } catch {}
      if (!flowInfo) {
        flowInfo = await getFlowInfo({
          projectUrl: project.flowProjectUrl,
          aspectRatio: plat.aspect === '16:9' ? '16:9' : '9:16',
          maxCreditsPerClip: flowMaxCreditsPerClip,
          profileId: project.flowAccountProfile || '',
          accountPath: project.flowAccountPath || ''
        });
      }
      if (!flowInfo.ok || !flowInfo.projeto) {
        throw new Error(flowInfo.erro || 'Abra um projeto do Flow na aba do Flow e tente novamente.');
      }
      if (!flowInfo.modelo) {
        throw new Error(flowInfo.erro || 'Nenhum modelo i2v do Flow disponível dentro do limite de créditos.');
      }
      project.flowInfo = {
        projeto: flowInfo.projeto,
        creditos: flowInfo.creditos ?? null,
        modelo: flowInfo.modelo,
        checkedAt: new Date().toISOString()
      };
      setProgress({
        stage: 'flow-check',
        percent: 2,
        message: `Flow pronto: ${flowInfo.modelo.nome || flowInfo.modelo.key}` +
          `${flowInfo.modelo.custoMinimo != null ? ` (~${flowInfo.modelo.custoMinimo} créditos/clipe)` : ''}...`
      });
    }
  }

  const locks = buildLocks(project);
  const sceneFiles = [];

  for (let i = 0; i < total; i++) {
    const scene = script.cenas[i];
    const n = String(i + 1).padStart(2, '0');
    const image = path.join(dir, `scene${n}.png`);
    const audio = path.join(dir, `scene${n}.mp3`);
    const subs = path.join(dir, `scene${n}.ass`);
    const clip = path.join(dir, `scene${n}.mp4`);
    const flowRaw = path.join(dir, `flow${n}.mp4`);
    const flowClip = path.join(dir, `scene${n}-flow.mp4`);
    const base = Math.round((i / total) * 100);

    setProgress({
      stage: 'imagem',
      scene: i + 1,
      percent: base,
      message: fileReady(image, 5000)
        ? `Cena ${i + 1}/${total}: imagem já pronta, reaproveitando...`
        : `Cena ${i + 1}/${total}: gerando imagem (${imageRefs.length} referência(s))...`
    });
    if (!fileReady(image, 5000)) {
      const imagePrompt = withLocks(scene.imagemPrompt, locks);
      if (mode === 'flow') {
        try {
          // A imagem da cena anterior entra como referência: o personagem não muda de uma cena para outra.
          const chainRefs = [];
          if (i > 0) {
            const prevImage = path.join(dir, `scene${String(i).padStart(2, '0')}.png`);
            if (fileReady(prevImage, 5000)) {
              try {
                chainRefs.push({ ...imagePayload(prevImage), name: `prev-frame-${i}.png` });
              } catch {}
            }
          }
          const generated = await generateImageViaFlow(imagePrompt, [...imageRefs, ...chainRefs], image, {
            width,
            height,
            projectUrl: project.flowProjectUrl,
            profileId: project.flowAccountProfile || '',
            accountPath: project.flowAccountPath || ''
          });
          project.flowScenes[i] = {
            ...(project.flowScenes[i] || {}),
            firstFrameMediaId: generated.mediaId,
            imageModel: generated.modelo,
            imageSource: 'flow'
          };
          saveProject(project);
        } catch (e) {
          console.warn(`[flow] imagem no Flow falhou (${e.message}); usando Gemini com referências...`);
          await generateImageWithRefs(imagePrompt, imageRefs, image, { width, height, seed: 1000 + i });
        }
      } else {
        await generateImageWithRefs(imagePrompt, imageRefs, image, { width, height, seed: 1000 + i });
      }
    }

    if (mode === 'slideshow') {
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
      continue;
    }

    // ---------- Modo Flow: anima o primeiro quadro ----------
    setProgress({
      stage: 'flow',
      scene: i + 1,
      percent: base + Math.round(15 / total),
      message: fileReady(flowRaw, 10000)
        ? `Cena ${i + 1}/${total}: clipe do Flow já gerado, reaproveitando...`
        : `Cena ${i + 1}/${total}: animando a imagem no Flow/Veo...`
    });

    // Clipe de outro modo de voz é considerado vencido: regenera só esta cena.
    if (project.flowScenes[i]?.voiceMode && project.flowScenes[i].voiceMode !== resolvedVoiceMode) {
      fs.rmSync(flowRaw, { force: true });
      fs.rmSync(flowClip, { force: true });
    }

    if (!fileReady(flowRaw, 10000)) {
      const firstFrameMediaId = project.flowScenes[i]?.firstFrameMediaId || '';
      const tryAnimate = (prompt, { useMediaId = true } = {}) => animateImageViaFlow({
        prompt,
        image: useMediaId && firstFrameMediaId ? null : imagePayload(image),
        imageMediaId: useMediaId ? firstFrameMediaId : '',
        projectUrl: project.flowProjectUrl,
        aspectRatio: plat.aspect === '16:9' ? '16:9' : '9:16',
        maxCreditsPerClip: flowMaxCreditsPerClip,
        profileId: project.flowAccountProfile || '',
        accountPath: project.flowAccountPath || ''
      });

      let animated = null;
      let flowError = null;
      try {
        animated = await tryAnimate(withLocks(flowPrompt(scene, useFlowAudio, characterSpeak), locks));
      } catch (e) {
        flowError = e;
        const msg = String(e.message || '');
        if (/QUOTA|CREDIT|INSUFFICIENT|PER_MODEL/i.test(msg)) {
          // Conta atual sem créditos/cota: troca para a próxima conta da pool e tenta de novo.
          console.warn(`[flow] cena ${i + 1} sem créditos na conta atual (${msg}); buscando outra conta...`);
          try {
            const next = await pickFlowProfile({
              excludeProfile: project.flowAccountProfile || '',
              aspectRatio: plat.aspect === '16:9' ? '16:9' : '9:16',
              maxCreditsPerClip: flowMaxCreditsPerClip,
              projectUrl: ''
            });
            if (next) {
              project.flowAccountProfile = next.profileId || '';
              project.flowAccountPath = next.info.conta || '';
              if (next.info.projeto) project.flowProjectUrl = next.info.projeto;
              saveProject(project);
              animated = await tryAnimate(withLocks(flowPrompt(scene, useFlowAudio, characterSpeak), locks), { useMediaId: false });
            }
          } catch (e2) {
            flowError = e2;
          }
        } else if (/FILTER|PUBLIC_ERROR/i.test(msg)) {
          console.warn(`[flow] cena ${i + 1} barrada pelo filtro (${e.message}); tentando prompt reformulado...`);
          try {
            animated = await tryAnimate(withLocks(sanitizeFlowPrompt(scene, useFlowAudio, characterSpeak), locks));
          } catch (e2) {
            flowError = e2;
          }
        }
      }

      if (!animated) {
        // Degrada só esta cena para slideshow+TTS: a história continua sem abortar o vídeo.
        const fallbackClip = path.join(dir, `scene${n}-fallback.mp4`);
        setProgress({
          stage: 'flow-fallback',
          scene: i + 1,
          percent: base + Math.round(30 / total),
          message: `Cena ${i + 1}/${total}: Flow não gerou (${flowError?.message || 'erro'}); usando slideshow com TTS nesta cena...`
        });
        if (!fileReady(fallbackClip, 10000)) {
          if (!fileReady(audio, 1000) || !fileReady(subs)) {
            await generateVoice(scene.narracao, audio, subs, { width, height });
          }
          await renderScene({ image, audio, subs, out: fallbackClip, index: i, width, height });
        }
        project.flowScenes[i] = {
          ...(project.flowScenes[i] || {}),
          audioSource: 'tts-slideshow',
          flowError: String(flowError?.message || flowError)
        };
        saveProject(project);
        sceneFiles.push(fallbackClip);
        continue;
      }

      if (animated.buffer.length < 10000) throw new Error('O clipe devolvido pelo Flow é pequeno demais.');
      fs.writeFileSync(flowRaw, animated.buffer);
      project.flowScenes[i] = {
        ...(project.flowScenes[i] || {}),
        mediaId: animated.mediaId,
        imageMediaId: animated.imageMediaId,
        modelo: animated.modelo,
        modeloNome: animated.modeloNome,
        custoPrevisto: animated.custoPrevisto,
        custoMedido: animated.custoMedido,
        voiceMode: resolvedVoiceMode,
        generatedAt: new Date().toISOString()
      };
      saveProject(project);
    }

    const media = await probeMedia(flowRaw);
    const meanVolume = media.hasAudio ? await audioMeanVolume(flowRaw) : -Infinity;
    const flowHasAudibleAudio = media.hasAudio && meanVolume > -55;

    setProgress({
      stage: 'flow-audio',
      scene: i + 1,
      percent: base + Math.round(45 / total),
      message: `Cena ${i + 1}/${total}: preparando áudio e legendas do clipe...`
    });

    if (!fileReady(flowClip, 10000)) {
      if (useFlowAudio && flowHasAudibleAudio) {
        const flowSubs = path.join(dir, `scene${n}-flow.ass`);
        if (!fileReady(flowSubs)) {
          buildEstimatedAss(scene.narracao, flowSubs, media.duration, { width, height });
        }
        project.flowScenes[i] = {
          ...(project.flowScenes[i] || {}),
          audioSource: 'flow',
          meanVolume: Number.isFinite(meanVolume) ? Math.round(meanVolume * 10) / 10 : null
        };
        saveProject(project);
        await prepareExternalScene({
          clip: flowRaw,
          subs: flowSubs,
          out: flowClip,
          width,
          height,
          targetDuration: media.duration,
          audioSource: 'clip'
        });
      } else {
        if (!fileReady(audio, 1000) || !fileReady(subs)) {
          await generateVoice(scene.narracao, audio, subs, { width, height });
        }
        project.flowScenes[i] = {
          ...(project.flowScenes[i] || {}),
          audioSource: 'tts',
          flowAudioPresent: flowHasAudibleAudio,
          meanVolume: Number.isFinite(meanVolume) ? Math.round(meanVolume * 10) / 10 : null
        };
        saveProject(project);
        await prepareExternalScene({
          clip: flowRaw,
          audio,
          subs,
          out: flowClip,
          width,
          height,
          audioSource: 'external'
        });
      }
    }

    sceneFiles.push(flowClip);
  }

  setProgress({ stage: 'concat', percent: 96, message: 'Juntando as cenas para montar a história...' });
  const silent = path.join(dir, mode === 'flow' ? 'video-sem-musica-flow.mp4' : 'video-sem-musica.mp4');
  await concatScenes(sceneFiles, silent, { reencode: mode === 'flow' });

  let finalPath;
  if (music) {
    setProgress({ stage: 'trilha', percent: 98, message: 'Gerando trilha e mixando...' });
    const duration = await probeDuration(silent);
    const track = path.join(dir, mode === 'flow' ? 'trilha-flow.mp3' : 'trilha.mp3');
    await generateDarkMusic(track, duration);
    finalPath = path.join(dir, mode === 'flow' ? 'video-flow.mp4' : 'video.mp4');
    await addMusic(silent, track, finalPath, { volume: effectiveMusicVolume });
    fs.rmSync(silent, { force: true });
  } else {
    finalPath = path.join(dir, mode === 'flow' ? 'video-flow.mp4' : 'video.mp4');
    fs.rmSync(finalPath, { force: true });
    fs.renameSync(silent, finalPath);
  }

  const measuredCredits = (project.flowScenes || []).reduce(
    (sum, s) => sum + (Number.isFinite(s?.custoMedido) ? s.custoMedido : 0),
    0
  );

  project.output = {
    dir,
    scriptHash,
    baseScriptHash,
    finalPath,
    file: path.basename(finalPath),
    width,
    height,
    aspect: plat.aspect,
    animation: mode,
    flowAudio: useFlowAudio,
    ...(mode === 'flow' ? { flowCreditsMeasured: measuredCredits } : {})
  };
  project.status = 'pronto';
  setProgress({ stage: 'pronto', percent: 100, message: 'Vídeo pronto!' });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');

  return project;
}
