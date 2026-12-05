# GerVid — Diretor de Vídeo IA

Cria vídeos verticais a partir de uma referência do YouTube e de imagens de estilo, usando o **Chrome já logado do usuário**. O Gemini roda pela extensão local; narração, legendas, trilha e montagem rodam no PC. Nenhuma chave de API paga é necessária para esse fluxo.

## Fluxo do Diretor

1. Cole um link de referência e envie até **6 imagens de estilo/personagem**.
2. Escolha **30, 60 ou 90 segundos**.
3. O Diretor analisa referência e estilo no Gemini.
4. Ele propõe **3 histórias originais**, sem copiar o roteiro da referência.
5. Ao escolher uma ideia, ele cria o roteiro cena a cena:
   - narração em português;
   - prompt da imagem em inglês;
   - prompt de movimento em inglês (preparado para uma futura integração com Flow/Veo).
6. **Produzir vídeo 9:16** gera as imagens com as referências, narração, legendas karaokê, cortes com movimento de câmera e trilha sombria.

## Requisitos

- Node.js 20+;
- Chrome com uma conta Google logada no Gemini;
- Python com `edge-tts`;
- `ffmpeg` e `ffprobe` no `PATH`.

## Como usar

### 1. Instale a extensão

Abra `chrome://extensions`, ative **Modo do desenvolvedor**, clique em **Carregar sem compactação** e selecione:

```text
worker/extension
```

Depois de atualizar os arquivos da extensão, clique em **Recarregar** em `chrome://extensions` e recarregue também a aba do Gemini.

### 2. Inicie a ponte local

```bash
cd worker
npm run bridge
```

A ponte fica em `http://127.0.0.1:8765`. Deixe esse processo aberto e mantenha uma aba do Gemini aberta e logada.

### 3. Abra o painel

Abra `index.html` no Chrome. A ponte é consultada diretamente pelo painel; o Firestore continua sendo usado pelo histórico/avatars da interface anterior.

### 4. Produza

Clique em **Analisar referência**, escolha uma das ideias e depois em **Produzir vídeo 9:16**. O painel mostra o progresso e disponibiliza o player e o download quando o vídeo termina.

## Arquivos gerados

- Projetos e imagens de estilo: `worker/projects/<id>/`;
- Cenas, narrações, legendas e vídeo final: `worker/output/<data>-<titulo>/`;
- Vídeo final: `video.mp4` dentro da pasta de saída.

Se a produção falhar, clique novamente em **Produzir vídeo 9:16**. Enquanto o roteiro e as referências não mudarem, o worker reaproveita imagens, áudios e clipes já concluídos.

## API local do Diretor

```text
POST /api/projects
POST /api/projects/:id/analyze
POST /api/projects/:id/ideas
POST /api/projects/:id/expand
POST /api/projects/:id/produce
GET  /api/projects/:id
GET  /api/projects/:id/video
GET  /api/projects
GET  /health
```

As etapas longas retornam `202` e rodam em segundo plano. Consulte `GET /api/projects/:id` para acompanhar `status`, `progress` e `running`.

## Pipeline por terminal

O pipeline anterior continua disponível:

```bash
cd worker
node src/cli.js --topic "O farol que atendeu um chamado proibido"
node src/cli.js --yt "https://www.youtube.com/watch?v=..."
node src/cli.js --reuse "output/pasta-existente"
```

Variáveis úteis:

```text
GERVID_IMAGE_PROVIDER=gemini
GERVID_ALLOW_PLACEHOLDER=1
GERVID_CUT_SECONDS=1.8
GERVID_VOICE=pt-BR-AntonioNeural
```

## Status da integração com Flow

Os prompts de animação já são gerados por cena. A automação do Flow/Veo é uma etapa separada e ainda não é necessária para produzir o vídeo vertical atual; quando ativada, poderá consumir créditos do Flow.
