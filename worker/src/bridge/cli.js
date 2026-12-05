// CLI da ponte: envia um comando para a extensão e espera o resultado.
// Uso: node src/bridge/cli.js gemini_ask --prompt "Analise: https://youtube.com/watch?v=..." --timeout 240

const PORT = Number(process.env.GERVID_BRIDGE_PORT || 8765);
const BASE = `http://127.0.0.1:${PORT}`;

const args = process.argv.slice(2);
const type = args[0];
if (!type) {
  console.log('Uso: node src/bridge/cli.js <tipo> [--chave valor ...]');
  process.exit(1);
}

const payload = {};
for (let i = 1; i < args.length; i += 2) {
  if (args[i]?.startsWith('--')) payload[args[i].slice(2)] = args[i + 1] ?? '';
}

const timeoutMs = Number(payload.timeout || 240) * 1000;
delete payload.timeout;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
  if (!health) throw new Error('A ponte não está rodando. Inicie com: npm run bridge');
  if (!health.extensionConnected) {
    console.log('[cli] atenção: a extensão ainda não apareceu na ponte (ela está carregada no Chrome?)');
  }

  const res = await fetch(`${BASE}/enqueue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, payload })
  });
  if (!res.ok) throw new Error(`Ponte respondeu HTTP ${res.status}. O servidor está rodando? (npm run bridge)`);
  const { id } = await res.json();
  console.log(`[cli] comando ${type} enviado (id ${id}). Aguardando a extensão...`);

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(2000);
    const r = await fetch(`${BASE}/result/${id}`);
    if (!r.ok) continue;
    const job = await r.json();
    if (job.status === 'done') {
      console.log('\n=== RESULTADO ===');
      const data = job.result;
      const summarized = JSON.parse(
        JSON.stringify(data, (key, value) =>
          typeof value === 'string' && value.length > 400
            ? `<${value.length} caracteres omitidos>`
            : value
        )
      );
      console.log(typeof summarized === 'string' ? summarized : JSON.stringify(summarized, null, 2));
      process.exit(0);
    }
    if (job.status === 'error') {
      console.error('\n=== ERRO ===');
      console.error(job.error || '(sem detalhes)');
      process.exit(1);
    }
    process.stdout.write('.');
  }
  console.error('\n[cli] tempo esgotado esperando a extensão.');
  process.exit(1);
} catch (e) {
  console.error('[cli]', e.message);
  process.exit(1);
}
