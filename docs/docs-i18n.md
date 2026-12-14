
## Idiomas no conteúdo gerado por JS
Textos montados pelo JavaScript usam `I18N.t("chave")`. O dicionário fica em `js/core/lang.js` (uma linha por chave: `[EN, PT, ES]`).
Ao trocar de idioma a página recarrega (e volta para a mesma aba) para refazer esse conteúdo no novo idioma.

Ficam propositalmente em português: a mensagem assinada na carteira do Portfólio ("Onshare Portfolio Sincronização v1…",
"Carteira:", "publicar portfolio"…; traduzir quebraria a verificação da assinatura), mensagens técnicas de configuração
(ex.: "ausente em tokens.js") e textos que o código compara em lógica (ex.: "Mercado", "Fechar", "Risco alto").

## js/data/tokens3.js e js/wallet/wallet.js
Ambos carregam antes/fora do ciclo normal do `js/core/lang.js`, então não chamam `I18N.t` na hora do carregamento:
- `js/data/tokens3.js`: textos visíveis são **chaves** (`descKey`, `nameKey`, `noteKey`, `routeNote.k`) resolvidas na leitura (getter); o texto ao lado da chave é o fallback em inglês. O código lê `routeThin` (boolean), nunca o texto da nota.
- `js/wallet/wallet.js`: mensagens de erro usam `tr('wal.chave', 'texto EN')`. Outros arquivos só olham `e.code`, nunca a mensagem.
- Ficam fixos de propósito: `wcConfigured()` (regex de placeholder `COLOQUE|AQUI`), o motivo `User disconnected.` enviado à carteira e os metadados do WalletConnect.
