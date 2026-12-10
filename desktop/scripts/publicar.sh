#!/usr/bin/env bash
# Publica uma versão do Vault na loja app.cutwise.site (único lugar de download do app):
# copia versions/<plataforma>/vault<versão>.<ext> para o SFTPGo (Appliance-Vault/<plataforma>).
# Não reinicia nada: a loja entrega a versão nova na hora e os apps abertos se atualizam sozinhos.
#
#   desktop/scripts/publicar.sh            publica a versão atual (Cargo.toml / package.json)
#   desktop/scripts/publicar.sh 1.2.0      publica essa versão (de versions/desktop/)
set -euo pipefail
RAIZ=$(cd "$(dirname "$(readlink -f "$0")")/../.." && pwd)
PLAT=desktop
PASTA=/mnt/storagebox/sftpgo/gustavo/Appliance-Vault/$PLAT
SITE=https://app.cutwise.site/vault
SERVIDOR=root@162.55.56.205

VERSAO=${1:-$(sed -n 's/^version *= *"\(.*\)"/\1/p' "$RAIZ/desktop/Cargo.toml" | head -1)}
ARQ="$RAIZ/versions/$PLAT/vault$VERSAO.exe"
[ -f "$ARQ" ] || { echo "não achei versions/$PLAT/$(basename "$ARQ") (rode o build de release)" >&2; exit 1; }

echo "==> publicando Vault $PLAT $VERSAO em $SERVIDOR:$PASTA"
ssh "$SERVIDOR" "mkdir -p '$PASTA'"
# sobe com nome temporário e só ganha o nome final no fim (a loja nunca serve arquivo pela metade)
n=$(basename "$ARQ")
rsync -t --partial --info=progress2 "$ARQ" "$SERVIDOR:$PASTA/.$n.parte"
ssh "$SERVIDOR" "chown 1000:1000 '$PASTA/.$n.parte' && mv -f '$PASTA/.$n.parte' '$PASTA/$n'"
echo "==> ok. Na loja (aparece em ~15 s):"
sleep 16
curl -s "$SITE/api/latest?platform=$PLAT"; echo
