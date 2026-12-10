# VAULT — App nativo Android (React Native)

Migração completa do frontend Next.js do VAULT para React Native, mantendo o backend,
as APIs, o protocolo WebSocket, a autenticação e toda a lógica existentes.

## O que está incluído

- **Login** por usuário/senha e por **QR Code** (host exibe QR; o celular escaneia e
  aprova via deep link `https://<host>/qr/<id>` que abre o app).
- **Catálogo** com carregamento progressivo (SSE `cats → basic → meta* → done`),
  seções por categoria, divisor de assistidos, busca com debounce e abas/select
  responsivos — mesma lógica do web.
- **Continuar assistindo** com long-press (toque ou OK do controle) para remover.
- **Tela de informações** (backdrop desfocado, chips de áudio/legenda, lista de
  episódios com marcar visto/temporada).
- **Player** (react-native-video/ExoPlayer): MP4 + HLS, múltiplas faixas de áudio,
  legendas com cor/tamanho/posição configuráveis (renderização JS idêntica ao ::cue
  estilizado do web), gestos de swipe (volume/seek), duplo-toque para fullscreen,
  transição entre episódios com preload, tela de fim de episódio com contagem,
  velocidade de download/buffer, retry de erro e recuperação de stall.
- **Fullscreen automático** (imersivo + paisagem) sempre que o player abre — sem
  prompt do navegador; comandos de fullscreen via WebSocket também são diretos.
- **Painel administrativo** completo (usuários, permissões por pasta/vídeo,
  biblioteca, episódios, tags, imagens TMDB, reprocessar, não-processados).
- **Controle remoto via WebSocket** com o MESMO protocolo do servidor:
  o app funciona como **Host** e como **Controller** (sessões, seek, play/pause,
  volume, legenda/áudio, configuração de legenda, trocar/fechar vídeo).
- **Navegação de TV** reimplementada com o mesmo algoritmo espacial
  (nearest-neighbor/Minkowski, frustum de 45°, containers hierárquicos, traps de
  login/info, cw-row presa no eixo X, memória de foco, long-press de OK).
- **Preferências** sincronizadas com o servidor (`/api/prefs`) + cache local.

## Removido em relação ao web (por especificação)

- Botão de acesso ao Storage Console (MinIO) e o gate exclusivamente web.
- Botão "Limpar cache" (não existe SW/cache de app no nativo).
- Prompt de tela cheia (sem limitação de gesto no app nativo).

## Configuração do servidor

Host configurado em src/constants/appConfig.ts
(`movie.cutwise.site`, mesmo host do TWA original — o roteamento pro/delux por
medição de banda continua funcionando).

## Desenvolvimento

Comandos prontos para testar em cada formato (o script cria o emulador se precisar,
espera o boot e instala o app com Metro/hot reload):

```bash
npm run dev:phone     # SÓ sobe o emulador de celular (Pixel 5), sem instalar nada
npm run dev:tv        # SÓ sobe o emulador 1920x1080 com densidade de TV
npm run dev:phonefull # sobe o emulador E compila/instala/abre o app (+ Metro)
npm run dev:tvfull    # idem para a TV
npm run dev:device    # compila/instala em dispositivo real via adb (USB ou "adb connect <ip-da-tv>:5555")
npm run dev           # só o Metro (quando o app já está instalado)
npm run typecheck     # tsc --noEmit
npm run apk           # build release (mesmo do bloco Build abaixo)
```

No emulador de TV, as **setas do teclado = D-pad** e **Enter = OK** do controle —
dá para testar toda a navegação de TV sem o aparelho. `R R` recarrega o JS e
`Ctrl+M` abre o menu de dev do React Native.

## Build

```bash
npm install
cd android
./gradlew assembleRelease
# APK: android/app/build/outputs/apk/release/app-release.apk
```

Requisitos: JDK 17+ (configurado em `android/gradle.properties`), Android SDK
(caminho em `android/local.properties`).
