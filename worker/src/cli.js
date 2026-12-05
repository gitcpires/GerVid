#!/usr/bin/env node
import { runPipeline } from './run.js';

const args = process.argv.slice(2);

function arg(name, fallback = '') {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const topic = arg('topic') || args.filter((a) => !a.startsWith('--')).join(' ').trim();
const scenes = Number(arg('scenes', '8')) || 8;

if (!topic && !arg('yt')) {
  console.log(
    'Uso: node src/cli.js --topic "historia do farol abandonado" --scenes 8 [--style "..."] [--reference "..."] [--yt <link do YouTube>] [--lang Portugues] [--name meu-video]'
  );
  process.exit(1);
}

runPipeline({
  topic: topic || 'historia original inspirada na referencia',
  scenes,
  language: arg('lang', 'Português'),
  style: arg('style', ''),
  reference: arg('reference', ''),
  ytLink: arg('yt', ''),
  outName: arg('name', '')
})
  .then(({ dir, finalPath }) => {
    console.log(`\nVídeo pronto: ${finalPath}`);
    console.log(`Pasta do projeto: ${dir}`);
  })
  .catch((err) => {
    console.error('\nErro:', err.message);
    process.exit(1);
  });
