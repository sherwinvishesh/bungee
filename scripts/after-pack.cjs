// electron-builder afterPack hook: runs after the app is assembled, before it is signed.
// Removes the permission descriptions Electron ships for things Bungee never uses,
// so macOS has no reason to offer them.

const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

const UNUSED = ['NSCameraUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription'];

exports.default = async function afterPack(context) {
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
