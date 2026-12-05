#!/usr/bin/env node
import { runPipeline } from './run.js';
import { rebuildFromFolder } from './reuse.js';

const args = process.argv.slice(2);

function arg(name, fallback = '') {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
function hasFlag(name) {
  return args.includes(`--${name}`);
}

const music = !hasFlag('no-music');
const musicVolume = Number(arg('music-volume', '0.12')) || 0.12;
const reuseDir = arg('reuse', '');

if (reuseDir) {
  rebuildFromFolder(reuseDir, { music, musicVolume })
    .then(({ finalPath, dir, scenes }) => {
      console.log(`\nVídeo remontado: ${finalPath}`);
      console.log(`Pasta: ${dir} (${scenes} cenas reaproveitadas, 0 créditos)`);
    })
    .catch((err) => {
      console.error('\nErro:', err.message);
      process.exit(1);
    });
} else {
  const topic = arg('topic') || args.filter((a) => !a.startsWith('--')).join(' ').trim();
  const scenes = Number(arg('scenes', '8')) || 8;

  if (!topic && !arg('yt')) {
    console.log(
      [
        'Uso:',
        '  node src/cli.js --topic "historia" --scenes 8 [--style "..."] [--reference "..."] [--yt <link>] [--lang Portugues] [--name nome]',
        '  node src/cli.js --reuse output/<pasta> [--no-music] [--music-volume 0.12]',
        '',
        'Opções: --no-music desativa a trilha; --music-volume ajusta o volume (0 a 1).'
      ].join('\n')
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
    outName: arg('name', ''),
    music,
    musicVolume
  })
    .then(({ dir, finalPath }) => {
      console.log(`\nVídeo pronto: ${finalPath}`);
      console.log(`Pasta do projeto: ${dir}`);
    })
    .catch((err) => {
      console.error('\nErro:', err.message);
      process.exit(1);
    });
}
