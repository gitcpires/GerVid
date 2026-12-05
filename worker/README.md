# GerVid Worker

Worker local que transforma um tema (ou um vídeo de referência do YouTube) em um
vídeo narrado no formato de canal dark, com legendas karaokê e cortes dinâmicos.

## Como funciona

```
[link do YouTube]  --(extensão no Chrome, sua conta)-->  análise de estilo no Gemini
                                                              |
[tema/roteiro] ----------------------------------------> roteiro original
                                                              |
                                     imagens por cena (Gemini / Nano Banana)
                                                              |
                                     narração + legendas (edge-tts)
                                                              |
                                     montagem com cortes (ffmpeg)
                                                              |
                                                          video.mp4
```

| Etapa | Ferramenta | Custo |
|---|---|---|
| Análise de referência | Gemini (aba do Chrome via extensão) | usa seu plano |
| Roteiro | Pollinations (ou Gemini com chave) | grátis |
| Imagens | Gemini / Nano Banana (via extensão) ou Pollinations | usa seu plano / grátis |
| Narração + legendas | edge-tts (Microsoft) | grátis |
| Trilha sonora | gerada localmente com ffmpeg (drone ambiente) | grátis |
| Montagem | ffmpeg | grátis |

## Requisitos

- Node.js 20+
- Python 3 com `edge-tts`: `python -m pip install edge-tts`
- ffmpeg no PATH
- Chrome com a extensão `worker/extension` carregada (para análise e imagens)

## Preparar a extensão (uma vez)

1. `npm run bridge` (deixe rodando)
2. Chrome → `chrome://extensions` → Modo do desenvolvedor → Carregar sem compactação
3. Selecione a pasta `worker/extension`
4. Esteja logado no Gemini em uma aba normal do Chrome

> Se a ponte mostrar `activeVersions` com mais de uma versão, remova a extensão
> duplicada no Chrome e recarregue a correta.

## Uso

```bash
# vídeo simples a partir de um tema
node src/cli.js --topic "o farol abandonado da ilha" --scenes 6

# a partir de um vídeo de referência do YouTube (analisa e cria história nova)
node src/cli.js --yt "https://www.youtube.com/watch?v=XXXX" --scenes 6

# forçar imagens do Gemini
GERVID_IMAGE_PROVIDER=gemini node src/cli.js --topic "..." --scenes 6

# REMONTAR um vídeo já gerado (reaproveita imagens/áudio/legendas, 0 créditos)
node src/cli.js --reuse output/2026-12-05T15-25-28-teste-cortes-rapidos
```

O `--reuse` é ideal para testar trilha, cortes e legendas sem gastar créditos de
imagem: ele só remonta o vídeo a partir dos arquivos que já existem na pasta.

Opções:

| Opção | Descrição |
|---|---|
| `--topic` | tema/história do vídeo |
| `--yt` | link do YouTube para analisar como referência |
| `--reuse <pasta>` | remonta um vídeo existente sem gerar nada novo |
| `--scenes` | número de cenas (padrão: 8) |
| `--style` | estilo visual extra |
| `--reference` | referência de estrutura em texto |
| `--lang` | idioma da narração (padrão: Português) |
| `--name` | nome curto da pasta de saída |
| `--no-music` | desativa a trilha sonora |
| `--music-volume` | volume da trilha de 0 a 1 (padrão: 0.32) |

Saída em `worker/output/<data>-<nome>/`:
`video.mp4`, `script.json`, imagens, áudios, legendas `.ass` e (se houver `--yt`) `reference.json`.
Quando a trilha está ativa, também é gerado `video-com-trilha.mp4` (mesma coisa, com nome
explícito) e `trilha.mp3` (a trilha isolada, para conferir o som).

A trilha é um drone ambiente sintetizado localmente: sub-grave (55/82/110 Hz) + pad de
ruído filtrado em ~450 Hz + ar agudo, normalizado em -20 LUFS e mixado a 32% sob a voz.

## Configuração (.env)

Copie `.env.example` para `.env`. Principais variáveis:

| Variável | Efeito |
|---|---|
| `GERVID_IMAGE_PROVIDER` | `auto` (padrão), `gemini` ou `pollinations` |
| `GERVID_CUT_SECONDS` | duração de cada corte em segundos (padrão `1.8`) |
| `GERVID_VOICE` / `GERVID_RATE` | voz e velocidade do edge-tts |
| `POLLINATIONS_TOKEN` | token grátis para imagens sem limite |
| `GEMINI_API_KEY` | usa a API oficial para o roteiro |

## Comandos da ponte

```bash
npm run bridge                       # inicia a ponte (127.0.0.1:8765)
npm run ask -- gemini_ask --prompt "..." --timeout 300
npm run ask -- gemini_read --timeout 60
npm run ask -- gemini_image --prompt "..." --timeout 240
```

## Limites conhecidos

- A análise e as imagens dependem do Chrome aberto e logado; se a aba não estiver
  disponível, o worker cai para o Pollinations (imagens) ou falha (análise).
- Geração de vídeo animado por IA (personagens em movimento) não é feita aqui:
  este pipeline monta imagem + movimento de câmera + narração + legenda.
- Uso automatizado da interface do Gemini deve respeitar os termos do Google.
