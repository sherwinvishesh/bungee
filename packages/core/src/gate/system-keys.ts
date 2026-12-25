// Shortcuts the operating system keeps for itself. Whatever app is in front, they change the
// machine and not the app: a setting for every app, the session, the power, or a picture of the
// whole screen. The gate asks before any of them, at every approval level.
//
// A model that is stuck reaches for these. On 23 December 2026 one pressed the screen reader's
// shortcut while trying to move a row it could not drag, and the setting stayed on after the task.

import type { OsFamily } from '../instant/commands';

export interface SystemKey {
  /** Written as a person would say them. "win" and "super" are the same modifier as "cmd". */
  keys: string[];
  /** What pressing it does, as the end of "That shortcut …". */
  does: string;
}

const fKeys = (mods: string): string[] => Array.from({ length: 12 }, (_, i) => `${mods}+f${i + 1}`);

export const SYSTEM_KEYS: Record<OsFamily, SystemKey[]> = {
  mac: [
    { keys: ['cmd+f5'], does: 'switches the screen reader on or off for the whole Mac' },
    { keys: ['alt+cmd+f5'], does: 'opens the switches for the screen reader, zoom and the other accessibility settings' },
    { keys: ['alt+cmd+8', 'ctrl+alt+cmd+8', 'ctrl+alt+cmd+,', 'ctrl+alt+cmd+.'], does: 'changes how the whole screen is shown (zoom, inverted colours or contrast)' },
    { keys: ['ctrl+f1', 'ctrl+f7'], does: 'changes how the keyboard moves between controls in every app' },
    { keys: ['alt+cmd+d'], does: 'hides or shows the Dock for every app' },
    { keys: ['cmd+space', 'alt+cmd+space'], does: 'opens the search of the whole Mac in front of every app' },
    { keys: ['ctrl+space', 'alt+ctrl+space'], does: 'changes the keyboard language for every app' },
    { keys: ['ctrl+up', 'ctrl+down', 'ctrl+left', 'ctrl+right'], does: 'moves between desktops, or spreads out every window of the Mac' },
    { keys: ['ctrl+cmd+q'], does: 'locks the screen' },
    { keys: ['cmd+shift+q', 'alt+cmd+shift+q'], does: 'logs you out, which closes every app' },
    { keys: ['alt+cmd+escape'], does: 'opens the list for forcing apps to quit' },
    { keys: ['cmd+shift+3', 'cmd+shift+4', 'cmd+shift+5', 'cmd+shift+6', 'ctrl+cmd+shift+3', 'ctrl+cmd+shift+4'], does: 'takes a picture or a recording of the screen and keeps it' },
  ],
  win: [
    { keys: ['win+l'], does: 'locks the screen' },
    { keys: ['ctrl+alt+delete', 'ctrl+alt+del'], does: 'opens the screen for locking, signing out and switching user' },
    { keys: ['win+ctrl+enter'], does: 'switches the screen reader on or off for the whole computer' },
    { keys: ['win+plus', 'win+=', 'win+ctrl+c', 'alt+shift+printscreen', 'alt+shift+prtsc'], does: 'changes how the whole screen is shown (magnifier, colour filters or high contrast)' },
    { keys: ['win+ctrl+o'], does: 'switches the on-screen keyboard on or off' },
    { keys: ['win+p', 'win+k'], does: 'sends the screen to another display or device' },
    { keys: ['win+ctrl+q'], does: 'opens remote help, which can share the screen with someone else' },
    { keys: ['win+ctrl+shift+b'], does: 'restarts the graphics driver' },
    { keys: ['win+printscreen', 'win+prtsc', 'win+alt+printscreen', 'win+alt+prtsc', 'win+alt+r', 'win+shift+r'], does: 'takes a picture or a recording of the screen and keeps it' },
  ],
  linux: [
    { keys: ['super+l', 'ctrl+alt+l'], does: 'locks the screen' },
    { keys: ['ctrl+alt+delete', 'ctrl+alt+del'], does: 'opens the choice to log out or power off' },
    { keys: ['ctrl+alt+backspace'], does: 'can end the whole session, with every app in it' },
    { keys: fKeys('ctrl+alt'), does: 'leaves the desktop for a text console' },
    { keys: ['alt+super+s'], does: 'switches the screen reader on or off for the whole computer' },
    { keys: ['alt+super+8', 'alt+super+=', 'alt+super+-'], does: 'changes how the whole screen is shown (zoom)' },
    { keys: ['printscreen', 'print', 'shift+printscreen', 'shift+print', 'alt+printscreen', 'alt+print', 'ctrl+alt+shift+r'], does: 'takes a picture or a recording of the screen and keeps it' },
  ],
};

/** Keys that act on the power or the session with any modifiers, on any system. */
export const POWER_KEYS: ReadonlySet<string> = new Set(['power', 'eject', 'sleep', 'wake']);

/**
 * The same things chosen from a menu: the system's own menu ends the session from any app.
 * A leading "=" means the whole label; without it the words may be followed by a name.
 */
export const SESSION_WORDS = {
  en: ['log out', '=sign out', '=restart', '=shut down', '=sleep', '=lock screen', 'force quit', '=switch user'],
  de: ['abmelden', '=neustart', '=neu starten', '=ausschalten', '=herunterfahren', '=ruhezustand', '=bildschirm sperren', 'sofort beenden', '=benutzer wechseln'],
  fr: ['fermer la session', 'se déconnecter', '=redémarrer', '=éteindre', '=arrêter', '=suspendre l’activité', '=verrouiller l’écran', 'forcer à quitter', '=changer d’utilisateur'],
  es: ['cerrar sesión', '=reiniciar', '=apagar', '=apagar equipo', '=reposo', '=suspender', '=bloquear pantalla', 'forzar salida', '=cambiar de usuario'],
  it: ['esci da', '=disconnetti', '=riavvia', '=spegni', '=arresta il sistema', '=blocca schermo', 'uscita forzata', '=cambia utente'],
  pt: ['terminar sessão', 'encerrar sessão', '=reiniciar', '=desligar', '=encerrar', '=repouso', '=suspender', '=bloquear ecrã', '=bloquear tela', 'forçar saída', 'forçar encerramento'],
  nl: ['log uit', '=afmelden', '=herstart', '=opnieuw opstarten', '=zet uit', '=afsluiten', '=sluimer', '=vergrendel scherm', 'forceer stop'],
};
