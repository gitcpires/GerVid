# GerVid Worker

Worker local que transforma um tema em um vídeo narrado (formato de canal dark),
usando apenas ferramentas gratuitas:

| Etapa | Ferramenta |
|---|---|
| Roteiro | Gemini (free tier, se `GEMINI_API_KEY`) ou Pollinations (sem chave) |
| Imagens | Pollinations (sem chave) |
| Narração + legendas | edge-tts (Microsoft) |
| Montagem | ffmpeg |

## Requisitos

- Node.js 20+
- Python 3 com `edge-tts` (`python -m pip install edge-tts`)
- ffmpeg no PATH

## Uso

```bash
node src/cli.js --topic "o farol abandonado da ilha" --scenes 8
```

Opções:

| Opção | Descrição |
|---|---|
| `--topic` | tema/história do vídeo (obrigatório) |
| `--scenes` | número de cenas (padrão: 8) |
| `--style` | estilo visual extra para as imagens |
| `--reference` | referência de estrutura (ex: link/descrição de vídeo) |
| `--lang` | idioma da narração (padrão: Português) |
| `--name` | nome curto da pasta de saída |

O resultado fica em `worker/output/<data>-<nome>/video.mp4`, junto com o
`script.json` (roteiro completo), imagens, áudios e legendas de cada cena.
