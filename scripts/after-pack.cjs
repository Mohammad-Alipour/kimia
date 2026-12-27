/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder afterPack CommonJS hook */
// electron-builder afterPack hook: free Ad-hoc signing for default open-source releases.
// When KIMIA_ENABLE_DEVELOPER_ID=1 is set (future Developer ID mode), this hook leaves signing
// to electron-builder's Developer ID identity and notarization pipeline.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // Remove unused electron-updater/Squirrel feed files so bundles contain only the custom updater.
  const appNameForCleanup = `${context.packager.appInfo.productFilename}.app`;
  const resDir = path.join(context.appOutDir, appNameForCleanup, 'Contents', 'Resources');
  for (const stale of ['app-update.yml', 'latest-mac.yml']) {
    fs.rmSync(path.join(resDir, stale), { force: true });
  }
  if (process.env.KIMIA_ENABLE_DEVELOPER_ID === '1' || process.env.KIMIA_ADHOC_SIGN === '0') return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  if (!fs.existsSync(appPath)) throw new Error(`after-pack: app bundle not found at ${appPath}`);

  const bundleId = context.packager.appInfo.id || 'ai.kimibot.desktop';
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', bundleId, appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  console.log(`after-pack: Ad-hoc signed and verified ${appName} (identifier=${bundleId})`);
};
