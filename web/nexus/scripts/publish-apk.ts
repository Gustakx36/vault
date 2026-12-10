import fs from 'fs';
import path from 'path';

// Pasta "files" do storage (Home > Vault do SFTPGo). Dentro do container: /vault-storage;
// no host: STORAGE_ROOT=/mnt/storagebox/sftpgo/gustavo/Vault npx tsx scripts/publish-apk.ts …
const FILES_DIR = path.join(process.env.STORAGE_ROOT || '/vault-storage', 'files');
// Mesmo padrão de src/utils/appVersion.ts: o nome do arquivo carrega a versão.
const VERSIONED_APK_PATTERN = /^vault(\d+(?:\.\d+)*)\.apk$/i;

async function publishApk(): Promise<void> {
  const apkPath = process.argv[2];
  if (!apkPath) {
    console.error('uso: publish-apk.ts <caminho de vault{versão}.apk> (ex.: vault1.3.apk)');
    process.exit(1);
  }

  const objectName = path.basename(apkPath);
  const match = VERSIONED_APK_PATTERN.exec(objectName);
  if (!match) {
    console.error(`[publish-apk] nome inválido: ${objectName} — esperado vault{versão}.apk (ex.: vault1.3.apk)`);
    process.exit(1);
  }
  if (!fs.existsSync(apkPath)) {
    console.error(`[publish-apk] arquivo não encontrado: ${apkPath}`);
    process.exit(1);
  }

  await fs.promises.mkdir(FILES_DIR, { recursive: true });
  const destination = path.join(FILES_DIR, objectName);
  const tempDestination = path.join(FILES_DIR, `.vault-tmp-${process.pid}-${objectName}`);
  await fs.promises.copyFile(apkPath, tempDestination);
  await fs.promises.rename(tempDestination, destination);
  console.log(`[publish-apk] versão ${match[1]} publicada em ${destination}`);
}

publishApk().catch((error) => {
  console.error('[publish-apk] falha:', error);
  process.exit(1);
});
