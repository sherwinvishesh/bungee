// Apps the gate and the privacy filter treat specially. Matched on the app id
// (bundle id, executable or desktop id, case ignored) or on the app's name.

export interface AppRef {
  appId?: string;
  name?: string;
}

export interface AppEntry {
  name: string;
  ids: string[];
}

/** Password managers and key stores. Never acted in, and removed from everything sent to a model. */
export const DEFAULT_EXCLUDED_APPS: AppEntry[] = [
  { name: '1Password', ids: ['com.1password.1password', 'com.agilebits.onepassword7', 'com.agilebits.onepassword-osx', '1password.exe', '1password'] },
  { name: 'Bitwarden', ids: ['com.bitwarden.desktop', 'bitwarden.exe', 'bitwarden'] },
  { name: 'KeePassXC', ids: ['org.keepassxc.keepassxc', 'keepassxc.exe', 'org.keepassxc.KeePassXC'] },
  { name: 'KeePass', ids: ['keepass.exe'] },
  { name: 'Dashlane', ids: ['com.dashlane.dashlanephonefinal', 'dashlane.exe'] },
  { name: 'LastPass', ids: ['com.lastpass.lastpassmacdesktop', 'lastpass.exe'] },
  { name: 'Enpass', ids: ['in.sinew.enpass-desktop', 'enpass.exe'] },
  { name: 'Proton Pass', ids: ['me.proton.pass.electron', 'proton pass.exe'] },
  { name: 'Keeper', ids: ['com.keepersecurity.passwordmanager', 'keeperpasswordmanager.exe'] },
  { name: 'Keychain Access', ids: ['com.apple.keychainaccess'] },
  { name: 'Passwords', ids: ['com.apple.passwords'] },
  { name: 'Seahorse', ids: ['org.gnome.seahorse', 'org.gnome.seahorse.application', 'seahorse'] },
  { name: 'KWalletManager', ids: ['org.kde.kwalletmanager5', 'org.kde.kwalletmanager', 'kwalletmanager5'] },
  { name: 'Credential Manager', ids: ['credentialuibroker.exe'] },
];

/** OS permission, security and elevation prompts. Never clicked. */
export const SYSTEM_PROMPT_APPS: AppEntry[] = [
  { name: 'SecurityAgent', ids: ['com.apple.securityagent'] },
  { name: 'CoreServicesUIAgent', ids: ['com.apple.coreservices.uiagent'] },
  { name: 'UserNotificationCenter', ids: ['com.apple.usernotificationcenter'] },
  { name: 'Privacy prompt', ids: ['com.apple.tccd', 'com.apple.universalaccessauthwarn'] },
  { name: 'User Account Control', ids: ['consent.exe'] },
  { name: 'Windows Security', ids: ['securityhealthhost.exe', 'securityhealthui.exe', 'windowsdefender'] },
  { name: 'polkit', ids: ['polkit-gnome-authentication-agent-1', 'org.kde.polkit-kde-authentication-agent-1', 'polkit-kde-authentication-agent-1', 'lxpolkit', 'mate-polkit'] },
];

/** Typing into these runs commands. */
export const TERMINAL_APPS: AppEntry[] = [
  { name: 'Terminal', ids: ['com.apple.terminal'] },
  { name: 'iTerm', ids: ['com.googlecode.iterm2'] },
  { name: 'Warp', ids: ['dev.warp.warp-stable', 'dev.warp.warp', 'warp.exe'] },
  { name: 'Ghostty', ids: ['com.mitchellh.ghostty', 'ghostty'] },
  { name: 'kitty', ids: ['net.kovidgoyal.kitty', 'kitty'] },
  { name: 'Alacritty', ids: ['org.alacritty', 'io.alacritty', 'alacritty', 'alacritty.exe'] },
  { name: 'WezTerm', ids: ['com.github.wez.wezterm', 'org.wezfurlong.wezterm', 'wezterm-gui.exe'] },
  { name: 'Hyper', ids: ['co.zeit.hyper', 'hyper.exe'] },
  { name: 'Windows Terminal', ids: ['windowsterminal.exe', 'microsoft.windowsterminal'] },
  { name: 'Command Prompt', ids: ['cmd.exe', 'conhost.exe'] },
  { name: 'PowerShell', ids: ['powershell.exe', 'pwsh.exe', 'powershell_ise.exe'] },
  { name: 'GNOME Terminal', ids: ['org.gnome.terminal', 'gnome-terminal', 'gnome-terminal-server'] },
  { name: 'Console', ids: ['org.gnome.console', 'kgx'] },
  { name: 'Konsole', ids: ['org.kde.konsole', 'konsole'] },
  { name: 'xterm', ids: ['xterm', 'uxterm'] },
  { name: 'Tilix', ids: ['com.gexperts.tilix', 'tilix'] },
  { name: 'foot', ids: ['foot', 'footclient'] },
  { name: 'XFCE Terminal', ids: ['xfce4-terminal'] },
];

/** In these, Enter usually sends. */
export const MESSAGING_APPS: AppEntry[] = [
  { name: 'Messages', ids: ['com.apple.mobilesms'] },
  { name: 'Mail', ids: ['com.apple.mail'] },
  { name: 'Slack', ids: ['com.tinyspeck.slackmacgap', 'slack.exe', 'slack', 'com.slack.slack'] },
  { name: 'Discord', ids: ['com.hnc.discord', 'discord.exe', 'discord', 'com.discordapp.discord'] },
  { name: 'Microsoft Teams', ids: ['com.microsoft.teams', 'com.microsoft.teams2', 'ms-teams.exe', 'teams.exe'] },
  { name: 'WhatsApp', ids: ['net.whatsapp.whatsapp', 'desktop.whatsapp', 'whatsapp.exe', '5319275a.whatsappdesktop'] },
  { name: 'Telegram', ids: ['ru.keepcoder.telegram', 'org.telegram.desktop', 'telegram.exe', 'telegramdesktop'] },
  { name: 'Signal', ids: ['org.whispersystems.signal-desktop', 'signal.exe', 'signal-desktop', 'org.signal.signal'] },
  { name: 'Outlook', ids: ['com.microsoft.outlook', 'outlook.exe', 'olk.exe'] },
  { name: 'Thunderbird', ids: ['org.mozilla.thunderbird', 'thunderbird.exe', 'thunderbird', 'net.thunderbird.thunderbird'] },
  { name: 'Zoom', ids: ['us.zoom.xos', 'zoom.exe', 'zoom'] },
  { name: 'Messenger', ids: ['com.facebook.archon', 'messenger.exe'] },
  { name: 'Skype', ids: ['com.skype.skype', 'skype.exe'] },
  { name: 'Element', ids: ['im.riot.app', 'element.exe', 'im.riot.riot'] },
  { name: 'Evolution', ids: ['org.gnome.evolution', 'evolution'] },
];

/** Web pages can be anything, so text boxes in them are treated like messaging. */
export const BROWSERS: AppEntry[] = [
  { name: 'Safari', ids: ['com.apple.safari', 'com.apple.safaritechnologypreview'] },
  { name: 'Google Chrome', ids: ['com.google.chrome', 'com.google.chrome.canary', 'chrome.exe', 'google-chrome', 'com.google.chrome.beta'] },
  { name: 'Chromium', ids: ['org.chromium.chromium', 'chromium', 'chromium-browser'] },
  { name: 'Firefox', ids: ['org.mozilla.firefox', 'org.mozilla.firefoxdeveloperedition', 'firefox.exe', 'firefox', 'org.mozilla.nightly'] },
  { name: 'Microsoft Edge', ids: ['com.microsoft.edgemac', 'msedge.exe', 'microsoft-edge'] },
  { name: 'Brave', ids: ['com.brave.browser', 'brave.exe', 'brave-browser'] },
  { name: 'Arc', ids: ['company.thebrowser.browser'] },
  { name: 'Opera', ids: ['com.operasoftware.opera', 'opera.exe', 'opera'] },
  { name: 'Vivaldi', ids: ['com.vivaldi.vivaldi', 'vivaldi.exe', 'vivaldi'] },
  { name: 'Orion', ids: ['com.kagi.kagimacos'] },
  { name: 'Zen', ids: ['app.zen-browser.zen', 'zen.exe'] },
  { name: 'Epiphany', ids: ['org.gnome.epiphany'] },
];

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

export function appMatches(app: AppRef | null | undefined, list: AppEntry[]): AppEntry | null {
  if (!app) return null;
  const id = norm(app.appId);
  const name = norm(app.name);
  for (const e of list) {
    if (id && e.ids.some((x) => x.toLowerCase() === id)) return e;
    if (name && norm(e.name) === name) return e;
  }
  return null;
}

/** Turns a person's own exclusions ("Banking", "com.example.app") into entries. */
export function userExclusions(items: string[]): AppEntry[] {
  return items.filter((s) => s.trim()).map((s) => ({ name: s.trim(), ids: [s.trim()] }));
}

/** Where the delete key moves real files, so it is asked about. */
export const FILE_MANAGERS: AppEntry[] = [
  { name: 'Finder', ids: ['com.apple.finder'] },
  { name: 'File Explorer', ids: ['explorer.exe'] },
  { name: 'Files', ids: ['org.gnome.nautilus', 'nautilus'] },
  { name: 'Dolphin', ids: ['org.kde.dolphin', 'dolphin'] },
];

/** Where privacy and security switches live; those are the person's to flip. */
export const SETTINGS_APPS: AppEntry[] = [
  { name: 'System Settings', ids: ['com.apple.systempreferences', 'com.apple.settings'] },
  { name: 'Settings', ids: ['systemsettings.exe', 'immersivecontrolpanel', 'gnome-control-center', 'org.gnome.settings', 'systemsettings'] },
];
