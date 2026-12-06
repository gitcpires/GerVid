import fs from 'node:fs';
import path from 'node:path';
import { VIDEO } from './config.js';
import { execFileP } from './util.js';

const CUT_SECONDS = Number(process.env.GERVID_CUT_SECONDS || 1.8);

export async function probeDuration(file) {
  const { stdout } = await execFileP('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    file
  ]);
  return parseFloat(stdout.trim()) || 0;
}

export async function probeMedia(file) {
  const { stdout } = await execFileP('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration',
    '-of', 'json',
    file
  ]);
  const data = JSON.parse(stdout || '{}');
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((s) => s.codec_type === 'video');
  return {
    duration: parseFloat(data.format?.duration || 0) || 0,
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    videoCodec: video?.codec_name || ''
  };
}

// Volume médio aproximado para distinguir um clipe realmente mudo de um com fala/ambiente.
export async function audioMeanVolume(file) {
  try {
    const { stderr } = await execFileP('ffmpeg', [
      '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'
    ]);
    const match = String(stderr || '').match(/mean_volume:\s*(-?[\d.]+) dB/);
    return match ? parseFloat(match[1]) : -Infinity;
  } catch (e) {
    const match = String(e?.message || '').match(/mean_volume:\s*(-?[\d.]+) dB/);
    return match ? parseFloat(match[1]) : -Infinity;
  }
}

// Variantes de "câmera" para simular ângulos diferentes na mesma imagem.
function variants(segSeconds) {
  const D = Math.max(1, Math.round(segSeconds * VIDEO.fps));
  const centerX = 'iw/2-(iw/zoom/2)';
  const centerY = 'ih/2-(ih/zoom/2)';
  const panX = `(iw-iw/zoom)*min(on/${D},1)`;
  const panXr = `(iw-iw/zoom)*(1-min(on/${D},1))`;
  const panY = `(ih-ih/zoom)*min(on/${D},1)`;

  return [
    { z: 'min(1+0.0022*on,1.32)', x: centerX, y: centerY },       // zoom in centro
    { z: 'max(1.32-0.0022*on,1.0)', x: centerX, y: centerY },     // zoom out centro
    { z: '1.22', x: panX, y: centerY },                            // pan esquerda->direita
    { z: '1.22', x: panXr, y: centerY },                           // pan direita->esquerda
    { z: '1.25', x: centerX, y: panY },                            // pan cima->baixo
    { z: 'min(1+0.004*on,1.18)', x: centerX, y: centerY }          // zoom rápido
  ];
}

async function renderSegment({ image, out, seconds, variant, cwd, width, height }) {
  const sw = Math.round(width * 1.5);
  const sh = Math.round(height * 1.5);
  const vf = [
    `scale=${sw}:${sh}:force_original_aspect_ratio=increase`,
    `crop=${sw}:${sh}`,
    `zoompan=z='${variant.z}':x='${variant.x}':y='${variant.y}':d=1:s=${width}x${height}:fps=${VIDEO.fps}`
  ].join(',');

  await execFileP(
    'ffmpeg',
    [
      '-y',
      '-loop', '1', '-i', path.basename(image),
      '-t', seconds.toFixed(3),
      '-vf', vf,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-an',
      path.basename(out)
    ],
    { cwd }
  );
}

// Renderiza uma cena com cortes rápidos + narração + legenda karaokê.
export async function renderScene({ image, audio, subs, out, index, width = VIDEO.width, height = VIDEO.height }) {
  const dir = path.dirname(out);
  const duration = await probeDuration(audio);

  const count = Math.max(1, Math.round(duration / CUT_SECONDS));
  const segSeconds = duration / count;
  const pool = variants(segSeconds);

  const segFiles = [];
  for (let k = 0; k < count; k++) {
    const seg = path.join(dir, `seg-${String(index + 1).padStart(2, '0')}-${String(k + 1).padStart(3, '0')}.mp4`);
    const variant = pool[(index + k) % pool.length];
    await renderSegment({ image, out: seg, seconds: segSeconds, variant, cwd: dir, width, height });
    segFiles.push(seg);
  }

  const listPath = path.join(dir, `segs-${String(index + 1).padStart(2, '0')}.txt`);
  fs.writeFileSync(listPath, segFiles.map((f) => `file '${path.basename(f)}'`).join('\n'), 'utf8');

  const silent = path.join(dir, `silent-${String(index + 1).padStart(2, '0')}.mp4`);
  await execFileP(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', path.basename(listPath), '-c', 'copy', path.basename(silent)],
    { cwd: dir }
  );

  await execFileP(
    'ffmpeg',
    [
      '-y',
      '-i', path.basename(silent),
      '-i', path.basename(audio),
      '-vf', `subtitles=${path.basename(subs)}`,
      '-map', '0:v',
      '-map', '1:a',
      '-t', String(duration),
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-shortest',
      path.basename(out)
    ],
    { cwd: dir }
  );

  for (const f of segFiles) fs.rmSync(f, { force: true });
  fs.rmSync(listPath, { force: true });
  fs.rmSync(silent, { force: true });
}

// Normaliza um clipe externo (Flow) para o formato final.
// audioSource='clip' mantém o áudio do clipe; 'external' usa o arquivo de narração informado.
export async function prepareExternalScene({
  clip,
  audio = null,
  subs = null,
  out,
  width = VIDEO.width,
  height = VIDEO.height,
  targetDuration = null,
  audioSource = 'clip'
}) {
  const dir = path.dirname(out);
  const sourceDuration = await probeDuration(clip);
  const target = Number(targetDuration) > 0
    ? Number(targetDuration)
    : audioSource === 'external' && audio
      ? await probeDuration(audio)
      : sourceDuration;

  const sw = Math.round(width * 1.5);
  const sh = Math.round(height * 1.5);
  const pad = target > sourceDuration + 0.05
    ? `,tpad=stop_mode=clone:stop_duration=${(target - sourceDuration).toFixed(3)}`
    : '';
  const subFilter = subs ? `,subtitles=${path.basename(subs)}` : '';
  const videoChain = `[0:v]scale=${sw}:${sh}:force_original_aspect_ratio=increase,crop=${sw}:${sh},scale=${width}:${height},fps=${VIDEO.fps},setsar=1${pad}${subFilter}[v]`;
  const audioInput = audioSource === 'external' ? '1:a' : '0:a';
  const audioChain = `[${audioInput}]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=channel_layouts=stereo[a]`;

  const args = ['-y', '-i', path.basename(clip)];
  if (audioSource === 'external') {
    if (!audio) throw new Error('Áudio externo não informado para preparar a cena.');
    args.push('-i', path.basename(audio));
  }
  args.push(
    '-filter_complex', `${videoChain};${audioChain}`,
    '-map', '[v]',
    '-map', '[a]',
    '-t', target.toFixed(3),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    path.basename(out)
  );

  await execFileP('ffmpeg', args, { cwd: dir });
}

export async function concatScenes(sceneFiles, outFile, { reencode = false } = {}) {
  const dir = path.dirname(outFile);

  if (reencode) {
    const args = ['-y'];
    for (const file of sceneFiles) args.push('-i', path.basename(file));
    const chain = sceneFiles.map((_, i) => `[${i}:v][${i}:a]`).join('') +
      `concat=n=${sceneFiles.length}:v=1:a=1[v][a]`;
    args.push(
      '-filter_complex', chain,
      '-map', '[v]',
      '-map', '[a]',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      path.basename(outFile)
    );
    await execFileP('ffmpeg', args, { cwd: dir });
    return;
  }

  const listPath = path.join(dir, 'concat.txt');
  fs.writeFileSync(listPath, sceneFiles.map((f) => `file '${path.basename(f)}'`).join('\n'), 'utf8');

  await execFileP(
    'ffmpeg',
    ['-y', '-f', 'concat', '-safe', '0', '-i', 'concat.txt', '-c', 'copy', '-movflags', '+faststart', path.basename(outFile)],
    { cwd: dir }
  );
}
