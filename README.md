# GerVid — Diretor de Vídeo IA

Cria vídeos verticais a partir de uma referência do YouTube e de imagens de estilo. A análise, as ideias e o roteiro podem usar a **API gratuita do Gemini pelo worker local**; sem chave configurada, o worker usa o **Chrome já logado do usuário** pela extensão. Narração, legendas, trilha e montagem rodam no PC.

> A chave da API nunca deve ficar no `index.html` nem no GitHub. Ela fica somente em `worker/.env`, arquivo ignorado pelo Git.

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

### 2. Configure a chave gratuita (opcional, mas recomendado)

Crie uma chave em [Google AI Studio](https://aistudio.google.com/apikey), copie `worker/.env.example` para `worker/.env` e preencha somente no seu computador:

```text
GEMINI_API_KEY=sua-chave-local
```

Não publique esse arquivo e não cole a chave no navegador. Com a chave presente, o **worker** chama a API do Gemini para analisar o link/imagens, gerar ideias e criar o roteiro. Sem chave, essas etapas continuam funcionando pela extensão no Chrome.

### 3. Inicie a ponte local

```bash
cd worker
npm run bridge
```

A ponte fica em `http://127.0.0.1:8765`. Deixe esse processo aberto. Se não usar a chave da API, mantenha também uma aba do Gemini aberta e logada para o fallback pela extensão.

### 4. Abra o painel

Com a ponte em execução, abra:

```text
http://127.0.0.1:8765/
```

O painel chama somente o worker local; nenhuma chave de API é enviada ao navegador. O Firestore continua sendo usado pelo histórico/avatars da interface anterior.

### 5. Produza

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
