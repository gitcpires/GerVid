# Extensão GerVid Bridge

Extensão que conecta o seu Chrome (já logado na conta Google) ao worker do GerVid,
permitindo comandos humanizados no Gemini sem API paga.

## Instalação (uma vez)

1. Inicie a ponte no PC:

   ```bash
   cd worker
   npm run bridge
   ```

2. No Chrome, abra `chrome://extensions`
3. Ative o **Modo do desenvolvedor** (canto superior direito)
4. Clique em **Carregar sem compactação** e selecione a pasta `worker/extension`
5. Confirme que o Gemini está logado em uma aba normal do Chrome
6. Teste no terminal:

   ```bash
   npm run ask -- gemini_ask --prompt "Diga apenas: teste ok" --timeout 120
   ```

## Comandos disponíveis

| Comando | Payload | O que faz |
|---|---|---|
| `gemini_ask` | `prompt` | Digita o prompt no Gemini (humanizado), envia e devolve a resposta |

## Segurança

- A ponte escuta apenas em `127.0.0.1` (nada exposto na rede)
- A extensão só tem permissão para gemini.google.com, youtube.com e a ponte local
- Nada é enviado para serviços externos além do que você já usa no Chrome
