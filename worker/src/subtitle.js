import fs from 'node:fs';

// Gera legenda ASS com efeito karaokê: cada palavra fica amarela conforme é falada.

const MAX_WORDS_PER_LINE = 3;
const MAX_CHARS_PER_LINE = 18;
const MAX_GAP_BREAK = 0.7;

function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function esc(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, ' ');
}

function groupWords(words) {
  const lines = [];
  let current = [];
  let chars = 0;

  for (const w of words) {
    const prev = current[current.length - 1];
    const gap = prev ? w.start - prev.end : 0;
    const tooMany = current.length >= MAX_WORDS_PER_LINE;
    const tooLong = chars + w.text.length + 1 > MAX_CHARS_PER_LINE;
    const longGap = prev && gap > MAX_GAP_BREAK;

    if (current.length && (tooMany || tooLong || longGap)) {
      lines.push(current);
      current = [];
      chars = 0;
    }
    current.push(w);
    chars += w.text.length + 1;
  }
  if (current.length) lines.push(current);
  return lines;
}

// Legenda estimada para clipes que já trazem a fala (ex.: áudio gerado pelo Flow).
// Distribui as palavras pela duração do clipe, proporcionalmente ao tamanho de cada uma.
export function buildEstimatedAss(text, assPath, duration, dims = {}) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const safeDuration = Math.max(0.5, Number(duration) || 0.5);
  const weights = words.map((w) => Math.max(2, w.length + 1));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
  let cursor = 0;
  const timed = words.map((word, i) => {
    const dur = (weights[i] / totalWeight) * safeDuration;
    const item = { text: word, start: cursor, end: Math.min(safeDuration, cursor + dur) };
    cursor += dur;
    return item;
  });
  buildKaraokeAss(timed, assPath, dims);
}

export function buildKaraokeAss(words, assPath, { width = 1920, height = 1080, fontSize, marginV, outline } = {}) {
  const vertical = height > width;
  const font = fontSize || (vertical ? Math.round(height * 0.042) : 58);
  const mv = marginV != null ? marginV : vertical ? Math.round(height * 0.17) : 90;
  const out = outline != null ? outline : vertical ? 6 : 4;
  const sideMargin = Math.round(width * 0.06);

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Karaoke,Arial Black,${font},&H0000FFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,1,0,1,${out},2,2,${sideMargin},${sideMargin},${mv},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = groupWords(words);
  const events = lines.map((line, i) => {
    const start = line[0].start;
    const lastEnd = line[line.length - 1].end + 0.25;
    const nextStart = i + 1 < lines.length ? lines[i + 1][0].start : Infinity;
    const end = Math.min(lastEnd, nextStart - 0.03);

    let text = '';
    let cursor = start;
    for (const w of line) {
      const gap = w.start - cursor;
      if (gap > 0.03) text += `{\\k${Math.round(gap * 100)}}`;
      const dur = Math.max(0.05, w.end - w.start);
      text += `{\\kf${Math.round(dur * 100)}}${esc(w.text)} `;
      cursor = w.end;
    }

    return `Dialogue: 0,${assTime(start)},${assTime(end)},Karaoke,,0,0,0,,${text.trim()}`;
  });

  fs.writeFileSync(assPath, header + events.join('\n') + '\n', 'utf8');
}
