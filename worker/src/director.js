import fs from 'node:fs';
import path from 'node:path';
import { PROJECTS_DIR } from './config.js';
import { askGeminiBest } from './analyze.js';

// Diretor: analisa a referência + imagens de estilo, propõe ideias e aprofunda o roteiro.
// Preferência: API gratuita do Gemini executada pelo worker local (chave só no .env).
// Fallback: Gemini na aba do Chrome pela extensão.

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function projectDir(id) {
  return path.join(PROJECTS_DIR, id);
}

function projectFile(id) {
  return path.join(projectDir(id), 'project.json');
}

function readProject(id) {
  const file = projectFile(id);
  if (!fs.existsSync(file)) throw new Error('Projeto não encontrado');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeProject(project) {
  ensureDir(projectDir(project.id));
  fs.writeFileSync(projectFile(project.id), JSON.stringify(project, null, 2), 'utf8');
  return project;
}

function extractJson(text) {
  if (!text) return null;
  const raw = String(text);
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const slice = raw.slice(start, end + 1);

  const attempts = [
    slice,
    slice.replace(/```json|```/g, '').trim(),
    // Gemini às vezes cola um campo extra sem a vírgula anterior
    slice.replace(/("\s*)("fingerprint"\s*:)/g, '$1,$2'),
    // vírgula faltando entre um valor e a próxima chave
    slice.replace(/(["\]\d])\s*("[\w-]+"\s*:)/g, '$1,$2'),
    // vírgula sobrando antes de fechar
    slice.replace(/,\s*([}\]])/g, '$1'),
    // objetos colados
    slice.replace(/}\s*{/g, '},{')
  ];

  for (const candidate of attempts) {
    try {
      return JSON.parse(candidate);
    } catch {
      // tenta a próxima variação
    }
  }
  return null;
}

// ---- Parser tolerante de texto rotulado (o Gemini erra JSON com frequência) ----
function cleanText(t) {
  return String(t || '')
    .replace(/```[a-zA-Z]*\s*/g, '')
    .replace(/```/g, '')
    .replace(/\r/g, '');
}

function deaccent(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

function splitSections(text, headerRegex) {
  const parts = cleanText(text).split(headerRegex);
  const out = [];
  for (let i = 1; i < parts.length; i += 2) {
    out.push({ n: parts[i], body: parts[i + 1] || '' });
  }
  return out;
}

// Lê linhas "CHAVE: valor" e junta as continuações na chave atual.
function parseFields(body, names) {
  const wanted = names.map(deaccent);
  const map = {};
  let current = null;
  for (const rawLine of String(body).split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^([A-Za-zÀ-ÿ_ ]{2,22})\s*:\s*(.*)$/);
    const key = m ? deaccent(m[1]) : '';
    if (m && wanted.includes(key)) {
      current = key;
      map[current] = (map[current] ? map[current] + ' ' : '') + m[2].trim();
    } else if (current) {
      map[current] = (map[current] ? map[current] + ' ' : '') + line;
    }
  }
  return map;
}

export function parseIdeas(text) {
  const sections = splitSections(text, /(?:^|\n)\s*(?:IDEIA|IDEA)\s*(\d+)\s*[:.\-]?\s*/i);
  const ideas = [];
  for (const s of sections) {
    const f = parseFields(s.body, ['TITULO', 'GANCHO', 'PREMISSA', 'FECHAMENTO', 'DESFECHO', 'VIRADA']);
    if (!f.TITULO && !f.GANCHO && !f.PREMISSA) continue;
    ideas.push({
      titulo: f.TITULO || '',
      gancho: f.GANCHO || '',
      premissa: f.PREMISSA || '',
      virada: f.FECHAMENTO || f.DESFECHO || f.VIRADA || ''
    });
  }
  return ideas;
}

export function parseScript(text, fallbackTitle) {
  const clean = cleanText(text);
  const firstScene = clean.search(/(?:^|\n)\s*CENA\s*1\b/i);
  const header = firstScene >= 0 ? clean.slice(0, firstScene) : clean;
  const scenesPart = firstScene >= 0 ? clean.slice(firstScene) : '';

  const hf = parseFields(header, ['TITULO', 'DESCRICAO', 'TAGS', 'PERSONAGEM']);

  const personagens = [];
  for (const line of header.split('\n')) {
    const m = line.match(/^\s*PERSONAGEM\s*:\s*(.+)$/i);
    if (!m) continue;
    const val = m[1].trim();
    const sep = val.includes('|') ? '|' : val.includes(' - ') ? ' - ' : null;
    if (sep) {
      const idx = val.indexOf(sep);
      personagens.push({
        nome: val.slice(0, idx).trim(),
        aparenciaFixa: val.slice(idx + sep.length).trim()
      });
    } else {
      personagens.push({ nome: val, aparenciaFixa: '' });
    }
  }

  const sections = splitSections(scenesPart, /(?:^|\n)\s*CENA\s*(\d+)\s*[:.\-]?\s*/i);
  const cenas = [];
  for (const s of sections) {
    const f = parseFields(s.body, ['NARRACAO', 'IMAGEM', 'VIDEO']);
    if (!f.NARRACAO && !f.IMAGEM) continue;
    cenas.push({
      narracao: f.NARRACAO || '',
      imagemPrompt: f.IMAGEM || '',
      videoPrompt: f.VIDEO || ''
    });
  }

  return {
    titulo: hf.TITULO || fallbackTitle || '',
    descricao: hf.DESCRICAO || '',
    tags: (hf.TAGS || '')
      .split(/[,;]/)
      .map((t) => t.trim())
      .filter(Boolean),
    personagens,
    cenas
  };
}

function newId() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${rand}`;
}

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};

// Cria o projeto, salva as imagens de estilo (até 6) e devolve o registro.
export function createProject({
  platform = 'tiktok',
  duration = 60,
  link = '',
  images = [],
  animation = 'slideshow',
  flowAudio = true,
  voiceMode = undefined,
  flowProjectUrl = '',
  referenceNote = ''
}) {
  const id = newId();
  const dir = ensureDir(projectDir(id));
  const styleDir = ensureDir(path.join(dir, 'style'));

  const saved = [];
  for (let i = 0; i < Math.min(images.length, 6); i++) {
    const img = images[i];
    if (!img?.b64) continue;
    const ext = EXT_BY_MIME[img.mime] || 'jpg';
    const name = `${String(i + 1).padStart(2, '0')}.${ext}`;
    fs.writeFileSync(path.join(styleDir, name), Buffer.from(img.b64, 'base64'));
    saved.push(`style/${name}`);
  }

  const resolvedVoiceMode =
    voiceMode === 'personagens' || voiceMode === 'tts' || voiceMode === 'narrador'
      ? voiceMode
      : flowAudio === false
        ? 'tts'
        : 'narrador';

  const project = {
    id,
    createdAt: new Date().toISOString(),
    platform,
    duration: Number(duration) || 60,
    link: String(link || '').trim(),
    animation: animation === 'flow' ? 'flow' : 'slideshow',
    voiceMode: resolvedVoiceMode,
    flowAudio: resolvedVoiceMode !== 'tts',
    flowProjectUrl: String(flowProjectUrl || '').trim(),
    referenceNote: String(referenceNote || '').trim().slice(0, 500),
    styleImages: saved,
    status: 'novo',
    analysis: null,
    ideas: [],
    chosenIdea: null,
    script: null,
    error: null
  };
  return writeProject(project);
}

export function getProject(id) {
  return readProject(id);
}

export function saveProject(project) {
  return writeProject(project);
}

// Marca um erro no projeto (usado pela API quando uma etapa assíncrona falha).
export function markProjectError(id, message) {
  try {
    const project = readProject(id);
    project.status = 'erro';
    project.error = String(message || 'erro desconhecido');
    writeProject(project);
  } catch {
    // projeto pode ter sido removido
  }
}

export function listProjects() {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  return fs
    .readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      try {
        const p = readProject(d.name);
        return {
          id: p.id,
          createdAt: p.createdAt,
          platform: p.platform,
          duration: p.duration,
          status: p.status,
          link: p.link,
          title: p.script?.titulo || p.ideas?.[p.chosenIdea]?.titulo || '',
          tabClosed: Boolean(p.tabClosed)
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function loadStyleImages(project) {
  return project.styleImages.map((rel, i) => {
    const abs = path.join(projectDir(project.id), rel);
    const buf = fs.readFileSync(abs);
    const ext = path.extname(abs).slice(1).toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { b64: buf.toString('base64'), mime, name: `estilo-${i + 1}.${ext}` };
  });
}

// A análise também usa texto rotulado: respostas JSON longas eram cortadas pelo Gemini.
export function parseAnalysis(text) {
  const clean = cleanText(text);
  const f = parseFields(clean, [
    'ESTILO',
    'PALETA',
    'ILUMINACAO',
    'PERSONAGEM',
    'CENARIO',
    'TOM',
    'RITMO',
    'GANCHO',
    'CONSISTENCIA',
    'EVITAR'
  ]);

  const personagens = [];
  for (const line of clean.split('\n')) {
    const m = line.match(/^\s*PERSONAGEM\s*:\s*(.+)$/i);
    if (!m) continue;
    const parts = m[1].split('|').map((p) => p.trim());
    personagens.push({
      nome: parts[0] || '',
      aparencia: parts[1] || parts[0] || '',
      roupa: parts[2] || '',
      caracteristicasFixas: parts.slice(3).join(' | ') || parts[1] || ''
    });
  }

  // A captura da aba às vezes devolve o próprio modelo do prompt ("ESTILO: textura...").
  // Isso é placeholder, não análise: descarta para não envenenar ideias/travas de estilo.
  const isPlaceholder = (value) => {
    const t = deaccent(String(value || ''))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    return (
      !t ||
      t.includes('textura traco realismo') ||
      t === 'ate 2 frases' ||
      t === 'uma frase' ||
      t.includes('como prender nos primeiros 2 segundos') ||
      t.includes('o que nao copiar do video original')
    );
  };
  const realPersonagens = personagens.filter((p) => {
    const nome = deaccent(p.nome).toLowerCase();
    const aparencia = deaccent(p.aparencia).toLowerCase();
    return nome && nome !== 'nome' && aparencia !== 'aparencia';
  });
  const estiloOk = !isPlaceholder(f.ESTILO);
  const cenarioOk = !isPlaceholder(f.CENARIO);

  if ((!estiloOk && !cenarioOk && !realPersonagens.length) || (!f.ESTILO && !f.CENARIO && !personagens.length)) return null;
  return {
    estiloVisual: estiloOk ? f.ESTILO || '' : '',
    paleta: (f.PALETA || '')
      .split(/[,;]/)
      .map((p) => p.trim())
      .filter((p) => p && !/^cor \d+$/i.test(p)),
    iluminacao: isPlaceholder(f.ILUMINACAO) ? '' : f.ILUMINACAO || '',
    personagens: realPersonagens,
    cenario: cenarioOk ? f.CENARIO || '' : '',
    tom: isPlaceholder(f.TOM) ? '' : f.TOM || '',
    ritmo: isPlaceholder(f.RITMO) ? '' : f.RITMO || '',
    gancho: isPlaceholder(f.GANCHO) ? '' : f.GANCHO || '',
    regrasConsistencia: (f.CONSISTENCIA || '')
      .split(';')
      .map((r) => r.trim())
      .filter((r) => r && !/^regra \d+$/i.test(r)),
    evitar: isPlaceholder(f.EVITAR) ? '' : f.EVITAR || ''
  };
}

// Resumo compacto da análise: evita prompts gigantes e respostas lentas.
function analysisSummary(a) {
  if (!a) return '';
  return [
    `Estilo visual: ${a.estiloVisual || ''}`,
    `Paleta: ${(a.paleta || []).join(', ')}`,
    `Iluminação: ${a.iluminacao || ''}`,
    `Personagens: ${(a.personagens || [])
      .map((p) => `${p.nome} (${p.aparencia}; roupa: ${p.roupa}; fixo: ${p.caracteristicasFixas})`)
      .join(' | ')}`,
    `Cenário: ${a.cenario || ''}`,
    `Tom: ${a.tom || ''}`,
    `Ritmo: ${a.ritmo || ''}`,
    `Gancho: ${a.gancho || ''}`,
    `Regras de consistência: ${(a.regrasConsistencia || []).join('; ')}`,
    `Evitar: ${a.evitar || ''}`
  ].join('\n');
}

// Analisa o vídeo de referência + as imagens de estilo enviadas.
export async function analyzeProject(id) {
  const project = readProject(id);
  if (!project.link && !project.styleImages.length) {
    throw new Error('Envie um link de referência e/ou imagens de estilo');
  }

  const basePrompt = [
    'Você é um diretor de vídeos virais para TikTok e YouTube.',
    project.link ? 'Analise o vídeo público de referência anexado nesta mensagem.' : '',
    project.link ? `Link da referência: ${project.link}` : '',
    project.referenceNote
      ? `Título/contexto conhecidos da referência (use como contexto do tema; se conseguir abrir o link, priorize o vídeo): ${project.referenceNote}`
      : '',
    project.styleImages.length
      ? 'As imagens anexadas definem o ESTILO VISUAL que o vídeo deve ter: personagens, cenário, paleta, textura e iluminação. Descreva-as com precisão para que o estilo possa ser reproduzido em novas cenas.'
      : 'Não há imagens de estilo; deduza o visual a partir da referência.',
    `O vídeo final terá ${project.duration} segundos, formato vertical 9:16, narração em português do Brasil.`,
    'Extraia o que for necessário para reproduzir o estilo SEM copiar a história original.',
    'Seja preciso e conciso. A resposta completa deve ter no máximo 1800 caracteres.',
    'NÃO use JSON e NÃO use markdown. Responda APENAS neste formato:',
    'ESTILO: textura, traço, realismo e câmera em até 3 frases',
    'PALETA: cor 1, cor 2, cor 3, cor 4',
    'ILUMINACAO: até 2 frases',
    'PERSONAGEM: Nome | aparência | roupa | características que nunca mudam',
    'CENARIO: até 2 frases',
    'TOM: uma frase',
    'RITMO: uma frase',
    'GANCHO: como prender nos primeiros 2 segundos',
    'CONSISTENCIA: regra 1; regra 2; regra 3',
    'EVITAR: o que não copiar do vídeo original',
    'Se houver mais de um personagem, repita a linha PERSONAGEM. Não escreva nada antes de ESTILO nem depois de EVITAR.'
  ]
    .filter(Boolean)
    .join('\n');

  const images = project.styleImages.length ? loadStyleImages(project) : [];
  let answer = '';
  let parsed = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
    const prompt =
      attempt === 0
        ? basePrompt
        : `${basePrompt}\n\nIMPORTANTE: a resposta anterior veio incompleta. Repita somente o formato acima, ainda mais curto.`;
    answer = await askGeminiBest(prompt, {
      link: project.link,
      images,
      timeoutSec: 600,
      maxOutputTokens: 4096
    });
    parsed = parseAnalysis(answer) || extractJson(answer);
    const usable =
      parsed &&
      ((parsed.estiloVisual && parsed.estiloVisual.length > 25) ||
        (parsed.cenario && parsed.cenario.length > 20)) &&
      (parsed.cenario || parsed.personagens?.length);
    if (!usable) parsed = null;
  }

  if (!parsed) {
    project.status = 'erro';
    project.error = 'O Gemini não devolveu uma análise legível. Tente novamente.';
    project.analysisRaw = String(answer || '').slice(0, 8000);
    writeProject(project);
    throw new Error(project.error);
  }

  project.analysis = parsed;
  project.analysisRaw = String(answer || '').slice(0, 8000);
  project.status = 'analisado';
  project.error = null;
  writeProject(project);
  return project;
}

function recreationLines(recreate, previousIdeas, round, angle) {
  if (!recreate) return [`Ângulo de variação desta rodada: ${angle}.`];
  const lines = [
    `RODADA ${round} — RECRIAR IDEIAS: o usuário não gostou das ideias anteriores. Gere 3 ideias TOTALMENTE NOVAS, com este ângulo de variação: ${angle}.`
  ];
  if (previousIdeas.length) {
    lines.push('É PROIBIDO repetir título, premissa, cenário, ação central ou fechamento destas ideias anteriores:');
    previousIdeas.forEach((it, i) => {
      lines.push(`${i + 1}. "${it.titulo || ''}" — ${it.premissa || ''}`);
    });
    lines.push('Se uma ideia nova lembrar qualquer uma acima, descarte e invente outra bem diferente.');
  }
  return lines;
}

// Propõe 3 ideias originais de vídeo a partir da análise.
export async function suggestIdeas(id, options = {}) {
  const project = readProject(id);
  if (!project.analysis) throw new Error('Analise a referência antes de pedir ideias');

  const recreate = options.recreate === true;
  const previousIdeas = Array.isArray(project.ideas) ? project.ideas : [];
  const round = (Number(project.ideasRound) || 0) + 1;
  const angles = [
    'mude o cenário principal e a ação central em relação às ideias anteriores',
    'comece por um desafio/brincadeira com regra simples e payoff visual',
    'use construção/cooperação entre os personagens como motor da história',
    'use um número musical/coreografia ou transformação visual como clímax',
    'use uma corrida ou uma tarefa com tentativas cada vez maiores e mais engraçadas',
    'coloque os personagens cuidando de um bicho/objeto do cenário com imprevistos'
  ];
  const angle = angles[Math.floor(Math.random() * angles.length)];
  const recreateLines = recreationLines(recreate, previousIdeas, round, angle);

  const prompt = [
    ...recreateLines,
    'Você é um roteirista de vídeos virais para TikTok.',
    `Com base nesta análise de estilo e referência, proponha EXATAMENTE 3 ideias ORIGINAIS de vídeo de ${project.duration} segundos para TikTok (9:16, narração em português do Brasil).`,
    'As histórias devem ser novas (não copie a do vídeo de referência nem os beats dela), mas seguir FIELMENTE o gênero, o tom, o ritmo, o universo visual e o MESMO formato de gancho da análise (o que a referência for: infantil, musical, humor, suspense etc.).',
    'NÃO force mistério/terror/segredo se a referência não for desse estilo; evite as palavras mistério/escondido/segredo nos títulos salvo se o tom da referência for suspense.',
    'As 3 ideias devem ser BEM DIFERENTES entre si: cenários diferentes, ações centrais diferentes e fechamentos diferentes. NÃO repita o mesmo esqueleto nas três (por exemplo, "objeto que se mexe sozinho -> perseguição -> revelação surpresa"). Varie os mecanismos: brincadeira/desafio com regra, construção, corrida/cooperação, número musical/coreografia, transformação visual, cuidado/brincadeira com bicho — o que combinar com o universo da referência.',
    'Cada PREMISSA deve mostrar uma ação visual concreta em 3 passos (tentativa, tentativa maior ou mais engraçada, payoff), usando objetos e cores do cenário da análise, no ritmo dela.',
    'As pessoas/bichinhos das ideias devem ser DIFERENTES dos do vídeo de referência (outra aparência e roupas); copie só o papel na história e o estilo.',
    'Cada GANCHO deve copiar o FORMATO do gancho da análise (ex.: close expressivo + movimento imediato + cores vibrantes) com assunto novo, forte nos primeiros 2 segundos.',
    'Análise:',
    analysisSummary(project.analysis),
    'NÃO use JSON e NÃO use markdown. Responda APENAS no formato abaixo, com os 3 blocos (IDEIA 1, IDEIA 2, IDEIA 3):',
    'IDEIA 1',
    'TITULO: (máximo 10 palavras)',
    'GANCHO: (uma frase de efeito para os 2 primeiros segundos)',
    'PREMISSA: (2 a 3 frases contando a história)',
    'FECHAMENTO: (fechamento no tom da referência: punchline de humor, descoberta infantil, número musical, payoff de suspense...)',
    '',
    'IDEIA 2',
    'TITULO: ...',
    'GANCHO: ...',
    'PREMISSA: ...',
    'FECHAMENTO: ...',
    '',
    'IDEIA 3',
    'TITULO: ...',
    'GANCHO: ...',
    'PREMISSA: ...',
    'FECHAMENTO: ...',
    '',
    'Não escreva nada antes de "IDEIA 1" nem depois do último FECHAMENTO.'
  ].join('\n');

  const answer = await askGeminiBest(prompt, { timeoutSec: 600, maxOutputTokens: 8192 });
  project.ideasRaw = String(answer || '').slice(0, 6000);

  let ideas = parseIdeas(answer);
  if (ideas.length < 1) {
    const parsed = extractJson(answer);
    if (Array.isArray(parsed?.ideas)) ideas = parsed.ideas;
  }
  ideas = ideas
    .filter((it) => it && (it.titulo || it.premissa))
    .slice(0, 3)
    .map((it) => ({
      titulo: String(it.titulo || '').trim(),
      gancho: String(it.gancho || '').trim(),
      premissa: String(it.premissa || '').trim(),
      virada: String(it.virada || '').trim()
    }));

  if (ideas.length < 1) {
    project.status = 'erro';
    project.error = 'O Gemini não devolveu ideias válidas';
    writeProject(project);
    throw new Error(project.error);
  }
  project.ideas = ideas;
  project.ideasRound = round;
  if (recreate) {
    // Ideias novas invalidam a escolha e o roteiro gerados a partir das antigas.
    project.chosenIdea = null;
    project.script = null;
  }
  project.status = 'ideias';
  project.error = null;
  writeProject(project);
  return project;
}

// Aprofunda a ideia escolhida em roteiro cena a cena (com prompts de imagem e de vídeo).
export async function expandIdea(id, index) {
  const project = readProject(id);
  const idea = project.ideas[Number(index)];
  if (!idea) throw new Error('Ideia inválida');

  const useFlow = project.animation === 'flow';
  const sceneCount = useFlow
    ? Math.max(3, Math.ceil(project.duration / 8))
    : Math.max(4, Math.round(project.duration / 5));
  const words = Math.round(project.duration * (useFlow ? 2.8 : 2.4));
  const wordsPerScene = useFlow ? '18 a 24 palavras' : '10 a 18 palavras';
  const sceneSeconds = useFlow ? '8 segundos' : '4 a 6 segundos';
  const videoSeconds = useFlow ? '8 segundos' : '5 segundos';
  const voiceRule = project.voiceMode === 'personagens'
    ? '- NARRACAO: escreva a FALA do personagem em cena, em primeira pessoa, como ele diria falando (nunca narração em terceira pessoa).'
    : '- NARRACAO: escreva como narração em off do narrador (terceira pessoa quando couber), nunca como fala do personagem.';
  const motionRule = project.voiceMode === 'personagens'
    ? '- Nos prompts VIDEO, descreva UMA ação simples e contínua, com enquadramento estável e câmera muito lenta; o personagem FALA a sua fala com lip-sync natural (boca se move só ao falar), sem narrador em off, e cada objeto do primeiro quadro permanece exatamente igual durante toda a cena.'
    : '- Nos prompts VIDEO, descreva UMA ação simples e contínua, com enquadramento estável e câmera muito lenta; o personagem fica de boca fechada e em silêncio o tempo todo (quem fala é só o narrador em off, sem dublagem/labial), e cada objeto do primeiro quadro permanece exatamente igual durante toda a cena.';

  const basePrompt = [
    'Você é um diretor de vídeos virais para TikTok.',
    `Aprofunde esta ideia em um roteiro completo de ${project.duration} segundos (${sceneCount} cenas de ${sceneSeconds}).`,
    `Ideia escolhida: ${JSON.stringify(idea)}`,
    'Análise de estilo (use como regra fixa):',
    analysisSummary(project.analysis),
    'Regras:',
    `- Exatamente ${sceneCount} cenas.`,
    `- Narração total de aproximadamente ${words} palavras (${wordsPerScene} por cena), em português do Brasil, no MESMO tom e gênero da análise (nunca force mistério/terror se a referência for humor, musical, infantil etc.).`,
    voiceRule,
    '- Mantenha EXATAMENTE o mesmo personagem (aparência, roupa, idade) e o mesmo cenário em todas as cenas.',
    '- Repita EXATAMENTE a mesma descrição física completa do personagem em TODOS os prompts IMAGEM e VIDEO (mesmo rosto, cabelo, roupa e idade, palavra por palavra) para o personagem NÃO mudar entre cenas.',
    '- O PERSONAGEM do roteiro deve ser uma pessoa ficcional NOVA, claramente DIFERENTE da pessoa do vídeo de referência (rosto, penteado/cor do cabelo, roupas e cores diferentes); copie apenas o papel na história e o estilo visual, nunca a identidade ou a aparência da pessoa original.',
    '- Repita os mesmos descritores de estilo visual (traço, paleta e iluminação da análise) em todos os prompts IMAGEM.',
    '- Nos prompts IMAGEM, enumere os objetos com contagem e posição definidas (um rádio sobre a mesa, duas cadeiras à esquerda...), para nenhum objeto sumir ou duplicar entre as cenas.',
    motionRule,
    '- Se a referência tiver estilo musical, inclua elementos visuais de musical nas descrições (coreografia, figurino de palco, expressão), mas a voz segue o modo escolhido (narrador em off ou falas dos personagens).',
    '- IMAGEM é o prompt do primeiro quadro, em INGLÊS, cinematográfico e coerente com o estilo.',
    `- VIDEO é o prompt do movimento de câmera e da ação, em INGLÊS, para animar esse primeiro quadro em ${videoSeconds} no Veo/Flow. Descreva uma ação contínua, sem cortes.`,
    '- A história precisa de gancho nos primeiros 2 segundos NO ESTILO do gancho da análise, desenvolvimento no ritmo dela e fechamento/payoff no tom dela (não force virada de mistério se o tom for infantil, humor ou musical).',
    'NÃO use JSON e NÃO use markdown. Responda APENAS no formato abaixo:',
    'TITULO: ...',
    'DESCRICAO: ...',
    'TAGS: tag1, tag2, tag3',
    'PERSONAGEM: Nome | aparência física fixa completa (idade, rosto, cabelo, roupa)',
    '',
    'CENA 1',
    'NARRACAO: ...',
    'IMAGEM: ...',
    'VIDEO: ...',
    '',
    'CENA 2',
    'NARRACAO: ...',
    'IMAGEM: ...',
    'VIDEO: ...',
    '',
    `(siga até CENA ${sceneCount})`,
    'Não escreva nada fora desse formato.'
  ].join('\n');

  // Se a resposta vier cortada (ex.: só "TITULO:"), tenta de novo uma vez.
  let answer = '';
  let script = null;
  for (let attempt = 0; attempt < 2 && !script?.cenas?.length; attempt++) {
    const promptNow = attempt === 0
      ? basePrompt
      : `${basePrompt}\n\nIMPORTANTE: a resposta anterior veio cortada/incompleta. Responda SOMENTE no formato acima, completo até a última cena.`;
    answer = await askGeminiBest(promptNow, { timeoutSec: 600, maxOutputTokens: 8192 });
    project.scriptRaw = String(answer || '').slice(0, 12000);

    script = parseScript(answer, idea.titulo);
    if (!script?.cenas?.length) {
      const parsed = extractJson(answer);
      if (Array.isArray(parsed?.cenas) && parsed.cenas.length) {
        script = {
          titulo: String(parsed.titulo || idea.titulo || '').trim(),
          descricao: String(parsed.descricao || '').trim(),
          tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
          personagens: Array.isArray(parsed.personagens) ? parsed.personagens : [],
          cenas: parsed.cenas.map((c) => ({
            narracao: String(c.narracao || '').trim(),
            imagemPrompt: String(c.imagemPrompt || '').trim(),
            videoPrompt: String(c.videoPrompt || '').trim()
          }))
        };
      }
    }
  }

  if (!script?.cenas?.length) {
    project.status = 'erro';
    project.error = 'O Gemini não devolveu um roteiro válido';
    writeProject(project);
    throw new Error(project.error);
  }

  project.script = {
    titulo: script.titulo || idea.titulo,
    descricao: script.descricao,
    tags: script.tags,
    personagens: script.personagens,
    cenas: script.cenas
  };
  project.chosenIdea = Number(index);
  project.status = 'expandido';
  project.error = null;
  writeProject(project);
  return project;
}
