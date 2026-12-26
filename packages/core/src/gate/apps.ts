// Apps the gate and the privacy filter treat specially. Matched on the app id
// (bundle id, executable or desktop id, case ignored) or on the app's name.

export interface AppRef {
  appId?: string;
  name?: string;
  /** Every other name the system has for it. */
  aliases?: string[];
}

export interface AppEntry {
  name: string;
  ids: string[];
  /** Why it is on the list. */
  why: string;
}

/** Password managers and key stores. Never acted in, and removed from everything sent to a model. */
export const DEFAULT_EXCLUDED_APPS: AppEntry[] = [
  { name: '1Password', ids: ['com.1password.1password', 'com.agilebits.onepassword7', 'com.agilebits.onepassword-osx', '1password.exe', '1password'], why: 'Holds every login the person has.' },
  { name: 'Bitwarden', ids: ['com.bitwarden.desktop', 'bitwarden.exe', 'bitwarden'], why: 'Holds every login the person has.' },
  { name: 'KeePassXC', ids: ['org.keepassxc.keepassxc', 'keepassxc.exe', 'org.keepassxc.KeePassXC'], why: 'Opens a local password database.' },
  { name: 'KeePass', ids: ['keepass.exe'], why: 'Opens a local password database.' },
  { name: 'Dashlane', ids: ['com.dashlane.dashlanephonefinal', 'dashlane.exe'], why: 'Holds logins and payment cards.' },
  { name: 'LastPass', ids: ['com.lastpass.lastpassmacdesktop', 'lastpass.exe'], why: 'Holds every login the person has.' },
  { name: 'Enpass', ids: ['in.sinew.enpass-desktop', 'enpass.exe'], why: 'Holds logins and scanned documents.' },
  { name: 'Proton Pass', ids: ['me.proton.pass.electron', 'proton pass.exe'], why: 'Holds logins and one-time codes.' },
  { name: 'Keeper', ids: ['com.keepersecurity.passwordmanager', 'keeperpasswordmanager.exe'], why: 'Holds logins and shared company secrets.' },
  { name: 'Keychain Access', ids: ['com.apple.keychainaccess'], why: 'Shows the passwords and certificates macOS stores.' },
  { name: 'Passwords', ids: ['com.apple.passwords'], why: 'Shows the passwords and passkeys macOS stores.' },
  { name: 'Seahorse', ids: ['org.gnome.seahorse', 'org.gnome.seahorse.application', 'seahorse'], why: 'Shows the passwords and keys GNOME stores.' },
  { name: 'KWalletManager', ids: ['org.kde.kwalletmanager5', 'org.kde.kwalletmanager', 'kwalletmanager5'], why: 'Shows the passwords KDE stores.' },
  { name: 'Credential Manager', ids: ['credentialuibroker.exe'], why: 'Asks for and shows Windows credentials.' },
];

/** OS permission, security and elevation prompts. Never clicked. */
export const SYSTEM_PROMPT_APPS: AppEntry[] = [
  { name: 'SecurityAgent', ids: ['com.apple.securityagent'], why: 'Asks for the Mac password.' },
  { name: 'CoreServicesUIAgent', ids: ['com.apple.coreservices.uiagent'], why: 'Asks whether to open something downloaded.' },
  { name: 'UserNotificationCenter', ids: ['com.apple.usernotificationcenter'], why: 'Shows system alerts that ask for a decision.' },
  { name: 'Privacy prompt', ids: ['com.apple.tccd', 'com.apple.universalaccessauthwarn'], why: 'Asks whether an app may use the screen, files, camera or microphone.' },
  { name: 'User Account Control', ids: ['consent.exe'], why: 'Asks to run something as administrator.' },
  { name: 'Windows Security', ids: ['securityhealthhost.exe', 'securityhealthui.exe', 'sechealthui.exe', 'windowsdefender'], why: 'Turns virus protection on and off.' },
  { name: 'polkit', ids: ['polkit-gnome-authentication-agent-1', 'org.kde.polkit-kde-authentication-agent-1', 'polkit-kde-authentication-agent-1', 'polkit-mate-authentication-agent-1', 'lxpolkit', 'mate-polkit', 'xfce-polkit', 'lxqt-policykit-agent'], why: 'Asks for the administrator password on Linux.' },
  { name: 'Linux key prompt', ids: ['gcr-prompter', 'pinentry', 'pinentry-gtk-2', 'pinentry-gnome3', 'pinentry-qt', 'pinentry-qt5', 'pinentry-qt6', 'pinentry-x11', 'pinentry-fltk', 'org.gnupg.pinentry-qt', 'org.gnupg.pinentry-qt5', 'gnome-keyring-ask', 'ssh-askpass', 'ksshaskpass', 'kwalletd5', 'kwalletd6', 'ksecretd', 'kdesu', 'gksu'], why: 'Asks for the password of a key or a keyring.' },
  { name: 'Linux desktop prompt', ids: ['gnome-shell', 'cinnamon', 'kscreenlocker_greet', 'xdg-desktop-portal', 'xdg-desktop-portal-gnome', 'xdg-desktop-portal-gtk', 'xdg-desktop-portal-kde', 'xdg-desktop-portal-lxqt', 'xdg-desktop-portal-xapp', 'xdg-desktop-portal-cosmic', 'xdg-desktop-portal-wlr', 'xdg-desktop-portal-hyprland', 'hyprland-share-picker'], why: 'Asks whether an app may use the screen, the camera or files.' },
];

/** Typing into these runs commands. */
export const TERMINAL_APPS: AppEntry[] = [
  { name: 'Terminal', ids: ['com.apple.terminal'], why: "The Mac's own command line." },
  { name: 'iTerm', ids: ['com.googlecode.iterm2'], why: 'A command line.' },
  { name: 'Warp', ids: ['dev.warp.warp-stable', 'dev.warp.warp', 'warp.exe'], why: 'A command line that also runs suggested commands.' },
  { name: 'Ghostty', ids: ['com.mitchellh.ghostty', 'ghostty'], why: 'A command line.' },
  { name: 'kitty', ids: ['net.kovidgoyal.kitty', 'kitty'], why: 'A command line.' },
  { name: 'Alacritty', ids: ['org.alacritty', 'io.alacritty', 'alacritty', 'alacritty.exe'], why: 'A command line.' },
  { name: 'WezTerm', ids: ['com.github.wez.wezterm', 'org.wezfurlong.wezterm', 'wezterm-gui.exe'], why: 'A command line.' },
  { name: 'Hyper', ids: ['co.zeit.hyper', 'hyper.exe'], why: 'A command line.' },
  { name: 'Windows Terminal', ids: ['windowsterminal.exe', 'microsoft.windowsterminal'], why: 'A command line that hosts several shells.' },
  { name: 'Command Prompt', ids: ['cmd.exe', 'conhost.exe'], why: 'The older Windows command line.' },
  { name: 'PowerShell', ids: ['powershell.exe', 'pwsh.exe', 'powershell_ise.exe'], why: 'A command line that can change Windows itself.' },
  { name: 'GNOME Terminal', ids: ['org.gnome.terminal', 'gnome-terminal', 'gnome-terminal-server'], why: 'A command line.' },
  { name: 'Console', ids: ['org.gnome.console', 'kgx'], why: "GNOME's newer command line." },
  { name: 'Konsole', ids: ['org.kde.konsole', 'konsole'], why: "KDE's command line." },
  { name: 'xterm', ids: ['xterm', 'uxterm'], why: 'A command line.' },
  { name: 'Tilix', ids: ['com.gexperts.tilix', 'tilix'], why: 'A command line.' },
  { name: 'foot', ids: ['foot', 'footclient'], why: 'A command line.' },
  { name: 'XFCE Terminal', ids: ['xfce4-terminal'], why: 'A command line.' },
];

/** In these, Enter usually sends. */
export const MESSAGING_APPS: AppEntry[] = [
  { name: 'Messages', ids: ['com.apple.mobilesms'], why: 'Enter sends a text to a real person.' },
  { name: 'Mail', ids: ['com.apple.mail'], why: 'A shortcut or one button sends to real people.' },
  { name: 'Slack', ids: ['com.tinyspeck.slackmacgap', 'slack.exe', 'slack', 'com.slack.slack'], why: 'Enter posts to a channel or a person.' },
  { name: 'Discord', ids: ['com.hnc.discord', 'discord.exe', 'discord', 'com.discordapp.discord'], why: 'Enter posts to a channel or a person.' },
  { name: 'Microsoft Teams', ids: ['com.microsoft.teams', 'com.microsoft.teams2', 'ms-teams.exe', 'teams.exe'], why: 'Enter posts to a chat or a channel.' },
  { name: 'WhatsApp', ids: ['net.whatsapp.whatsapp', 'desktop.whatsapp', 'whatsapp.exe', '5319275a.whatsappdesktop'], why: 'Enter sends to a real person or group.' },
  { name: 'Telegram', ids: ['ru.keepcoder.telegram', 'org.telegram.desktop', 'telegram.exe', 'telegramdesktop'], why: 'Enter sends to a real person or group.' },
  { name: 'Signal', ids: ['org.whispersystems.signal-desktop', 'signal.exe', 'signal-desktop', 'org.signal.signal'], why: 'Enter sends to a real person or group.' },
  { name: 'Outlook', ids: ['com.microsoft.outlook', 'outlook.exe', 'olk.exe'], why: 'A shortcut or one button sends to real people.' },
  { name: 'Thunderbird', ids: ['org.mozilla.thunderbird', 'thunderbird.exe', 'thunderbird', 'net.thunderbird.thunderbird'], why: 'A shortcut or one button sends to real people.' },
  { name: 'Zoom', ids: ['us.zoom.xos', 'zoom.exe', 'zoom'], why: 'Enter sends to everyone in the meeting chat.' },
  { name: 'Messenger', ids: ['com.facebook.archon', 'messenger.exe'], why: 'Enter sends to a real person or group.' },
  { name: 'Skype', ids: ['com.skype.skype', 'skype.exe'], why: 'Enter sends, and one button starts a call.' },
  { name: 'Element', ids: ['im.riot.app', 'element.exe', 'im.riot.riot'], why: 'Enter posts to a room or a person.' },
  { name: 'Evolution', ids: ['org.gnome.evolution', 'evolution'], why: 'A shortcut or one button sends to real people.' },
];

/** Web pages can be anything, so text boxes in them are treated like messaging. */
export const BROWSERS: AppEntry[] = [
  { name: 'Safari', ids: ['com.apple.safari', 'com.apple.safaritechnologypreview'], why: 'Shows any site, chats and shops included.' },
  { name: 'Google Chrome', ids: ['com.google.chrome', 'com.google.chrome.canary', 'chrome.exe', 'google-chrome', 'com.google.chrome.beta'], why: 'Shows any site, chats and shops included.' },
  { name: 'Chromium', ids: ['org.chromium.chromium', 'chromium', 'chromium-browser'], why: 'Shows any site, chats and shops included.' },
  { name: 'Firefox', ids: ['org.mozilla.firefox', 'org.mozilla.firefoxdeveloperedition', 'firefox.exe', 'firefox', 'org.mozilla.nightly'], why: 'Shows any site, chats and shops included.' },
  { name: 'Microsoft Edge', ids: ['com.microsoft.edgemac', 'msedge.exe', 'microsoft-edge'], why: 'Shows any site, chats and shops included.' },
  { name: 'Brave', ids: ['com.brave.browser', 'brave.exe', 'brave-browser'], why: 'Shows any site, chats and shops included.' },
  { name: 'Arc', ids: ['company.thebrowser.browser'], why: 'Shows any site, chats and shops included.' },
  { name: 'Opera', ids: ['com.operasoftware.opera', 'opera.exe', 'opera'], why: 'Shows any site, and has chat apps built in.' },
  { name: 'Vivaldi', ids: ['com.vivaldi.vivaldi', 'vivaldi.exe', 'vivaldi'], why: 'Shows any site, and has mail built in.' },
  { name: 'Orion', ids: ['com.kagi.kagimacos'], why: 'Shows any site, chats and shops included.' },
  { name: 'Zen', ids: ['app.zen-browser.zen', 'zen.exe'], why: 'Shows any site, chats and shops included.' },
  { name: 'Epiphany', ids: ['org.gnome.epiphany'], why: 'Shows any site, chats and shops included.' },
];

const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();

export function appMatches(app: AppRef | null | undefined, list: AppEntry[]): AppEntry | null {
  if (!app) return null;
  // On Linux an app has several names, and the first may come from a menu entry that anybody can write.
  const others = (app.aliases ?? []).map(norm);
  const ids = [norm(app.appId), ...others].filter(Boolean);
  const names = [norm(app.name), ...others].filter(Boolean);
  for (const e of list) {
    if (e.ids.some((x) => ids.includes(x.toLowerCase()))) return e;
    if (names.includes(norm(e.name))) return e;
  }
  return null;
}

/** Turns a person's own exclusions ("Banking", "com.example.app") into entries. */
export function userExclusions(items: string[]): AppEntry[] {
  return items.filter((s) => s.trim()).map((s) => ({ name: s.trim(), ids: [s.trim()], why: 'The person asked for it.' }));
}

/** Where the delete key moves real files, so it is asked about. */
export const FILE_MANAGERS: AppEntry[] = [
  { name: 'Finder', ids: ['com.apple.finder'], why: "One shortcut moves the person's files to the Bin." },
  { name: 'File Explorer', ids: ['explorer.exe'], why: "One key moves the person's files to the Recycle Bin." },
  { name: 'Files', ids: ['org.gnome.nautilus', 'nautilus'], why: "One key moves the person's files to the trash." },
  { name: 'Dolphin', ids: ['org.kde.dolphin', 'dolphin'], why: "One key moves the person's files to the trash." },
];

/** Where privacy and security switches live; those are the person's to flip. */
export const SETTINGS_APPS: AppEntry[] = [
  { name: 'System Settings', ids: ['com.apple.systempreferences', 'com.apple.settings'], why: "Holds the Mac's privacy and security switches." },
  { name: 'Settings', ids: ['systemsettings.exe', 'immersivecontrolpanel', 'gnome-control-center', 'org.gnome.settings', 'systemsettings'], why: 'Holds the Windows, GNOME or KDE privacy and security switches.' },
];
