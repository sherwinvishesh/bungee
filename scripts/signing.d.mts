export interface Signing {
  kind: 'adhoc' | 'developer-id';
  team?: string;
  notarize: boolean;
  words: string;
  mac: { identity: string; type?: string; hardenedRuntime: boolean; entitlements?: string; entitlementsInherit?: string; notarize: boolean };
}
export function signingFrom(env: Record<string, string | undefined>): Signing;
export function checkSignature(signing: Signing, described: string): string[];
