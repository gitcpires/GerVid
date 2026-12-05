import path from 'node:path';
import { execFileP } from './util.js';

// Gera uma trilha sombria (drone ambiente) localmente com ffmpeg. Sem downloads.
export async function generateDarkMusic(outPath, seconds) {
  const d = Math.max(8, Math.ceil(seconds) + 2);
  const fadeOut = Math.max(1, d - 4);

  const inputs = [
    ['sine', 'frequency=55:sample_rate=44100'],
    ['sine', 'frequency=82.41:sample_rate=44100'],
    ['sine', 'frequency=110:sample_rate=44100'],
    ['anoisesrc', 'color=brown:sample_rate=44100:amplitude=0.15']
  ];

  const args = ['-y'];
  for (const [src, opts] of inputs) {
    args.push('-f', 'lavfi', '-i', `${src}=${opts}:duration=${d}`);
  }

  const graph = [
    '[0:a]volume=0.55[a0]',
    '[1:a]volume=0.28[a1]',
    '[2:a]volume=0.14[a2]',
    '[3:a]lowpass=f=280,volume=0.30[a3]',
    '[a0][a1][a2][a3]amix=inputs=4:normalize=0',
    'tremolo=f=0.11:d=0.35',
    'aecho=0.8:0.9:1100:0.22',
    'lowpass=f=950',
    `afade=t=in:st=0:d=3`,
    `afade=t=out:st=${fadeOut}:d=4`,
    `aformat=channel_layouts=stereo[m]`
  ].join(',');

  args.push(
    '-filter_complex', graph,
    '-map', '[m]',
    '-c:a', 'libmp3lame',
    '-q:a', '5',
    path.basename(outPath)
  );

  await execFileP('ffmpeg', args, { cwd: path.dirname(outPath) });
}

// Mistura a trilha sob o vídeo final, em volume baixo.
export async function addMusic(videoPath, musicPath, outPath, { volume = 0.12 } = {}) {
  const dir = path.dirname(outPath);
  const graph =
    `[1:a]volume=${volume},afade=t=in:st=0:d=1.5[m];` +
    `[0:a][m]amix=inputs=2:duration=first:normalize=0,aformat=channel_layouts=stereo[a]`;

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
      '-shortest',
      path.basename(outPath)
    ],
    { cwd: dir }
  );
}
