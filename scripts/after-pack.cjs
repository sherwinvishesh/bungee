// electron-builder afterPack hook: runs after the app is assembled, before it is signed.
// Removes the permission descriptions Electron ships for things Bungee never uses,
// so macOS has no reason to offer them. Copies in the speech library's
// node_modules, which electron-builder leaves out of extraResources.

const { execFileSync } = require('node:child_process');
const { cpSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');

const UNUSED = ['NSCameraUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription'];

exports.default = async function afterPack(context) {
  const speech = resolve(__dirname, '..', 'build', 'speech', 'node_modules');
  if (existsSync(speech)) {
    const resources = context.electronPlatformName === 'darwin' ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : join(context.appOutDir, 'resources');
    cpSync(speech, join(resources, 'speech', 'node_modules'), { recursive: true, verbatimSymlinks: true });
  }
  if (context.electronPlatformName !== 'darwin') return;
  const plist = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Info.plist');
  for (const key of UNUSED) {
    try {
      execFileSync('plutil', ['-remove', key, plist], { stdio: 'ignore' });
    } catch {
      // Not present.
    }
  }
};
