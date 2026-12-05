import path from 'node:path';
import { execFileP } from './util.js';

// Gera uma trilha sombria (drone ambiente) localmente com ffmpeg. Sem downloads.
// Camadas: sub-grave + quinta + oitava + "pad" de ruído filtrado (dá corpo audível
// em caixas de notebook) + ar agudo. Normalizada para -20 LUFS.
export async function generateDarkMusic(outPath, seconds) {
  const d = Math.max(8, Math.ceil(seconds) + 2);
  const fadeOut = Math.max(1, d - 4);

  const inputs = [
    ['sine', 'frequency=55:sample_rate=44100'],
    ['sine', 'frequency=82.41:sample_rate=44100'],
    ['sine', 'frequency=110:sample_rate=44100'],
    ['anoisesrc', 'color=brown:sample_rate=44100:amplitude=0.6'],
    ['anoisesrc', 'color=pink:sample_rate=44100:amplitude=0.2']
  ];

  const args = ['-y'];
  for (const [src, opts] of inputs) {
    args.push('-f', 'lavfi', '-i', `${src}=${opts}:duration=${d}`);
  }

  const graph = [
    '[0:a]volume=0.50[a0]',
    '[1:a]volume=0.24[a1]',
    '[2:a]volume=0.12[a2]',
    // pad: ruído marrom em torno de 450 Hz -> textura audível e sombria
    '[3:a]bandpass=f=450:width_type=h:w=650,volume=0.85[a3]',
    // ar: ruído rosa agudo bem discreto
    '[4:a]highpass=f=2400,lowpass=f=6500,volume=0.10[a4]',
    '[a0][a1][a2][a3][a4]amix=inputs=5:normalize=0',
    'tremolo=f=0.1:d=0.45',
    'aecho=0.85:0.9:1300:0.25',
    'lowpass=f=3200',
    'loudnorm=I=-20:TP=-3:LRA=6',
    'aresample=44100',
    `afade=t=in:st=0:d=3`,
    `afade=t=out:st=${fadeOut}:d=4`,
    'aformat=channel_layouts=stereo[m]'
  ].join(',');

  args.push(
    '-filter_complex', graph,
    '-map', '[m]',
    '-c:a', 'libmp3lame',
    '-q:a', '4',
    path.basename(outPath)
  );

  await execFileP('ffmpeg', args, { cwd: path.dirname(outPath) });
}

// Mistura a trilha sob o vídeo final, em volume de fundo audível.
export async function addMusic(videoPath, musicPath, outPath, { volume = 0.32 } = {}) {
  const dir = path.dirname(outPath);
  const graph =
    `[1:a]volume=${volume},afade=t=in:st=0:d=1.5[m];` +
    `[0:a][m]amix=inputs=2:duration=first:normalize=0,` +
    `alimiter=limit=0.97,aformat=channel_layouts=stereo[a]`;

  await execFileP(
    'ffmpeg',
    [
      '-y',
      '-i', path.basename(videoPath),
      '-i', path.basename(musicPath),
      '-filter_complex', graph,
      '-map', '0:v',
      '-map', '[a]',
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      '-shortest',
      path.basename(outPath)
    ],
    { cwd: dir }
  );
}
