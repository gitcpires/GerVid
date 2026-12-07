// Busca gratuita de referências no YouTube (vídeos e Shorts), sem API paga.
// Fonte principal: a própria página de resultados do YouTube (ytInitialData).
// Fallback: buscadores web (DuckDuckGo/Bing) filtrando só youtube.com.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => {
      try {
        return String.fromCharCode(Number(n));
      } catch {
        return '';
      }
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
      try {
        return String.fromCharCode(parseInt(n, 16));
      } catch {
        return '';
      }
    });
}

export function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

// Decodifica o conteúdo bruto de uma string JSON ("..." sem as aspas).
function decodeJsonString(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return decodeHtmlEntities(String(raw || '').replace(/\\u0026/g, '&').replace(/\\"/g, '"'));
  }
}

function firstJsonString(segment, re) {
  const m = String(segment || '').match(re);
  return m ? decodeJsonString(m[1]) : '';
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

export function youtubeWatchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function youtubeShortsUrl(videoId) {
  return `https://www.youtube.com/shorts/${videoId}`;
}

export function youtubeThumbnail(videoId, kind) {
  return kind === 'short'
    ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
    : `https://i.ytimg.com/vi/${videoId}/hq720.jpg`;
}

export function youtubeSearchUrl(query, kind = 'all') {
  const q = encodeURIComponent(String(query || '').trim());
  // Filtro de Shorts do YouTube: &sp=EgIQAwo7 (results page param).
  return kind === 'shorts'
    ? `https://www.youtube.com/results?search_query=${q}&sp=EgIQAwo7`
    : `https://www.youtube.com/results?search_query=${q}`;
}

// Classifica uma URL do YouTube como 'video' ou 'short' (null se não for vídeo).
export function classifyYoutubeUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (!/(^|\.)youtube\.com$/i.test(u.hostname) && u.hostname !== 'youtu.be') return null;
    if (u.hostname === 'youtu.be') return u.pathname.length > 1 ? 'video' : null;
    if (/^\/shorts\/[^/]+/.test(u.pathname)) return 'short';
    if (u.pathname === '/watch' && u.searchParams.get('v')) return 'video';
    return null;
  } catch {
    return null;
  }
}

export function extractYoutubeId(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.hostname === 'youtu.be') return u.pathname.slice(1).split('/')[0];
    const shortMatch = u.pathname.match(/^\/shorts\/([^/]+)/);
    if (shortMatch) return shortMatch[1];
    return u.searchParams.get('v') || '';
  } catch {
    return '';
  }
}

export function normalizeYoutubeResult(item, kind = 'all') {
  const cls = classifyYoutubeUrl(item?.url);
  const id = extractYoutubeId(item?.url);
  if (!cls || !VIDEO_ID_RE.test(id)) return null;
  if (kind === 'videos' && cls !== 'video') return null;
  if (kind === 'shorts' && cls !== 'short') return null;
  const thumb = String(item?.thumb || '').trim();
  return {
    id,
    title: String(item?.title || '').trim().slice(0, 220) || id,
    url: cls === 'short' ? youtubeShortsUrl(id) : youtubeWatchUrl(id),
    thumb: /^https?:\/\//i.test(thumb) ? thumb : youtubeThumbnail(id, cls),
    channel: String(item?.channel || '').trim().slice(0, 80),
    views: String(item?.views || '').trim().slice(0, 60),
    viewsNum: item?.viewsNum ?? parseCount(item?.views),
    likes: item?.likes ?? null,
    comments: item?.comments ?? null,
    publishedDate: String(item?.publishedDate || '').trim(),
    publishedLabel: String(item?.publishedLabel || '').trim().slice(0, 60),
    ageDays: item?.ageDays ?? parseRelativeAgeDays(item?.published),
    published: String(item?.published || '').trim().slice(0, 60),
    length: String(item?.length || '').trim().slice(0, 30),
    snippet: String(item?.snippet || '').trim().slice(0, 300),
    kind: cls,
    source: String(item?.source || 'youtube').slice(0, 40)
  };
}

async function fetchText(url, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.7' },
      signal: controller.signal,
      redirect: 'follow'
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Converte contagens do YouTube ("22145", "1.234.567", "22 mil", "7,6 milhões") em número.
export function parseCount(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  const s = String(value).trim().toLowerCase().replace(/\u00a0/g, ' ');
  if (!s) return null;
  let multiplier = 1;
  if (/bilh/.test(s)) multiplier = 1e9;
  else if (/milh/.test(s) || /\bmi\b/.test(s)) multiplier = 1e6;
  else if (/mil/.test(s)) multiplier = 1e3;
  const numMatch = s.match(/[\d][\d.,]*/);
  if (!numMatch) return null;
  let numStr = numMatch[0].replace(/\s+/g, '');
  if (multiplier > 1) {
    // Formato abreviado pt-BR: "7,6" (vírgula decimal) ou "1.234" (ponto milhar).
    if (numStr.includes(',') && numStr.includes('.')) numStr = numStr.replace(/\./g, '').replace(',', '.');
    else if (numStr.includes(',')) numStr = numStr.replace(',', '.');
  } else {
    numStr = numStr.replace(/[.,]/g, '');
  }
  const n = Number(numStr);
  return Number.isFinite(n) ? Math.round(n * multiplier) : null;
}

// Idade aproximada em dias a partir de textos como "há 6 anos" / "3 weeks ago".
export function parseRelativeAgeDays(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return null;
  const m = s.match(/(\d+)\s*(ano|anos|year|years|mês|meses|mes|month|months|semana|semanas|week|weeks|dia|dias|day|days|hora|horas|hour|hours|minuto|minutos|minute|minutes)/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2];
  if (/^ano/.test(unit) || /^year/.test(unit)) return n * 365;
  if (/mês|mes/.test(unit) || /^month/.test(unit)) return n * (365 / 12);
  if (/^semana/.test(unit) || /^week/.test(unit)) return n * 7;
  if (/^dia/.test(unit) || /^day/.test(unit)) return n;
  if (/^hora/.test(unit) || /^hour/.test(unit)) return n / 24;
  return n / 1440;
}

function segmentAt(html, start, markers, maxLen) {
  let end = Math.min(html.length, start + maxLen);
  for (const marker of markers) {
    const next = html.indexOf(marker, start + 20);
    if (next > start && next < end) end = next;
  }
  return html.slice(start, end);
}

// Extrai vídeos do ytInitialData da página de resultados do YouTube.
export function parseYoutubeResultsPage(html, kind = 'all') {
  const found = [];
  const push = (index, item) => {
    const norm = normalizeYoutubeResult(item, kind);
    if (norm) found.push({ index, norm });
  };

  const videoMarker = '"videoRenderer":{';
  let at = 0;
  while (true) {
    const idx = html.indexOf(videoMarker, at);
    if (idx < 0) break;
    at = idx + videoMarker.length;
    const seg = segmentAt(html, idx, [videoMarker, '"shortsLockupViewModel":{'], 3600);
    const id = firstJsonString(seg, /"videoId":"([^"]+)"/);
    if (!VIDEO_ID_RE.test(id)) continue;
    const title =
      firstJsonString(seg, /"title":\{"runs":\[\{"text":"((?:\\.|[^"\\])+)"/) ||
      firstJsonString(seg, /"title":\{"simpleText":"((?:\\.|[^"\\])+)"/);
    const channel =
      firstJsonString(seg, /"longBylineText":\{"runs":\[\{"text":"((?:\\.|[^"\\])+)"/) ||
      firstJsonString(seg, /"shortBylineText":\{"runs":\[\{"text":"((?:\\.|[^"\\])+)"/);
    const thumb = firstJsonString(seg, /"url":"([^"]*i\.ytimg\.com[^"]*)"/);
    const views = firstJsonString(seg, /"viewCountText":\{"simpleText":"((?:\\.|[^"\\])+)"/);
    const published = firstJsonString(seg, /"publishedTimeText":\{"simpleText":"((?:\\.|[^"\\])+)"/);
    const length = firstJsonString(seg, /"lengthText":(?:\{[^}]*?"simpleText":"((?:\\.|[^"\\])+)")/);
    push(idx, {
      title,
      url: youtubeWatchUrl(id),
      thumb,
      channel,
      views,
      published,
      length,
      snippet: [channel, views, published, length ? `duração ${length}` : ''].filter(Boolean).join(' • '),
      source: 'youtube'
    });
  }

  const shortsMarker = '"shortsLockupViewModel":{';
  at = 0;
  while (true) {
    const idx = html.indexOf(shortsMarker, at);
    if (idx < 0) break;
    at = idx + shortsMarker.length;
    const seg = segmentAt(html, idx, [shortsMarker, videoMarker], 2200);
    const id =
      firstJsonString(seg, /"reelWatchEndpoint":\{"videoId":"([^"]+)"/) ||
      firstJsonString(seg, /"url":"\/shorts\/([^"/]+)"/);
    if (!VIDEO_ID_RE.test(id)) continue;
    const accessibility = firstJsonString(seg, /"accessibilityText":"((?:\\.|[^"\\])+)"/);
    const viewsMatch = accessibility.match(/([\d.,]+(?:\s*(?:mil|milhões|bilhões))?\s*visualizações)/i);
    let title = accessibility.replace(/\s*-\s*ver o Shorts\s*$/i, '').trim();
    if (viewsMatch) {
      const vi = title.toLowerCase().indexOf(viewsMatch[1].toLowerCase());
      if (vi > 0) title = title.slice(0, vi).replace(/[,\s]+$/, '').trim();
    }
    if (!title) title = firstJsonString(seg, /"text":"((?:\\.|[^"\\])+)"/);
    const thumb = firstJsonString(seg, /"url":"([^"]*i\.ytimg\.com[^"]*)"/);
    push(idx, {
      title,
      url: youtubeShortsUrl(id),
      thumb: thumb || youtubeThumbnail(id, 'short'),
      views: viewsMatch ? viewsMatch[1] : '',
      snippet: viewsMatch ? viewsMatch[1] : '',
      source: 'youtube'
    });
  }

  found.sort((a, b) => a.index - b.index);
  const seen = new Set();
  const out = [];
  for (const { norm } of found) {
    const key = `${norm.kind}:${norm.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
    if (out.length >= 24) break;
  }
  return out;
}

async function searchYoutubeDirect(query, kind) {
  const html = await fetchText(youtubeSearchUrl(query, kind), 15000);
  if (/consent\.youtube|before you continue to youtube/i.test(html)) return [];
  return parseYoutubeResultsPage(html, kind);
}

// Extrai âncoras (href + texto interno) de uma página HTML qualquer.
function anchors(html) {
  const out = [];
  const re = /<a\s[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const hrefMatch = m[0].match(/href="([^"]+)"/i) || m[0].match(/href='([^']+)'/i);
    if (!hrefMatch) continue;
    const close = html.indexOf('</a>', re.lastIndex);
    const inner = close >= 0 ? html.slice(re.lastIndex, close) : '';
    out.push({ href: decodeHtmlEntities(hrefMatch[1]), inner, tag: m[0] });
    if (close >= 0) re.lastIndex = close + 4;
  }
  return out;
}

function ddgTarget(href) {
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    return u.searchParams.get('uddg') || href;
  } catch {
    return href;
  }
}

async function searchDuckDuckGo(query, kind) {
  const suffix = kind === 'shorts' ? ' shorts' : '';
  const q = `site:youtube.com ${query}${suffix}`;
  const html = await fetchText(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, 8000);
  if (/anomaly|challenge-form/i.test(html) && !/result__a/.test(html)) return [];
  const out = [];
  for (const a of anchors(html)) {
    if (!/result__a/.test(a.tag)) continue;
    const item = normalizeYoutubeResult(
      { title: stripTags(a.inner), url: ddgTarget(a.href), source: 'duckduckgo' },
      kind
    );
    if (item) out.push(item);
    if (out.length >= 12) break;
  }
  return out;
}

function decodeBingCk(href) {
  try {
    const u = new URL(href);
    const raw = u.searchParams.get('u') || '';
    if (raw.startsWith('a1')) {
      const b64 = raw.slice(2).replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    return href;
  } catch {
    return href;
  }
}

async function searchBingWeb(query, kind) {
  const suffix = kind === 'shorts' ? ' shorts' : '';
  const q = `site:youtube.com ${query}${suffix}`;
  const html = await fetchText(`https://www.bing.com/search?q=${encodeURIComponent(q)}&count=30`, 8000);
  const out = [];
  const blocks = html.split('<li class="b_algo"').slice(1);
  for (const block of blocks) {
    const h2 = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!h2) continue;
    const target = decodeBingCk(decodeHtmlEntities(h2[1]));
    const snipMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const item = normalizeYoutubeResult(
      {
        title: stripTags(h2[2]),
        url: target,
        snippet: snipMatch ? stripTags(snipMatch[1]) : '',
        source: 'bing'
      },
      kind
    );
    if (item) out.push(item);
    if (out.length >= 12) break;
  }
  return out;
}

const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_uaQ';

async function fetchJson(url, body, timeoutMs = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://www.youtube.com',
        'User-Agent': UA
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Comentários: a página do vídeo não traz o total; ele vem no painel de
// comentários da API interna (contextualInfo do header do painel).
async function fetchCommentCount(videoId) {
  const body = {
    context: { client: { clientName: 'WEB', clientVersion: '2.20250101.00.00', hl: 'pt-BR', gl: 'BR', platform: 'DESKTOP' } },
    videoId
  };
  const json = await fetchJson(`https://www.youtube.com/youtubei/v1/next?key=${INNERTUBE_KEY}&prettyPrint=false`, body);
  for (const panel of json?.engagementPanels || []) {
    const section = panel?.engagementPanelSectionListRenderer;
    if (!String(section?.panelIdentifier || '').includes('comments')) continue;
    const runs = section?.header?.engagementPanelTitleHeaderRenderer?.contextualInfo?.runs || [];
    const text = runs.map((r) => r?.text || '').join(' ').trim();
    const count = parseCount(text);
    if (count != null) return count;
  }
  return null;
}

// Enriquece um resultado com likes/views/data exatos (página do vídeo) e
// total de comentários (API interna). Falha parcial mantém o que já tinha.
export async function enrichYoutubeResult(item) {
  const out = { ...item };
  const [watchResult, commentsResult] = await Promise.allSettled([
    fetchText(youtubeWatchUrl(item.id), 14000),
    fetchCommentCount(item.id)
  ]);

  if (watchResult.status === 'fulfilled') {
    const html = watchResult.value;
    const likeMatch = html.match(/"likeCount":"(\d+)"/);
    if (likeMatch) out.likes = parseCount(likeMatch[1]);
    const viewsMatch = html.match(/"viewCount":"(\d+)"/);
    if (viewsMatch) out.viewsNum = parseCount(viewsMatch[1]);
    const dateMatch = html.match(/"publishDate":"([^"]+)"/);
    if (dateMatch) {
      out.publishedDate = dateMatch[1];
      const ts = Date.parse(dateMatch[1]);
      if (Number.isFinite(ts)) out.ageDays = Math.max(0, (Date.now() - ts) / 86400000);
    }
    const dateText = firstJsonString(html, /"dateText":\{"simpleText":"((?:\\.|[^"\\])+)"/);
    if (dateText) out.publishedLabel = dateText;
  }

  if (commentsResult.status === 'fulfilled' && commentsResult.value != null) {
    out.comments = commentsResult.value;
  }
  return out;
}

async function enrichYoutubeResults(list, limit = 12, concurrency = 4) {
  const targets = list.slice(0, limit);
  const enriched = new Map();
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const item = targets[cursor++];
      try {
        enriched.set(`${item.kind}:${item.id}`, await enrichYoutubeResult(item));
      } catch {
        enriched.set(`${item.kind}:${item.id}`, item);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) || 1 }, () => worker()));
  return list.map((item) => enriched.get(`${item.kind}:${item.id}`) || item);
}

// Aplica filtros marcados (checkbox + valor). Sem marcar = sem filtrar.
export function applyYoutubeFilters(list, filters = {}) {
  const has = (v) => v != null && Number.isFinite(Number(v));
  return list.filter((item) => {
    if (has(filters.minLikes) && (item.likes == null || item.likes < Number(filters.minLikes))) return false;
    if (has(filters.minComments) && (item.comments == null || item.comments < Number(filters.minComments))) return false;
    if (has(filters.minViews) && (item.viewsNum == null || item.viewsNum < Number(filters.minViews))) return false;
    if (has(filters.maxAgeDays) && (item.ageDays == null || item.ageDays > Number(filters.maxAgeDays))) return false;
    return true;
  });
}

export function sortYoutubeResults(list, sort = 'relevant') {
  const out = [...list];
  const desc = (get) => (a, b) => {
    const av = get(a);
    const bv = get(b);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return bv - av;
  };
  if (sort === 'likes') out.sort(desc((x) => x.likes));
  else if (sort === 'comments') out.sort(desc((x) => x.comments));
  else if (sort === 'views') out.sort(desc((x) => x.viewsNum));
  else if (sort === 'recent') out.sort((a, b) => {
    const av = a.ageDays;
    const bv = b.ageDays;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return av - bv;
  });
  return out; // 'relevant' mantém a ordem do YouTube (melhores resultados)
}

function dedupe(list, kind, limit = 12) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const norm = normalizeYoutubeResult(item, kind);
    if (!norm) continue;
    const key = `${norm.kind}:${norm.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out.slice(0, limit);
}

// Busca no YouTube: direto na página de resultados; fallback para buscadores
// web. Enriquece likes/views/comentários/data, aplica os filtros marcados e
// ordena. Sem nenhum filtro marcado, só ordena (padrão: relevância do YouTube).
export async function searchYoutube(query, kind = 'all', options = {}) {
  const filters = options.filters || {};
  const sort = options.sort || 'relevant';
  const hasFilters =
    filters.minLikes != null || filters.minComments != null || filters.minViews != null || filters.maxAgeDays != null;
  let results = [];
  try {
    results = await searchYoutubeDirect(query, kind);
  } catch {}
  if (!results.length) {
    try {
      results = await searchDuckDuckGo(query, kind);
    } catch {}
  }
  if (results.length < 3) {
    try {
      results = [...results, ...(await searchBingWeb(query, kind))];
    } catch {}
  }

  // Com filtros/ordenação por métrica, enriquece mais candidatos para ter
  // margem de encontrar resultados que passem; sem filtro, só os exibidos.
  let candidates = dedupe(results, kind, hasFilters ? 24 : 12);
  for (const r of candidates) {
    if (!r.thumb) r.thumb = youtubeThumbnail(r.id, r.kind);
  }

  if (options.details !== false) {
    candidates = await enrichYoutubeResults(candidates, hasFilters ? 24 : 12, 4);
  }

  let finalList = hasFilters ? applyYoutubeFilters(candidates, filters) : candidates;
  finalList = sortYoutubeResults(finalList, sort);
  return finalList.slice(0, 12);
}
