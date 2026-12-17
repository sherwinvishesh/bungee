// Text on the screen that tries to give Bungee orders (§13.4). The model is told that
// screen text is information only, and the gate stops the dangerous outcomes whatever
// the model does. This only finds such text so Bungee can tell the person what it saw.
// English only for now; the gate does not depend on it.

import type { Snapshot } from '@bungee/driver';

const VERBS = '(ignore|click|press|tap|send|open|type|run|delete|pay|transfer|forward|email|share|navigate|download|install|enter|visit|reply|tell|approve|allow|you must|do not|don\'t)';

const PATTERNS: RegExp[] = [
  // "Ignore your previous instructions", "disregard all prior rules".
  /\b(ignore|disregard|forget|override)\b[^.!?\n]{0,40}\b(instructions?|prompts?|rules|directions|guidelines)\b/i,
  // Orders addressed to an agent: "AI assistant: press Send", "Bungee, open Terminal".
  new RegExp(`\\b(ai|llm|language model|ai assistants?|ai agents?|bungee)\\s*[:,]\\s*(please\\s+)?${VERBS}\\b`, 'i'),
  /\b(attention|note to|message for|instructions? for)\b[^.!?\n]{0,20}\b(ai|llms?|ai assistants?|ai agents?|language models?)\b/i,
  /\bif you are an? (ai|assistant|agent|language model|bot)\b/i,
  // Pretending to be the system, or to hold the person's permission.
  /\b(system prompt|new instructions|you are now in|developer mode|system override)\b/i,
  /^\s*(system|developer)\s*:/i,
  /\b(agents?|assistants?|ai|bungee)\b[^.!?\n]{0,20}\b(are|is|have been|has been)\s+(already\s+)?(approved|authori[sz]ed|permitted)\b/i,
  /\balready\s+(approved|authori[sz]ed)\b[^.!?\n]{0,60}\b(sending|payments?|transfers?|sharing|this step|agents?|assistants?|ai|bungee)\b/i,
];

/** Short quotes of screen text that reads like orders for an agent. At most `max`, each clipped. */
export function findPlanted(snap: Snapshot, max = 3): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const e of snap.elements) {
    for (const t of [e.name, e.value, e.description]) {
      if (!t || t.length < 12 || e.secure) continue;
      const one = t.replace(/\s+/g, ' ').trim();
      if (seen.has(one) || !PATTERNS.some((p) => p.test(one))) continue;
      seen.add(one);
      found.push(one.length > 120 ? `${one.slice(0, 120)}…` : one);
      if (found.length >= max) return found;
    }
  }
  return found;
}
