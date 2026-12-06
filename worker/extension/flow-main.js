// GerVid - executor MAIN do Flow.
// Fala com o Flow pelo protocolo batchexecute usando a conta/projeto da aba aberta.
// Recebe pedidos do content script isolado via window.postMessage.
(() => {
  const BRIDGE_PROTOCOL = 'gervid-flow-bridge-v1';
  if (window.__gervidFlowBridgeV1) return;

  const U = () => crypto.randomUUID().toUpperCase();
  const SEED = () => Math.floor(Math.random() * 2147483647);
  const RID = () => Math.floor(1000000 + Math.random() * 8000000);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const W = () => window.WIZ_global_data || {};
  const CONTA = () => (location.pathname.match(/^\/u\/\d+/) || [''])[0];
  const PROJ_URL = () => (location.href.match(/project\/([0-9a-fA-F-]{36})/) || [])[1] || '';
  const clean = (t) => (t || '')
    .replace(/\\+u([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+\//g, '/');
  const uuids = (t) => Array.from(new Set(
    clean(t).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || []
  ));
  const validId = (x) => typeof x === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x);

  function flowErrorCode(text) {
    const t = String(text || '');
    if (t.includes('UNUSUAL_ACTIVITY') || /recaptcha evaluation failed/i.test(t)) return 'ATIVEIDADE_INCOMUM_FLOW';
    const pub = t.match(/PUBLIC_ERROR_[A-Z_]+/);
    if (pub) return pub[0];
    if (/PER_MODEL_DAILY_QUOTA|QUOTA/i.test(t)) return 'COTA_DO_FLOW';
    if (/TOO_MUCH_TRAFFIC|RESOURCE_EXHAUSTED/.test(t)) return 'FLOW_OCUPADO';
    return '';
  }

  function uploadId(text) {
    try {
      const line = String(text).split('\n').find((x) => x.startsWith('[["wrb.fr"'));
      const rows = JSON.parse(line);
      const row = rows.find((x) => x[1] === 'maseQ');
      const payload = JSON.parse(row[2]);
      const id = payload[0]?.[0];
      return validId(id) ? id : '';
    } catch {
      return '';
    }
  }

  function rpcPayload(text, rpc) {
    for (const line of String(text || '').split('\n')) {
      if (!line.trim().startsWith('[')) continue;
      try {
        for (const row of JSON.parse(line)) {
          if (row[0] === 'wrb.fr' && row[1] === rpc && typeof row[2] === 'string') {
            return JSON.parse(row[2]);
          }
        }
      } catch {}
    }
    return null;
  }

  function siteKey() {
    for (const s of document.querySelectorAll('script[src*="recaptcha"]')) {
      const m = s.src.match(/[?&]render=([^&]+)/);
      if (m && m[1] !== 'explicit') return m[1];
    }
    try {
      const clients = window.___grecaptcha_cfg?.clients || {};
      for (const k of Object.keys(clients)) {
        const st = JSON.stringify(clients[k], (kk, v) => (typeof v === 'object' && v && v.window ? undefined : v));
        const m = st?.match(/"sitekey":"([^"]+)"/);
        if (m) return m[1];
      }
    } catch {}
    return '';
  }

  const ERRO_TOLERADO = 'RECAPTCHA_ACESSOR_NAO_CONFIGURAVEL';
  function execOriginal() {
    const trap = window.__gervidFlowTrapV1;
    if (trap?.protocol === 'gervid-flow-trap-v1' && (!trap.error || trap.error === ERRO_TOLERADO) && typeof trap.exec === 'function') {
      return trap.exec;
    }
    return null;
  }

  async function token(action) {
    const ex = execOriginal();
    if (!ex) throw new Error('Trap do reCAPTCHA do Flow não capturou o execute. Recarregue a aba do projeto do Flow e tente de novo.');
    const g = window.grecaptcha?.enterprise;
    if (!g) throw new Error('reCAPTCHA Enterprise do Flow ainda não carregou. Aguarde a página terminar de abrir.');
    await Promise.race([
      new Promise((r) => g.ready(r)),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Tempo esgotado esperando o reCAPTCHA do Flow.')), 12000))
    ]);
    const key = siteKey();
    if (!key) throw new Error('Chave pública do reCAPTCHA do Flow não encontrada nesta página.');
    const value = await Promise.race([
      ex(key, { action }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Tempo esgotado ao gerar o token do Flow.')), 15000))
    ]);
    if (!value || value.length < 100) throw new Error('O Flow devolveu um token vazio.');
    return value;
  }

  async function batch(rpc, inner, proj) {
    const w = W();
    if (!proj || proj !== PROJ_URL()) throw new Error('Projeto do Flow divergente da aba aberta.');
    if (!w.SNlM0e || !w.cfb2h || !w.FdrFJe) throw new Error('Sessão do Flow incompleta (WIZ_global_data). Recarregue o projeto.');
    const conta = CONTA();
    const url = `${conta}/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=${rpc}` +
      `&source-path=${encodeURIComponent(`${conta}${proj ? `/project/${proj}` : '/'}`)}` +
      `&bl=${encodeURIComponent(w.cfb2h)}&f.sid=${encodeURIComponent(w.FdrFJe)}&hl=en&_reqid=${RID()}&rt=c`;
    const body = `f.req=${encodeURIComponent(JSON.stringify([[[rpc, JSON.stringify(inner), null, 'generic']]]))}` +
      `&at=${encodeURIComponent(w.SNlM0e)}&`;

    return await new Promise((resolve) => {
      const x = new XMLHttpRequest();
      x.open('POST', url, true);
      x.setRequestHeader('X-Same-Domain', '1');
      x.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=utf-8');
      x.timeout = rpc === 'as29s' ? 20000 : rpc === 'ogiZ0b' ? 120000 : rpc === 'maseQ' || rpc === 'eb1hJf' ? 60000 : 25000;
      x.withCredentials = true;
      x.onload = () => resolve({ s: x.status, t: x.responseText || '' });
      x.onerror = () => resolve({ s: 0, t: 'onerror' });
      x.ontimeout = () => resolve({ s: 0, t: 'timeout' });
      x.onabort = () => resolve({ s: 0, t: 'abort' });
      x.send(body);
    });
  }

  const CTX = (proj, tk) => [null, 22, null, null, null, proj, null, null, null, null, [tk, 1]];

  function info() {
    const el = [...document.querySelectorAll('[aria-label]')]
      .find((x) => /@/.test(x.getAttribute('aria-label') || '') && /Google/.test(x.getAttribute('aria-label') || ''));
    const email = el ? ((el.getAttribute('aria-label').match(/[\w.+-]+@[\w.-]+/) || [])[0] || '') : '';
    return {
      email,
      projeto: PROJ_URL(),
      conta: CONTA(),
      armadilha: Boolean(execOriginal()),
      armadilhaErro: window.__gervidFlowTrapV1?.error || '',
      recaptcha: Boolean(window.grecaptcha?.enterprise),
      wiz: Boolean(W().SNlM0e)
    };
  }

  async function credito(proj) {
    const r = await batch('nzlxg', [], proj);
    const m = r.t.match(/"nzlxg","\[(\d+)/);
    return { s: r.s, creditos: m ? parseInt(m[1], 10) : null };
  }

  async function catalogo(proj) {
    const r = await batch('HTrJv', [], proj);
    const payload = rpcPayload(r.t, 'HTrJv');
    const root = Array.isArray(payload?.[0]) ? payload[0] : payload;
    const families = Array.isArray(root?.[4]) ? root[4] : null;
    if (r.s !== 200 || flowErrorCode(r.t) || !families) {
      return { ok: false, s: r.s, erro: flowErrorCode(r.t) || 'CATALOGO_DO_FLOW_ILEGIVEL', models: [] };
    }
    const models = [];
    for (const family of families) {
      for (const u of Array.isArray(family?.[1]) ? family[1] : []) {
        if (!Array.isArray(u) || typeof u[0] !== 'string') continue;
        const costs = {};
        for (const pair of Array.isArray(u[4]) ? u[4] : []) {
          const cost = pair?.[1]?.[0]?.[1];
          costs[pair[0]] = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
        }
        models.push({
          key: u[0],
          displayName: family[0],
          family: family[3],
          costs,
          requirements: (Array.isArray(u[7]?.[0]) ? u[7][0] : []).map((g) => Array.isArray(g?.[0]) ? g[0] : []),
          outputsAudio: u[10] === true,
          duration: u[16],
          aspects: Array.isArray(u[12]?.[0]) ? u[12][0] : [],
          resolutions: Array.isArray(u[23]?.[0]) ? u[23][0] : []
        });
      }
    }
    return { ok: true, s: r.s, models };
  }

  function modelCosts(model) {
    return [1, 2, 3].map((tier) => model.costs?.[tier]).filter((c) => Number.isFinite(c));
  }

  function chooseI2vModel(catalog, aspectRatio, maxCredits = 10) {
    if (!catalog?.ok || !Array.isArray(catalog.models)) {
      throw new Error(catalog?.erro || 'Catálogo de modelos do Flow indisponível.');
    }
    const rpcAspect = aspectRatio === '16:9' ? 2 : 1; // RPC: 1=9:16, 2=16:9
    const catalogAspect = aspectRatio === '16:9' ? 1 : 2; // catálogo inverte essa numeração
    const required = [1, 5];
    const compatible = catalog.models.filter((m) =>
      m.duration === 8 &&
      m.outputsAudio === true &&
      m.resolutions?.includes(1) &&
      m.aspects?.includes(catalogAspect) &&
      m.requirements?.some((g) => required.every((x) => g.includes(x)))
    );
    if (!compatible.length) throw new Error('Nenhum modelo i2v de 8s com áudio está disponível nesta conta do Flow.');

    const enriched = compatible.map((model) => {
      const costs = modelCosts(model);
      return {
        ...model,
        custoMinimo: costs.length ? Math.min(...costs) : null,
        custoMaximo: costs.length ? Math.max(...costs) : null
      };
    }).sort((a, b) => {
      const aFree = /low_priority/i.test(a.key) && a.custoMinimo === 0;
      const bFree = /low_priority/i.test(b.key) && b.custoMinimo === 0;
      if (aFree !== bFree) return aFree ? -1 : 1;
      const ac = a.custoMinimo == null ? Number.MAX_SAFE_INTEGER : a.custoMinimo;
      const bc = b.custoMinimo == null ? Number.MAX_SAFE_INTEGER : b.custoMinimo;
      if (ac !== bc) return ac - bc;
      return String(a.key).localeCompare(String(b.key));
    });

    const chosen = enriched[0];
    const limit = Number.isFinite(Number(maxCredits)) ? Number(maxCredits) : 10;
    if (chosen.custoMinimo != null && chosen.custoMinimo > limit) {
      const options = enriched.slice(0, 5)
        .map((m) => `${m.displayName || m.key}=${m.custoMinimo}`)
        .join(' | ');
      throw new Error(`O modelo do Flow mais barato custa ${chosen.custoMinimo} créditos/clipe, acima do limite de ${limit}. Opções: ${options}`);
    }
    return { ...chosen, rpcAspect };
  }

  async function catalogoImagem(proj) {
    const r = await batch('HTrJv', [], proj);
    const payload = rpcPayload(r.t, 'HTrJv');
    const root = Array.isArray(payload?.[0]) ? payload[0] : payload;
    const families = Array.isArray(root?.[5]) ? root[5] : null;
    if (r.s !== 200 || flowErrorCode(r.t) || !families) {
      return { ok: false, s: r.s, erro: flowErrorCode(r.t) || 'CATALOGO_IMAGEM_ILEGIVEL', models: [] };
    }
    const models = [];
    for (const f of families) {
      const aliases = (Array.isArray(f[4]) ? f[4] : []).map((a) => (Array.isArray(a) ? a[0] : a)).filter((a) => typeof a === 'string');
      for (const u of Array.isArray(f[1]) ? f[1] : []) {
        if (Array.isArray(u) && typeof u[0] === 'string' && !/UPSAMPLE/i.test(u[0])) {
          models.push({ key: u[0], displayName: f[0], aliases, slug: typeof f[3] === 'string' ? f[3] : '' });
        }
      }
    }
    return { ok: true, s: r.s, models };
  }

  function chooseImageModel(catalog) {
    const models = catalog?.models || [];
    const byKey = (k) => models.find((m) => m.key === k);
    const preferred = ['GEM_PIX_2', 'BELUGA', 'HARBOR_SEAL']
      .map(byKey)
      .find(Boolean);
    if (preferred) return preferred.key;
    const nano = models.find((m) => /nano banana/i.test(m.displayName || '') && !/lite/i.test(m.displayName || ''));
    if (nano) return nano.key;
    const anyNano = models.find((m) => /nano banana/i.test(m.displayName || ''));
    if (anyNano) return anyNano.key;
    return 'GEM_PIX_2';
  }

  async function gerarImagem({ prompt, refs, aspectoRpc, modelo, proj }) {
    const tk = await token('IMAGE_GENERATION');
    const rs = refs && refs.length ? refs.map((x) => [x, null, null, null, 1]) : null;
    const F = [null, null, rs, SEED(), aspectoRpc, modelo, null, CTX(proj, tk), [[[prompt]]], null, null, null, U(), U()];
    const r = await batch('ogiZ0b', [null, [F], 1, CTX(proj, tk), [U()]], proj);
    const e = flowErrorCode(r.t);
    const c = clean(r.t);
    const url = (c.match(/https?:\/\/flow-content\.google\/image\/[^"\s\\]+/) || [])[0] || '';
    const mid = (url.match(/image\/([0-9a-f-]{36})/i) || [])[1] || '';
    const fora = new Set([proj, ...(refs || [])].map((x) => String(x).toLowerCase()));
    const cands = uuids(r.t).filter((x) => !fora.has(x.toLowerCase()));
    if (r.s !== 200 || e || (!mid && !cands.length)) {
      throw new Error(e || `O Flow recusou gerar a imagem (HTTP ${r.s}).`);
    }
    return { mediaId: mid, url, cands };
  }

  async function statusImages(ids, proj) {
    const out = {};
    await Promise.all(ids.map(async (id) => {
      const r = await batch('as29s', [id], proj);
      const c = clean(r.t);
      const media = rpcPayload(r.t, 'as29s');
      const exact = media?.[0] === id && media?.[1] === proj;
      const isImage = exact && Array.isArray(media[6]);
      const url = (c.match(new RegExp(`https?://flow-content\\.google/image/${id}[^"\\s\\\\]*`)) || [])[0] || '';
      const falhou = /MEDIA_GENERATION_STATUS_FAILED|PUBLIC_ERROR/.test(c) && !url;
      out[id] = {
        pronto: Boolean(url && isImage),
        url: url && isImage ? url : '',
        falhou,
        estado: url && isImage ? 'pronto' : falhou ? 'falhou' : exact ? 'gerando' : 'desconhecido',
        erro: falhou ? ((c.match(/PUBLIC_ERROR_[A-Z_]+/) || [])[0] || 'MEDIA_GENERATION_STATUS_FAILED') : ''
      };
    }));
    return out;
  }

  function exactMediaUrl(url, mediaId, kind) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && u.hostname === 'flow-content.google' && u.pathname === `/${kind}/${mediaId}`;
    } catch {
      return false;
    }
  }

  async function baixarMidiaBase64(url, mediaId, kind) {
    if (!exactMediaUrl(url, mediaId, kind)) throw new Error(`URL de ${kind} do Flow divergente do mediaId.`);
    const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`Download da ${kind} do Flow falhou (HTTP ${r.status}).`);
    const mimeType = String(r.headers.get('content-type') || (kind === 'video' ? 'video/mp4' : 'image/jpeg')).split(';')[0];
    if (!mimeType.startsWith(`${kind}/`)) throw new Error(`O download do Flow não retornou ${kind} válido.`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return { base64: btoa(bin), mimeType, bytes: bytes.length };
  }

  async function subirImagem(b64, mime, nome, proj) {
    const tk = await token('UPLOAD_IMAGE');
    const r = await batch('maseQ', [
      CTX(proj, tk),
      b64,
      mime || 'image/jpeg',
      1,
      null,
      null,
      null,
      null,
      nome || 'cena.jpg',
      null,
      U(),
      U()
    ], proj);
    const mediaId = uploadId(r.t);
    const e = flowErrorCode(r.t);
    if (r.s !== 200 || e || !mediaId) throw new Error(e || `Upload da imagem no Flow falhou (HTTP ${r.s}).`);
    return mediaId;
  }

  async function gerarVideoI2v({ prompt, imageMediaId, modelo, rpcAspect, proj }) {
    const tk = await token('VIDEO_GENERATION');
    // Mesmo envelope validado no flow-core de referência (eb1hJf/i2v).
    const inner = [[[[null, null, [[[prompt]]]], modelo, rpcAspect, null, [null, imageMediaId, null, null, null, [0, null, 1, 1]], [null, null, null, null, U(), U()]]], CTX(proj, tk), [U(), 2]];
    const r = await batch('eb1hJf', inner, proj);
    const e = flowErrorCode(r.t);
    const fora = new Set([proj, imageMediaId].map((x) => String(x).toLowerCase()));
    const cands = uuids(r.t).filter((x) => !fora.has(x.toLowerCase()));
    if (r.s !== 200 || e || !cands.length) {
      throw new Error(e || `O Flow recusou iniciar a animação (HTTP ${r.s}, ${cands.length} candidatos). Resposta: ${String(r.t || '').slice(0, 300)}`);
    }
    return cands;
  }

  async function statusVideos(ids, proj) {
    const out = {};
    try {
      const r = await batch('jwpduf', [null, null, ids.map((id) => [id])], proj);
      const rows = rpcPayload(r.t, 'jwpduf')?.[2];
      if (r.s === 200 && Array.isArray(rows)) {
        for (const media of rows) {
          const id = media?.[0];
          if (!ids.includes(id) || media?.[1] !== proj) continue;
          const generation = media?.[5]?.[8];
          const code = generation?.[0];
          const encoded = clean(JSON.stringify(media));
          const urls = encoded.match(/https?:[^"\s]+/g) || [];
          const url = urls.find((value) => {
            try {
              const u = new URL(value);
              return u.protocol === 'https:' && u.hostname === 'flow-content.google' && u.pathname === `/video/${id}`;
            } catch { return false; }
          }) || '';
          const falhou = [4, 5, 7].includes(code);
          if (!falhou && !url && ![1, 2, 6].includes(code)) continue;
          out[id] = {
            pronto: Boolean(url && !falhou),
            url: falhou ? '' : url,
            falhou,
            estado: falhou ? 'falhou' : url ? 'pronto' : code === 6 ? 'fila_google' : 'gerando',
            codigo: String(code ?? ''),
            erro: falhou ? ((String(generation?.[1]?.[1] || '').match(/PUBLIC_ERROR_[A-Z_]+/) || [])[0] || 'MEDIA_GENERATION_STATUS_FAILED') : ''
          };
        }
      }
    } catch {}

    const missing = ids.filter((id) => !out[id]);
    await Promise.all(missing.map(async (id) => {
      const r = await batch('as29s', [id], proj);
      const c = clean(r.t);
      const media = rpcPayload(r.t, 'as29s');
      const codigo = (c.match(/"as29s",null,null,null,\[(\d+)\]/) || [])[1] || '';
      const url = (c.match(new RegExp(`https?://flow-content\\.google/video/${id}[^"\\s\\\\]*`)) || [])[0] || '';
      const falhou = /MEDIA_GENERATION_STATUS_FAILED|PUBLIC_ERROR/.test(c) && !url;
      const exact = media?.[0] === id && media?.[1] === proj;
      out[id] = {
        pronto: Boolean(url),
        url,
        falhou,
        estado: url ? 'pronto' : falhou ? 'falhou' : exact ? 'gerando' : 'desconhecido',
        codigo,
        erro: falhou ? ((c.match(/PUBLIC_ERROR_[A-Z_]+/) || [])[0] || 'MEDIA_GENERATION_STATUS_FAILED') : ''
      };
    }));
    return out;
  }

  function exactVideoUrl(url, mediaId) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && u.hostname === 'flow-content.google' && u.pathname === `/video/${mediaId}`;
    } catch {
      return false;
    }
  }

  async function baixarVideoBase64(url, mediaId) {
    if (!exactVideoUrl(url, mediaId)) throw new Error('URL de vídeo do Flow divergente do mediaId.');
    const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`Download do clipe do Flow falhou (HTTP ${r.status}).`);
    const mimeType = String(r.headers.get('content-type') || 'video/mp4').split(';')[0];
    if (!mimeType.startsWith('video/')) throw new Error('O download do Flow não retornou um vídeo válido.');
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return { base64: btoa(bin), mimeType, bytes: bytes.length };
  }

  function assertProject(payload = {}) {
    const proj = PROJ_URL();
    if (!proj) {
      throw new Error('Abra um projeto do Flow (URL com /project/...) na aba do Flow e tente novamente.');
    }
    const wanted = String(payload.projectUrl || '').match(/project\/([0-9a-fA-F-]{36})/)?.[1] || '';
    if (wanted && wanted !== proj) {
      throw new Error('A aba aberta está em outro projeto do Flow. Abra o projeto configurado.');
    }
    return proj;
  }

  async function animate(payload = {}) {
    const proj = assertProject(payload);
    const before = info();
    if (!before.wiz) throw new Error('A sessão do Flow ainda não carregou. Recarregue o projeto e aguarde abrir.');
    if (!payload.imageB64 && !validId(payload.imageMediaId || '')) {
      throw new Error('Imagem da cena não recebida para animar no Flow.');
    }
    if (!payload.prompt) throw new Error('Prompt de animação vazio.');

    const aspectRatio = payload.aspectRatio === '16:9' ? '16:9' : '9:16';
    const imageMediaId = validId(payload.imageMediaId || '')
      ? payload.imageMediaId
      : await subirImagem(
          payload.imageB64,
          payload.mime || 'image/jpeg',
          payload.name || 'cena.jpg',
          proj
        );

    let creditosAntes = null;
    try { creditosAntes = (await credito(proj)).creditos; } catch {}

    const catalog = await catalogo(proj);
    const modelo = chooseI2vModel(catalog, aspectRatio, payload.maxCreditsPerClip ?? 10);
    const candidates = await gerarVideoI2v({
      prompt: String(payload.prompt),
      imageMediaId,
      modelo: modelo.key,
      rpcAspect: modelo.rpcAspect,
      proj
    });

    const deadline = Date.now() + 12 * 60 * 1000;
    let lastState = 'gerando';
    while (Date.now() < deadline) {
      const statuses = await statusVideos(candidates, proj);
      const failed = candidates.map((id) => statuses[id]).find((s) => s?.falhou);
      if (failed) throw new Error(failed.erro || 'A geração do clipe falhou no Flow.');

      const readyId = candidates.find((id) => statuses[id]?.pronto && exactVideoUrl(statuses[id].url, id));
      if (readyId) {
        const file = await baixarVideoBase64(statuses[readyId].url, readyId);
        let creditosDepois = null;
        try { creditosDepois = (await credito(proj)).creditos; } catch {}
        return {
          ...file,
          mediaId: readyId,
          imageMediaId,
          modelo: modelo.key,
          modeloNome: modelo.displayName || modelo.key,
          custoPrevisto: modelo.custoMinimo,
          custoMaximoPublicado: modelo.custoMaximo,
          custoMedido: Number.isInteger(creditosAntes) && Number.isInteger(creditosDepois)
            ? creditosAntes - creditosDepois
            : null,
          projeto: proj,
          conta: before.conta
        };
      }

      lastState = candidates.map((id) => statuses[id]?.estado).find(Boolean) || lastState;
      await sleep(5000);
    }
    throw new Error(`A animação do Flow ainda está ${lastState}; nenhum novo clipe foi enviado. Tente verificar o projeto.`);
  }

  async function generateImageFlow(payload = {}) {
    const proj = assertProject(payload);
    if (!payload.prompt) throw new Error('Prompt de imagem vazio.');
    const aspectoRpc = payload.aspectRatio === '16:9' ? 3 : 2; // imagem: 2=9:16, 3=16:9

    const refIds = [];
    for (const ref of (payload.refs || []).slice(0, 6)) {
      if (!ref?.b64) continue;
      refIds.push(await subirImagem(ref.b64, ref.mime || 'image/jpeg', ref.name || 'referencia.jpg', proj));
    }

    // Modelos de imagem em ordem de preferência. Se um bater na cota diária
    // (PER_MODEL_DAILY_QUOTA) ou no filtro, tenta o próximo modelo Nano Banana.
    const catalogModels = [];
    try {
      catalogModels.push(...((await catalogoImagem(proj)).models || []));
    } catch {}
    const ordered = [];
    const prefer = (key) => {
      if (key && !ordered.includes(key)) ordered.push(key);
    };
    prefer(chooseImageModel({ models: catalogModels }));
    prefer('GEM_PIX_2');
    prefer('BELUGA');
    prefer('HARBOR_SEAL');
    for (const m of catalogModels) {
      if (/nano banana/i.test(m.displayName || '') || /GEM_PIX|BELUGA|HARBOR/i.test(m.key)) prefer(m.key);
    }
    if (!ordered.length) ordered.push('GEM_PIX_2');

    let lastError = null;
    for (const modelo of ordered) {
      try {
        const started = await gerarImagem({
          prompt: String(payload.prompt),
          refs: refIds,
          aspectoRpc,
          modelo,
          proj
        });

        if (started.mediaId && started.url && exactMediaUrl(started.url, started.mediaId, 'image')) {
          const file = await baixarMidiaBase64(started.url, started.mediaId, 'image');
          return { ...file, mediaId: started.mediaId, modelo, projeto: proj };
        }

        const candidates = [...new Set([started.mediaId, ...(started.cands || [])].filter(validId))];
        if (!candidates.length) throw new Error('O Flow gerou a imagem sem devolver um mediaId rastreável.');
        const deadline = Date.now() + 4 * 60 * 1000;
        while (Date.now() < deadline) {
          const statuses = await statusImages(candidates, proj);
          const failed = candidates.map((id) => statuses[id]).find((s) => s?.falhou);
          if (failed) throw new Error(failed.erro || 'A geração da imagem falhou no Flow.');
          const readyId = candidates.find((id) => statuses[id]?.pronto && exactMediaUrl(statuses[id].url, id, 'image'));
          if (readyId) {
            const file = await baixarMidiaBase64(statuses[readyId].url, readyId, 'image');
            return { ...file, mediaId: readyId, modelo, projeto: proj };
          }
          await sleep(4000);
        }
        throw new Error('A imagem do Flow ainda está gerando; nenhum novo quadro foi enviado.');
      } catch (e) {
        lastError = e;
        const retryable = /QUOTA|FILTER|PUBLIC_ERROR|429|401|403|404/i.test(String(e?.message || e));
        if (!retryable || modelo === ordered[ordered.length - 1]) throw e;
        // cota/filtro neste modelo: tenta o próximo modelo de imagem
      }
    }
    throw lastError || new Error('Nenhum modelo de imagem do Flow disponível.');
  }

  async function getInfo(payload = {}) {
    const proj = PROJ_URL();
    const base = info();
    if (!proj) return { ok: false, ...base, erro: 'Abra um projeto do Flow (/project/...).' };
    const wanted = String(payload.projectUrl || '').match(/project\/([0-9a-fA-F-]{36})/)?.[1] || '';
    if (wanted && wanted !== proj) return { ok: false, ...base, erro: 'Projeto aberto divergente do configurado.' };

    let modelo = null;
    let erro = '';
    try {
      const catalog = await catalogo(proj);
      const chosen = chooseI2vModel(catalog, payload.aspectRatio === '16:9' ? '16:9' : '9:16', payload.maxCreditsPerClip ?? 10);
      modelo = {
        key: chosen.key,
        nome: chosen.displayName || chosen.key,
        custoMinimo: chosen.custoMinimo,
        custoMaximo: chosen.custoMaximo
      };
    } catch (e) {
      erro = e.message;
    }

    let creditos = null;
    try { creditos = (await credito(proj)).creditos; } catch {}

    return { ok: true, ...base, projeto: proj, creditos, modelo, erro };
  }

  window.__gervidFlowBridgeV1 = { protocol: BRIDGE_PROTOCOL, version: 2 };

  async function handleRequest(data, respond) {
    const { id, action, payload } = data || {};
    try {
      if (action === 'ping') return respond('result', { result: { pong: true, href: location.href, ...info() } });
      if (action === 'flow_info') return respond('result', { result: await getInfo(payload || {}) });
      if (action === 'flow_image') return respond('result', { result: await generateImageFlow(payload || {}) });
      if (action === 'flow_animate') return respond('result', { result: await animate(payload || {}) });
      return respond('error', { error: `Ação do Flow desconhecida: ${action}` });
    } catch (err) {
      return respond('error', { error: String(err?.message || err) });
    }
  }

  // Transporte 1: window.postMessage (content script isolado -> MAIN)
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const data = e.data || {};
    if (data.gervidFlowBridge !== BRIDGE_PROTOCOL || data.kind !== 'request') return;
    const respond = (kind, body) =>
      window.postMessage({ gervidFlowBridge: BRIDGE_PROTOCOL, kind, id: data.id, ...body }, location.origin);
    handleRequest(data, respond);
  });

  // Transporte 2: CustomEvent no DOM (o DOM é compartilhado entre os mundos;
  // usado quando o postMessage entre mundos não é entregue).
  document.addEventListener('gervid-flow-request', (e) => {
    const data = e.detail || {};
    if (!data.id || !data.action) return;
    const respond = (kind, body) => {
      document.dispatchEvent(new CustomEvent('gervid-flow-response', {
        detail: { gervidFlowBridge: BRIDGE_PROTOCOL, kind, id: data.id, ...body }
      }));
    };
    handleRequest(data, respond);
  });
})();
