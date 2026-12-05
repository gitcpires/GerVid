import { TEXT } from './config.js';
import { retry } from './util.js';

function buildPrompt({ topic, scenes, language, style, reference }) {
  return [
    `Você é o roteirista de um canal dark do YouTube (narrativa de mistério e suspense em ${language}).`,
    `Crie um roteiro ORIGINAL sobre: ${topic}`,
    reference ? `Use como inspiração apenas a ESTRUTURA (nunca copie a história): ${reference}` : '',
    `Estilo: ${style || 'cinematográfico sombrio, mistério, tensão crescente, atmosfera pesada'}`,
    'Fórmula: comece com algo absurdo/curioso incluindo ano, lugar e hora; mostre o problema crescendo; termine com uma virada.',
    'Regras:',
    `- Exatamente ${scenes} cenas.`,
    '- Cada cena: narração de 1 a 3 frases (20 a 45 palavras), pronta para ser narrada em voz alta.',
    '- Cada cena precisa de um imagePrompt em INGLÊS, cinematográfico, coerente com a narração e mantendo o mesmo personagem/ambiente quando fizer sentido.',
    '- Não use markdown. Responda SOMENTE com JSON válido no formato:',
    '{"title":"...","description":"...","tags":["..."],"scenes":[{"narration":"...","imagePrompt":"..."}]}'
  ].filter(Boolean).join('\n');
}

async function callGemini(prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${TEXT.geminiModel}:generateContent?key=${TEXT.geminiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    signal: AbortSignal.timeout(180000)
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text) throw new Error('Gemini retornou resposta vazia');
  return text;
}

async function callPollinations(prompt) {
  const url = `https://text.pollinations.ai/${encodeURIComponent(prompt)}?model=openai`;
  const res = await fetch(url, { signal: AbortSignal.timeout(240000) });
  if (!res.ok) throw new Error(`Pollinations HTTP ${res.status}`);
  const text = await res.text();
  if (!text || text.length < 20) throw new Error('Pollinations retornou resposta vazia');
  return text;
}

function parseJson(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Resposta sem JSON');
  const json = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(json.scenes) || !json.scenes.length) throw new Error('JSON sem cenas');
  json.scenes = json.scenes.map((s) => ({
    narration: String(s.narration || '').trim(),
    imagePrompt: String(s.imagePrompt || '').trim()
  })).filter((s) => s.narration && s.imagePrompt);
  if (!json.scenes.length) throw new Error('Nenhuma cena válida no JSON');
  return json;
}

export async function generateScript(opts) {
  const prompt = buildPrompt(opts);
  const raw = await retry(
    () => (TEXT.geminiKey ? callGemini(prompt) : callPollinations(prompt)),
    { label: 'roteiro', attempts: 3 }
  );
  return parseJson(raw);
}
