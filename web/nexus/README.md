# VAULT v2 — nexus.cutwise.site

Migração completa do VAULT (Express + SQLite + HTML único) para **Next.js 15 + TypeScript + PostgreSQL (Prisma)**, com arquivos do app na pasta **Home > Vault do SFTPGo**, orquestrado por Docker Compose.

## Arquitetura

```
v2/
├── server.ts               Servidor custom (Next.js + WebSocket /ws)
├── app/                    Route Handlers (contratos idênticos ao server.js original) + página SPA
├── src/
│   ├── constants/          Categorias, config, formatos, provedores, playback
│   ├── types/              Tipos compartilhados
│   ├── models/             Estado central do frontend (vaultAppState)
│   ├── controllers/        Orquestração (frontend controllers + controller de imagem)
│   ├── services/           Toda comunicação externa (Postgres via repositories, storage em disco/SFTPGo, TMDB/OMDb/Jikan, scan do NAS, WS sessions)
│   ├── repositories/       Acesso a dados (Prisma) — única camada que toca o banco
│   ├── components/         Views React (login, catálogo, info, player, admin, controle remoto)
│   ├── hooks/              useVaultState, useTvNavigation
│   └── utils/              Formatadores, parser de episódios, scroll lock, confirm dialog
├── prisma/                 Schema + migrations versionadas
├── scripts/                Migração de dados legados (SQLite→Postgres) + publish-apk
├── deploy/                 Config nginx do host para nexus.cutwise.site
└── docker-compose.yml      app + postgres (+ db-migrate + data-migration)
```

## Variáveis de ambiente

Copie `.env.example` para `.env` e preencha. Cada variável está documentada no próprio `.env.example`. Segredos (JWT_SECRET, POSTGRES_PASSWORD) devem ser gerados com `openssl rand -hex 24`/`-hex 32` — nunca placeholders.

## Comandos

```bash
# Build + subir todo o ambiente (app + postgres; migrations aplicadas automaticamente)
docker compose up -d --build

# Migrar dados legados (../data/vault.db, ../data/posters, ../data/vault.apk) — uma vez
docker compose --profile migration run --rm data-migration

# Logs / status / parar
docker compose logs -f app
docker compose ps
docker compose down            # (volume nomeado vault_postgres_data é preservado)
```

Portas no host (ajustáveis via `.env`): app `3002`, Postgres `5433`.

## Testes

```bash
# Unitários (services/utils, sem dependências externas)
docker run --rm -v "$PWD":/app -w /app node:20-alpine npx vitest run tests/unit

# Integração (exigem o stack do compose rodando: Postgres + app reais + pasta Vault montada)
docker run --rm --network host -v "$PWD":/app -w /app node:20-alpine npx vitest run tests/integration --no-file-parallelism
```

## Domínio — nexus.cutwise.site

1. **DNS (manual, Cloudflare)**: criar registro para `nexus.cutwise.site` apontando para este servidor (mesmo destino de `movie.cutwise.site`).
2. Instalar o site no nginx do host:
   ```bash
   cp deploy/nginx-nexus.cutwise.site.conf /etc/nginx/sites-available/nexus.cutwise.site
   ln -s /etc/nginx/sites-available/nexus.cutwise.site /etc/nginx/sites-enabled/
   nginx -t && systemctl reload nginx
   ```
3. HTTPS (após o DNS resolver): `certbot --nginx -d nexus.cutwise.site` (padrão já usado pelos demais subdomínios deste host).

O proxy repassa `/ws` com upgrade de WebSocket e streaming sem buffering (mesmo padrão do site movie.cutwise.site).

## Storage — SFTPGo (Home > Vault)

Posters, backdrops, stills de episódios (`posters/`) e builds do app (`files/`) ficam em arquivos comuns na pasta `Vault` do usuário `gustavo` no SFTPGo (`/mnt/storagebox/sftpgo/gustavo/Vault`). Dá para ver e trocar tudo pelo SFTPGo (web em `/share` ou SFTP na porta 2022). Os filmes **não** ficam aqui: continuam no `MEDIA_ROOT` (`/mnt/storagebox/Jellifyn`).

Publicar um APK manualmente no host: `STORAGE_ROOT=/mnt/storagebox/sftpgo/gustavo/Vault npx tsx scripts/publish-apk.ts vault4.7.apk` (ou só copiar o arquivo para `Vault/files/` pelo SFTPGo).

### Botão Storage (admin only) → SFTPGo já logado

Botão **Storage** no header (visível só para admin) → `POST /admin/storage/console-access` emite um link de uso único (`/storage-gate/<token>`, expira em 60s, queimado na primeira troca) → o gate faz login no web client do SFTPGo pelo servidor com `SFTPGO_CONSOLE_USER`/`SFTPGO_CONSOLE_PASSWORD`, entrega o cookie de sessão do SFTPGo (`jwt`, HttpOnly/Secure, Path=/share/web/client) e redireciona para a Home do SFTPGo (`/share/web/client/files?path=/`; ajustável em `SFTPGO_CONSOLE_START_PATH`). **Só esse caminho faz login automático**: qualquer outro acesso ao `/share` continua pedindo usuário e senha do SFTPGo. Sem credenciais configuradas (ou se o login falhar) o gate redireciona para a tela de login normal.

O SFTPGo amarra a sessão ao IP de origem que ele enxerga, então o login do gate passa pelo mesmo nginx que o navegador usa (`extra_hosts: nexus.cutwise.site:host-gateway` no compose).

## Paridade com o app original

- Todos os endpoints do `server.js` mantidos com os mesmos paths e contratos (`/auth/*`, `/api/*`, `/admin/*`, `/stream|hls|subtitle/:type/*`, `/poster`, `/backdrop`, `/probe`, `/history`, `/download/app`, WS `/ws`).
- Frontend recriado em componentes React preservando fluxos, CSS integral e navegação por controle remoto (TV nav).
- Persistência: SQLite → PostgreSQL (Prisma, migrations versionadas). Arquivos gravados pelo app (cache de posters/stills, APK/EXE) → `VAULT_STORAGE_HOST_DIR` (`/mnt/storagebox/sftpgo/gustavo/Vault`, subpastas `posters/` e `files/`), montada no container como `/vault-storage` e servida pelo app.
- Mídia do NAS continua como bind-mount read-only (`MEDIA_ROOT`).
