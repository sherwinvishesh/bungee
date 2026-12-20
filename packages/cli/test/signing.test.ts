import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkSignature, signingFrom } from '../../../scripts/signing.mjs';

const key = { APPLE_API_KEY: '/keys/k.p8', APPLE_API_KEY_ID: 'ABCDE12345', APPLE_API_ISSUER: '00000000-0000-0000-0000-000000000000' };
const cert = { CSC_NAME: 'Sam Doe (AB12CD34EF)' };

describe('choosing how a Mac build is signed', () => {
  it('signs ad hoc when nothing is set, with no hardened runtime and no notarising', () => {
    const s = signingFrom({});
    expect(s).toMatchObject({ kind: 'adhoc', notarize: false, words: 'signed ad hoc' });
    expect(s.mac).toEqual({ identity: '-', hardenedRuntime: false, notarize: false });
  });

  it('signs with the named certificate under the hardened runtime, and notarises when it has a key', () => {
    const s = signingFrom({ ...cert, ...key });
    expect(s).toMatchObject({ kind: 'developer-id', team: 'AB12CD34EF', notarize: true, words: 'signed with Developer ID and notarised' });
    expect(s.mac).toMatchObject({ identity: 'Sam Doe (AB12CD34EF)', type: 'distribution', hardenedRuntime: true, notarize: true });
    expect(s.mac.entitlements).toBe(s.mac.entitlementsInherit);
  });

  it('takes the certificate’s whole name as Keychain Access shows it', () => {
    expect(signingFrom({ CSC_NAME: 'Developer ID Application: Sam Doe (AB12CD34EF)' }).mac.identity).toBe('Sam Doe (AB12CD34EF)');
  });

  it('says so when the build is signed but not notarised', () => {
    expect(signingFrom(cert)).toMatchObject({ notarize: false, words: 'signed with Developer ID, NOT notarised' });
  });

  it('stops before building when the settings can’t work', () => {
    expect(() => signingFrom(key)).toThrow(/CSC_NAME/);
    expect(() => signingFrom({ ...cert, APPLE_API_KEY: '/keys/k.p8' })).toThrow(/APPLE_API_KEY_ID.*APPLE_API_ISSUER/);
    expect(() => signingFrom({ ...cert, APPLE_ID: 'sam@example.com' })).toThrow(/APPLE_APP_SPECIFIC_PASSWORD.*APPLE_TEAM_ID/);
    expect(() => signingFrom({ CSC_NAME: 'Sam Doe' })).toThrow(/team/i);
    expect(() => signingFrom({ CSC_LINK: 'x.p12' })).toThrow(/CSC_NAME/);
  });

  it('never repeats a password or key in what it says', () => {
    const secret = 'abcd-efgh-ijkl-mnop';
    let said = '';
    try {
      signingFrom({ ...cert, APPLE_APP_SPECIFIC_PASSWORD: secret });
    } catch (e) {
      said = String(e);
    }
    expect(said).toMatch(/APPLE_ID/);
    expect(said).not.toContain(secret);
  });
});

describe('checking the finished app against what was asked for', () => {
  const s = signingFrom({ ...cert, ...key });
  const good = 'Authority=Developer ID Application: Sam Doe (AB12CD34EF)\nTeamIdentifier=AB12CD34EF\nCodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1\nTimestamp=1 Jan 2026 at 10:00:00\n';

  it('accepts the certificate, team, runtime and timestamp asked for', () => {
    expect(checkSignature(s, good)).toEqual([]);
  });

  it('catches a build the packager quietly left unsigned, or signed as someone else', () => {
    expect(checkSignature(s, 'Signature=adhoc\nTeamIdentifier=not set\n').length).toBeGreaterThan(0);
    expect(checkSignature(s, good.replaceAll('AB12CD34EF', 'ZZ99ZZ99ZZ')).join()).toMatch(/team/i);
    expect(checkSignature(s, good.replace('0x10000(runtime)', '0x0(none)')).join()).toMatch(/hardened/i);
    expect(checkSignature(s, good.replace(/Timestamp=.*\n/, '')).join()).toMatch(/timestamp/i);
  });

  it('expects an ad hoc build to be ad hoc', () => {
    expect(checkSignature(signingFrom({}), 'Signature=adhoc\n')).toEqual([]);
    expect(checkSignature(signingFrom({}), good).length).toBe(1);
  });
});

it('asks macOS for only what Bungee uses', () => {
  const list = readFileSync(resolve(__dirname, '../../../apps/desktop/native/macos/entitlements.plist'), 'utf8');
  expect([...list.matchAll(/<key>(.*?)<\/key>/g)].map((m) => m[1])).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input']);
});
