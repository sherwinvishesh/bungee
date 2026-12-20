// How a Mac build is signed, decided from environment variables alone, so that
// adding an Apple Developer ID later needs no change to the code.
//
//   (nothing set)      signed ad hoc, as today
//   CSC_NAME           the certificate's name: "Your Name (TEAMID)"
//   CSC_LINK, CSC_KEY_PASSWORD   the certificate as a .p12, where it isn't in the keychain (CI)
//   APPLE_API_KEY (a path to the .p8), APPLE_API_KEY_ID, APPLE_API_ISSUER
//     or APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
//     or APPLE_KEYCHAIN_PROFILE        what Apple's notary service signs in with
//
// These are electron-builder's own names. RELEASING.md section 5 has the steps.

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = 'Developer ID Application:';
const ENTITLEMENTS = join(root, 'apps', 'desktop', 'native', 'macos', 'entitlements.plist');
const LOGINS = [
  ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'],
  ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'],
  ['APPLE_KEYCHAIN_PROFILE'],
];

/** Reads the settings and refuses the ones that can't work, before anything is built. Never repeats a value. */
export function signingFrom(env) {
  const has = (k) => Boolean(env[k]?.trim());
  let notarize = false;
  for (const login of LOGINS) {
    const missing = login.filter((k) => !has(k));
    if (missing.length === login.length) continue;
    if (missing.length) throw new Error(`Notarising also needs ${missing.join(' and ')}.`);
    notarize = true;
  }
  if (!has('CSC_NAME')) {
    if (notarize || has('CSC_LINK')) throw new Error('Set CSC_NAME to the name of your Developer ID Application certificate, such as "Your Name (TEAMID)".');
    return { kind: 'adhoc', notarize: false, words: 'signed ad hoc', mac: { identity: '-', hardenedRuntime: false, notarize: false } };
  }
  const name = env.CSC_NAME.trim();
  const identity = name.startsWith(PREFIX) ? name.slice(PREFIX.length).trim() : name;
  const team = /\(([A-Z0-9]{10})\)$/.exec(identity)?.[1];
  if (!team) throw new Error('CSC_NAME must end with the team ID in brackets, such as "Your Name (AB12CD34EF)".');
  return {
    kind: 'developer-id',
    team,
    notarize,
    words: notarize ? 'signed with Developer ID and notarised' : 'signed with Developer ID, NOT notarised',
    mac: { identity, type: 'distribution', hardenedRuntime: true, entitlements: ENTITLEMENTS, entitlementsInherit: ENTITLEMENTS, notarize },
  };
}

/**
 * What is wrong with a finished app's signature, from `codesign -dvv`. The
 * packager only warns when it can't find a certificate, and carries on unsigned.
 */
export function checkSignature(signing, described) {
  const adhoc = /^Signature=adhoc$/m.test(described);
  if (signing.kind === 'adhoc') return adhoc ? [] : ['it should be signed ad hoc and is not'];
  const wrong = [];
  if (adhoc || !described.includes(`Authority=${PREFIX}`)) wrong.push('it is not signed with a Developer ID Application certificate');
  if (/^TeamIdentifier=(.*)$/m.exec(described)?.[1] !== signing.team) wrong.push('its team is not the one in CSC_NAME');
  if (!/flags=0x[0-9a-f]+\([^)]*runtime/.test(described)) wrong.push('the hardened runtime is off');
  if (!/^Timestamp=/m.test(described)) wrong.push('it has no secure timestamp');
  return wrong;
}
