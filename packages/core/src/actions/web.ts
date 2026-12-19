// Web addresses: what the model writes or the person says, turned into one Bungee will open.

/** Endings that mean a file when someone says "open report.pdf", though a few are also web endings. */
const FILE_ENDING = /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|txt|rtf|md|pages|numbers|key|png|jpe?g|gif|webp|heic|svg|psd|ai|mp3|wav|m4a|mp4|mov|avi|mkv|zip|rar|7z|gz|tar|dmg|pkg|app|exe|msi|html?|css|jsx?|tsx?|json|xml|ya?ml|toml|py|rb|rs|go|java|c|cpp|h|sh|sql|log|ini|env)$/i;
const HOST = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+))$/iu;

/**
 * The address to open, or null when the text is not a web address. Only http and https are
 * opened, and never an address with a name or password inside it.
 */
export function webAddress(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') return null;
  // Without a scheme, the part before the first slash has to look like a host.
  const host = scheme ? null : /^([^/?#:]+)(?::\d{1,5})?(?=[/?#]|$)/.exec(text)?.[1];
  if (!scheme && (!host || !HOST.test(host))) return null;
  const local = host !== null && host !== undefined && /^(?:localhost|[\d.]+)$/i.test(host);
  let url: URL;
  try {
    url = new URL(scheme ? text : `${local ? 'http' : 'https'}://${text}`);
  } catch {
    return null;
  }
  if (url.username || url.password || !url.hostname) return null;
  return url.href;
}

/** "youtube dot com slash feed", as speech recognition writes it, or a typed address. */
export function saidAddress(said: string): string | null {
  const joined = said
    .trim()
    .replace(/\s+dot\s+/gi, '.')
    .replace(/\s+(?:forward\s+)?slash(?:\s+|$)/gi, '/');
  const bare = !/^https?:\/\//i.test(joined) && !/^www\./i.test(joined);
  if (bare && !joined.includes('/') && FILE_ENDING.test(joined)) return null;
  return webAddress(joined);
}

/** The part of an address people know it by: "youtube.com". */
export function siteOf(url: string): string {
  try {
    const u = new URL(url);
    return u.host.replace(/^www\./, '');
  } catch {
    return url;
  }
}
