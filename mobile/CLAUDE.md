# VAULT — React Native (Android)

Migração 1:1 do frontend Next.js (`../next`) para React Native. O backend NÃO mudou:
todas as chamadas usam os mesmos endpoints/contratos (`/auth/*`, `/api/*`, `/admin/*`,
`/stream`, `/hls`, `/subtitle`, `/ws`).

## Arquitetura (espelha o projeto web)

- `src/models/vaultAppState.ts` — estado central mutável + `notify()` (mesmo model do web).
- `src/hooks/useVaultState.ts` — assinatura via `useSyncExternalStore`.
- `src/controllers/*` — portas diretas dos controllers web (auth, library via SSE,
  progress, prefs, streamRoute pro/delux, remoteControl WS, playerBridge, qrLogin).
- `src/services/apiClient.ts` — único ponto HTTP; token em memória + AsyncStorage;
  `apiUrl()` converte URLs relativas do web em absolutas (host em `constants/appConfig.ts`).
- `src/services/sseClient.ts` — EventSource sobre XHR (RN não tem EventSource).
- `src/tv/` — navegação espacial de TV: `spatial.ts` (algoritmo Minkowski/frustum
  idêntico ao web) + `tvNavigation.ts` (registry de focáveis, containers, traps,
  long-press OK, memória de foco). Componentes usam `useFocusable()`.
- `src/native/` — wrappers dos módulos Kotlin:
  - `VaultFullscreen` (imersivo + paisagem + keep-screen-on) — fullscreen automático
    ao abrir o player, sem prompt (exigência da migração).
  - `VaultKeyEvents` (dispatchKeyEvent da MainActivity → D-pad/OK/mídia para o JS).
- `src/components/player/PlayerModal.tsx` — player completo (react-native-video/
  ExoPlayer). Legendas renderizadas em JS (`subtitleEngine.ts` parseia VTT sidecar e
  playlists de legenda do manifest HLS) para manter cor/tamanho/posição configuráveis.
- Diálogos: `components/common/VaultDialog.tsx` substitui SweetAlert2 (confirm/alert/prompt).
- `components/info/InfoOverlay.tsx` — FILME e SÉRIE/ANIME têm a MESMA anatomia:
  blocos fixos em cima e embaixo, com UM único miolo rolável. No FILME o miolo é
  a SINOPSE (`MovieSynopsisPane`): pôster + ficha + ações fixos no topo, sinopse
  rolando no meio e a grade Legendas/Gênero/Duração/Áudio FIXA no rodapé — antes
  era um corpo inteiro rolável e o usuário tinha que rolar para ver dublado/
  legendado. `movieMetricsFor` encolhe o pôster por faixa de altura do modal
  (<520 / <640 / resto), mesmo orçamento vertical da série, senão em TV 720p o
  pôster de 200dp (=300dp de altura) comia a coluna e a sinopse ficava sem espaço.
  A grade do rodapé usa `marginTop:'auto'`: com sinopse (flex:1) vira 0; sem
  sinopse, empurra a grade para o rodapé em vez de deixá-la solta no meio.
  SÉRIE/ANIME usa a tela nova (paridade com `.sr-modal` do web):
  coluna de altura fixa (~88% da tela) com hero (backdrop + título), ficha
  (meta + chips + sinopse de 3 linhas) e ações FIXOS, abas de temporada + botão
  "marcar temporada inteira" FIXOS, **só a lista de episódios rola**, e a grade
  Legendas/Gênero/Duração/Áudio FIXA no rodapé. Linha do episódio: still 16:9 |
  nº em badge | nome | sinopse (2 linhas) | barra de progresso | visto/não-visto |
  play. Clique no episódio = PLAY DIRETO (sem segunda tela). Nome do episódio:
  `details.name > episode.tmdb_name > episode.name`.
  - Detalhes vêm de `GET /api/episodes?key=<itemKey>` (1 chamada por abertura) →
    `{ episodes: { <episodeUrl>: { name, overview, still } } }`. O `still` já é
    rota local (`/still?u=…`, sem auth, servida do MinIO com ETag/max-age): basta
    `apiUrl()` + `<Image>` — NUNCA baixar/cachear por conta própria e NUNCA falar
    com o TMDB pelo app.
  - ORÇAMENTO VERTICAL (`seriesMetricsFor`): TV/projetor 720p @tvdpi (HY320) tem
    ~540dp de altura contra ~810dp do emulador 1080p — com hero/ficha/rodapé em dp
    FIXO os blocos fixos comiam a coluna toda e o `flex:1` da lista ficava com
    ZERO (tela inutilizável no aparelho real). Altura do hero, linhas de sinopse
    (ficha e episódio), tamanho do still, gap da lista e formato do rodapé de
    infos saem todos da altura do MODAL, em 3 faixas (<520 / <640 / resto), para
    SEMPRE caberem ≥2 linhas de episódio; o modal usa 94% da tela quando ela é
    baixa (<700dp). Garantias: `epListWrap` tem `minHeight` de 2 linhas e o hero
    tem `flexShrink` — se a ficha quebrar em mais linhas que o previsto quem cede
    é o backdrop, nunca a lista. Medidas chegam na linha de episódio como
    PRIMITIVOS (não um objeto) para não furar o `React.memo`.
- Número de episódio exibido é o REAL (do nome do arquivo), nunca a posição na
  lista: `utils/episodeNumber.ts` porta as mesmas regras do
  `parseSeasonEpisodeFromFilename` do servidor (S01E05, 1x05, "05 - Titulo", "05")
  e `displayEpisodeNumber` cai na posição só quando o nome não casa com nenhuma.
  Uma série cujos arquivos começam no ep 3 mostrava 1, 2, 3. Vale para os QUATRO
  lugares que numeram episódio (badge da lista da info, botão "Ep N", rótulo do
  player em `formatEpisodeLabel`, Continuar Assistindo e MarkWatchedOverlay) —
  se um deles voltar a contar por índice, a tela passa a discordar de si mesma.
- Marcar como visto: segurar OK (TV) ou toque longo (celular) num card do GRID →
  filme = confirmação; série = `catalog/MarkWatchedOverlay.tsx` (overlay de tela
  inteira IN-WINDOW com seleção de episódios; borda/fundo amarelos = selecionado,
  Salvar aplica marcar E desmarcar via `/api/progress/batch`). Séries longas:
  UMA temporada por vez — ◀▶ na borda da linha troca de temporada (extremos
  travam), setas tocáveis no header pro celular, seleção preservada entre
  temporadas, botão "Selecionar/Limpar temporada" age só na visível.

## Removido por especificação da migração

Botão Storage/MinIO, botão Limpar Cache, prompt de fullscreen, botão de download do APK.

## Build / versão

`npm run apk` (scripts/build-release.ps1) → gera `vault{versão}.apk` e ARQUIVA uma
cópia em `versions/` (o assembleRelease limpa outputs/apk/release a cada build).
- Versão: fonte ÚNICA é o `version` do package.json — o build.gradle deriva
  versionName/versionCode (major*10000+minor*100+patch; precisa CRESCER para o
  Android aceitar instalar update por cima) e o JS lê o mesmo campo via
  `src/constants/appVersion.ts`.
- JDK: `org.gradle.java.home` em `android/gradle.properties` (JBR do Android Studio).
- compileSdk 36 / targetSdk 35 (exigido pelo media3 1.8 do react-native-video).
- Assinatura release usa o debug.keystore do template (trocar para produção na loja).

## QR Code abre o app (App Link)

- O QR de login aponta para `https://nexus.cutwise.site/qr/<id>`. O filtro do manifest
  tem `autoVerify="true"` e o `web/nexus/public/.well-known/assetlinks.json` declara
  `com.vaulttv` + SHA-256 do `debug.keystore`. Verificado: celular com o app abre
  direto a `QrApprovalScreen`; sem o app, cai na página web `/qr/<id>`.
- Trocou a chave de assinatura → atualizar o SHA-256 no assetlinks.json, senão o link
  volta a abrir o navegador. Conferir num aparelho:
  `adb shell pm get-app-links com.vaulttv` (nexus deve estar `verified`).

## Auto-update

- Publicar release: o APK fica SÓ na loja `app.cutwise.site/vault` — copiar
  `versions/mobile/vault{versão}.apk` para `Appliance-Vault/mobile/` no SFTPGo
  (enviar como `.parte` e renomear no fim). Versão SEMPRE com 3 partes (4.8.0): a
  loja ignora arquivo com versão de 2 partes. O site nexus não serve mais o app.
- App: `appUpdateController` checa a loja (`/api/latest?platform=mobile`) no boot e no resume; versão da loja MAIOR
  que `APP_VERSION` → botão Atualizar no header. Download é nativo, da loja com a chave
  `src/constants/storeKey.ts` (`AppUpdateModule.kt`: APK em cache/updates, FileProvider `.fileprovider`,
  intent do PackageInstaller). Sem a permissão de "instalar apps desconhecidos",
  abre os ajustes e RETOMA o download sozinho quando o app volta ao foco.

## Dev

- `npm run dev:phone` / `dev:tv` — só sobem o emulador (phone Pixel 5 ou TV 1080p
  densidade 213). `dev:phonefull` / `dev:tvfull` também compilam/instalam/abrem o
  app (+ Metro). `dev:device` instala em dispositivo real via adb.
  No emulador de TV, setas do teclado = D-pad e Enter = OK.
- `npm run dev:resize` — AVD `resizable` com janelas freeform: o app abre numa
  janela redimensionável com o mouse (igual encolher a aba do navegador), para
  achar em que altura o layout quebra.
- `npm run dev:resizehy320` — MESMO AVD preso nas métricas do projetor HY320
  (`wm size 1280x720` + `wm density 213` = 962x541dp) e em tela cheia: o aparelho
  real simulado. `dev:resize` reseta as métricas ao subir (elas persistem no AVD,
  até no reboot). O truque do `wm size/density` vale para QUALQUER emulador.
- `scripts/dev.ps1` é salvo em UTF-8 **com BOM**: o PowerShell 5.1 lê `.ps1` sem
  BOM como ANSI e os acentos das mensagens saem como `MÃ©tricas`.

## Performance (decisões tomadas — não reverter sem motivo)

- SSE do `/api/library`: o parse é AGENDADO, não roda a cada chunk. `xhr.responseText`
  é a resposta INTEIRA acumulada (`XMLHttpRequest.js` do RN faz `_response += chunk`
  a cada flush do `NetworkingModule`: 8KB ou 100ms). Concatenação vira rope, e
  qualquer `indexOf`/`slice` nela ACHATA a rope — O(n) por chamada de parse, logo
  O(n²) parseando a cada chunk. E o evento `basic` sozinho é ~90% do payload sem
  produzir NENHUM evento completo enquanto chega: eram centenas de achatamentos da
  string inteira entregando nada, travando a thread de JS no boot. `sseClient.ts`
  usa recuo exponencial (parse sem evento → exige o dobro de bytes; achou → volta a
  32KB) + timer de cauda de 80ms (preserva a revelação progressiva em rede lenta).
  Medido no código real: 4MB de payload 221ms → 6,9ms (32x). `.length` numa rope é
  O(1), por isso dá para medir o delta sem achatar.
- `libraryController` dá UM `notify()` por LOTE (`onBatch` do sseClient), não um por
  evento `meta` — o servidor emite um `meta` por item (1603 notifies → 2 num teste
  de 1600 itens). O React 18 já agrupa re-renders da mesma task, então o resultado
  visual é idêntico; o que cai é o custo de agendar re-render em todos os assinantes.
- `KeyEventModule.kt` só devolve teclas ao EditText quando o IME está visível
  (senão o foco nativo que a TV dá ao TextInput da busca engole o D-pad e a
  navegação JS nunca ativa).
- `tvNavigation.move()` mede focáveis LAZY por nível de container (medir tudo a
  cada tecla era a causa da navegação lenta na TV).
- `MediaCard` é `React.memo` com dados derivados (watched/progresso) vindos do pai;
  por isso item/arrays da biblioteca são substituídos IMUTAVELMENTE
  (`patchLibraryItem`, evento SSE `meta`) — nunca mutar item in-place.
- Player: `onProgress` não seta estado de UI com controles escondidos; pausar não
  chama `vaultAppState.notify()` (o catálogo atrás do player re-renderizava inteiro
  no mesmo frame do pause).
- NUNCA usar `<Modal>` do RN em telas navegáveis por controle: o Modal cria outra
  Window do Android e as teclas param de chegar na MainActivity (o select do header
  virou overlay in-window por isso).
- Hold ↓ para entrar no modo navegação do player só é bloqueado pela TRANSIÇÃO de
  episódio — o loader de buffering pisca em stream e não pode bloquear o toggle.
- Catálogo é uma FlatList única de LINHAS (título/fileira de cards/divisor) —
  virtualizado. Navegação no grid e no cw-row é por ÍNDICE (`gridPos`/`restoreKey`),
  sem medição na bridge.
- Corpo principal tem regras DETERMINÍSTICAS por zona (`moveOnce`): header ↑
  trava, ↓ vai sempre pro cw (senão 1ª linha do grid), ←→ só dentro do header;
  cw ←→ trava nos extremos, ↑ header, ↓ grid; grid ←→ trava nos extremos da
  linha, ↑↓ por índice na seção e na borda vai pra seção VIZINHA por ÍNDICE
  (ordem registrada via `setGridSectionOrder` pelo catálogo; coluna mais
  próxima — linha mais curta cai no último item); topo do grid sobe pro cw.
  O espacial (pickBest) ficou só para ←→ do header e containers de overlay.
- NUNCA medir cards do grid em massa para navegar: `measureInWindow` de linha
  montada pela virtualização FORA da tela devolve rect podre (y≈0) e o foco
  "sumia" num card invisível. Medição só em itens ADJACENTES/visíveis
  (cw-row, linha de borda da seção, header).
- SCROLL do catálogo para card de grid é por ÍNDICE de linha, nunca por rect:
  o catálogo registra `registerGridRowScroller` (layout real da célula via
  onLayout do CellRenderer → scrollToOffset; célula não montada → scrollToIndex)
  e o `ensureVisible` do tvNavigation delega pra ele. Rect podre de linha
  virtualizada fazia o scroll ir pro lado ERRADO na transição entre seções
  (bug da TV box/celular). Seção vizinha não montada → foco fica PENDENTE
  (`pendingGridFocus`) e resolve quando os cards registram no `useFocusable`.
- Retomada de vídeo é do ExoPlayer, não de um seek em JS: a `source` do `<Video>`
  leva `startPosition` (ms) e o react-native-video vira
  `player.setMediaSource(source, startPositionMs)` — a mídia é PREPARADA já na
  posição, em vez de bufferizar do zero e receber um seek no `onLoad`. O seek do
  `onLoad` virou rede de segurança (só dispara se o player não chegou perto do
  alvo). E `resumeTargetRef` guarda o ponto ORIGINAL: o retry de erro usava
  `positionRef`, que é 0 quando o erro acontece ANTES do vídeo tocar — em rede
  ruim isso apagava a retomada e o vídeo do Continuar Assistindo recomeçava do
  início. O retry agora usa `max(positionRef, resumeTargetRef)`, nunca regride.
- Modal de INFO tem zonas com navegação por ÍNDICE (`listPos`, `INFO_ZONE_ORDER`
  = close → actions → synopsis → seasons → eplist; a zona ausente é pulada, então
  filme usa `synopsis` e série usa `seasons`/`eplist`): dentro da zona anda por índice, entre
  zonas o salto é determinístico (seasons entra na aba ATIVA), ←→ na lista de
  episódios travam e ↑↓ na fileira sem zona vizinha andam na própria fileira
  (botões empilhados no celular). Uma temporada tem dezenas de episódios —
  medir todos a cada tecla repetiria a lentidão que o grid já resolveu por índice.
  Só o `ensureVisible` mede (1 rect) e centraliza o episódio DENTRO da
  ScrollView da lista (viewport medido no wrapper, não a janela) — sem isso o
  item focado ficava escondido atrás do rodapé fixo de infos. Lista de episódios
  é ScrollView (sem virtualização): altura estimada quebraria essa conta.
- `INFO_SCROLL_ZONES` (sinopse do filme) é zona de UM item que ROLA em vez de
  andar: ↑↓ chamam `scrollPage` do adaptador (85% da viewport) e só saem da zona
  quando ele devolve `false` (chegou no extremo / conteúdo cabe inteiro). O
  `ensureVisible` NÃO centraliza essa zona — o focável é a zona toda, centralizá-lo
  jogaria o texto para o meio ao receber o foco.
- `stackedZone` marca zona da info desenhada EMPILHADA (celular: botões de ação em
  coluna, `stretch`): conta como vertical, então ↑↓ andam ENTRE os botões e só
  trocam de zona no extremo. Sem isso o ↓ saltava para a zona seguinte e o botão
  de baixo ficava inalcançável pelo D-pad.
- `registerScrollContainer` empilha adaptadores por container: dois overlays com o
  MESMO id (ex.: `info-eplist`) → vale o último montado; ao desmontar, o anterior volta.
- Transição de episódio/abertura de vídeo NÃO usa timer fake: o `<Video>` monta
  imediatamente (ExoPlayer bufferiza de verdade atrás do overlay) e o overlay
  sai quando o relógio do vídeo ANDA entre dois onProgress (vídeo tocando de
  fato), com failsafe de 30s. Barra é progresso otimista até 85% + salto a 100%.
- Menu de legendas do player: só a LISTA de faixas rola; o bloco CONFIGURAÇÕES
  (cor/tamanho/posição) fica FIXO embaixo — com o menu inteiro rolável, o
  slider de posição caía fora da dobra e "sumia". A lista NÃO tem altura
  fixa/clamp em JS: o menu tem maxHeight da janela e a ScrollView encolhe por
  flexbox só quando falta espaço (clamp mínimo fixo cortava lista curta).
  D-pad nas listas de faixa (legenda/áudio) rola instantâneo pela posição
  vinda do onLayout de cada linha (rect medido de item clipado pela
  ScrollView não é confiável).
- Barra de seek do player fora do ciclo de foco do modo navegação ('seek' não
  entra em `playerFocusCandidateIds`): ←→ no modo padrão já fazem o seek.
- OK/Enter usa o mesmo grace de soltura dos ↑↓ do player (controles CEC mandam
  PARES down/up segurando o botão): o up só vira tap se nenhum down chegar em
  `HOLD_RELEASE_GRACE_MS` — sem isso o hold-para-excluir do cw abria o vídeo.
  O VaultDialog só aceita OK "fresco" (depois de um up e fora do grace), senão
  o Enter ainda seguro que abriu o diálogo o fechava antes de aparecer; abrir
  diálogo zera o estado de hold do tvNavigation (`setDialogOpen`).
- Borda de foco NUNCA nasce no foco: ela já existe no estilo base (transparente
  ou na cor normal) e o foco só troca a COR; onde a borda foi adicionada, margin
  negativa igual à largura compensa o espaço (net-zero). `tvFocus`/`navRing` com
  `borderWidth` condicional fazia o layout "pular" a cada tecla.
- TODO scroll disparado pela navegação por controle é INSTANTÂNEO
  (`animated:false` — registerScrollContainer, scroller do catálogo, overlays):
  smooth scroll segurava a resposta das teclas em TV box fraca e em firmwares
  com escala de animação 0 (ex.: HY320) virava no-op silencioso. O watchdog que
  detectava animação quebrada foi removido junto (ficou desnecessário). SEM
  clamp de fim de conteúdo em JS (o contentHeight medido fica defasado com
  seção recém-montada e cortava o scroll antes do máximo — o nativo clampa
  sozinho); viewport nula cai na janela inteira. Segurar a seta REPETE o
  movimento no ritmo do MOVE_THROTTLE_MS.

## Checagens

- `npx tsc --noEmit` — deve passar limpo.
- Host do servidor: `src/constants/appConfig.ts` (movie.cutwise.site, igual ao TWA antigo).
