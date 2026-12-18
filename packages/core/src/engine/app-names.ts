// Finds the app a name means among the apps on this computer, by the words in their names:
// "chrome" is Google Chrome, "word" is Microsoft Word. There is no list of nicknames; a name
// these rules can't place goes to the model, which sees the same list of apps and decides.

export interface AppCandidate {
  name: string;
  running: boolean;
}

/** Words people add that are not part of the name: "open the Chrome app", "open Chrome browser". */
const FILLER = /^(?:the|my|a|an)\s+|\s+(?:app|application|program|browser)$/g;

function clean(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.app$/, '')
    .replace(/[’']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(FILLER, '')
    .trim();
}

const words = (s: string): string[] => s.split(/[^\p{L}\p{N}+]+/u).filter(Boolean);
const compact = (s: string): string => words(s).join('');

/** How close a name is: 0 the same, 1 the same without spaces, 2 every word in it, 3 the start of a word. Null if not at all. */
export function appNameCloseness(said: string, name: string): number | null {
  const query = clean(said);
  if (!query) return null;
  const n = clean(name);
  if (n === query) return 0;
  if (compact(n) === compact(query)) return 1;
  const have = words(n);
  const want = words(query);
  if (want.length > 0 && want.every((w) => have.includes(w))) return 2;
  // "calc" is the start of "Calculator". Short guesses match too much, so four letters at least.
  if (want.length === 1 && want[0]!.length >= 4 && have.some((w) => w.startsWith(want[0]!))) return 3;
  return null;
}

/**
 * The app a spoken name means, or null when none fits. An app that is running wins a tie,
 * then the shorter name: "chrome" is Google Chrome before Google Chrome Canary.
 * More than four words is a sentence, not an app name, and never matches.
 */
export function matchAppName(said: string, apps: readonly AppCandidate[]): AppCandidate | null {
  const query = clean(said);
  if (!query || words(query).length > 4) return null;
  let best: { app: AppCandidate; score: number } | null = null;
  for (const app of apps) {
    const score = appNameCloseness(query, app.name);
    if (score === null) continue;
    const better =
      !best ||
      score < best.score ||
      (score === best.score && app.running && !best.app.running) ||
      (score === best.score && app.running === best.app.running && app.name.length < best.app.name.length);
    if (better) best = { app, score };
  }
  return best?.app ?? null;
}
