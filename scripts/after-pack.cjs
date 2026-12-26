// electron-builder afterPack hook: runs after the app is assembled, before it is signed.
// Removes the permission descriptions Electron ships for things Bungee never uses,
// so macOS has no reason to offer them. Copies in the speech library's
// node_modules, which electron-builder leaves out of extraResources.

const { execFileSync } = require('node:child_process');
const { cpSync, existsSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');

const UNUSED = ['NSCameraUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription'];

exports.default = async function afterPack(context) {
  const windows = context.electronPlatformName === 'win32';
  const speech = resolve(__dirname, '..', 'build', windows ? 'speech-windows' : context.electronPlatformName === 'linux' ? `speech-linux-${context.arch === 3 ? 'arm64' : 'x64'}` : 'speech', 'node_modules');
  if (existsSync(speech)) {
    const resources = context.electronPlatformName === 'darwin' ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : join(context.appOutDir, 'resources');
    cpSync(speech, join(resources, 'speech', 'node_modules'), { recursive: true, verbatimSymlinks: true });
  }
  // Electron's own sample app, which nothing opens.
  if (context.electronPlatformName !== 'darwin') rmSync(join(context.appOutDir, 'resources', 'default_app.asar'), { force: true });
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
