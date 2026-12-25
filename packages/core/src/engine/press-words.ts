// Words that ask for a press and nothing more, in the languages Bungee's own word lists cover.
// Used for one question: did the person ask only to press the thing that was just clicked?
// "click Save" did. "archive Winter hat" did not, even though a click on "Winter hat" is its
// first step. Words are whole and lower-case; a request is split on anything that is not a
// letter or a digit.

/** Verbs that mean a press of the pointer or a key, or a choice that is made by one, with the forms people say to a helper. */
const PRESS: Record<string, readonly string[]> = {
  en: ['click', 'press', 'tap', 'hit', 'push', 'choose', 'pick', 'select'],
  de: ['klick', 'klicke', 'klicken', 'drück', 'drücke', 'drücken', 'tippe', 'tippen', 'wähl', 'wähle', 'wählen', 'aus'],
  fr: ['clique', 'cliquer', 'cliquez', 'appuie', 'appuyer', 'appuyez', 'choisis', 'choisir', 'choisissez', 'sélectionne', 'sélectionner', 'sélectionnez'],
  es: ['clic', 'haz', 'pulsa', 'pulsar', 'presiona', 'presionar', 'toca', 'elige', 'elegir', 'escoge', 'selecciona', 'seleccionar'],
  it: ['clicca', 'cliccare', 'premi', 'premere', 'tocca', 'scegli', 'scegliere', 'seleziona', 'selezionare'],
  pt: ['clica', 'clicar', 'pressiona', 'pressione', 'pressionar', 'toca', 'toque', 'aperta', 'aperte', 'escolhe', 'escolha', 'escolher', 'seleciona', 'selecione', 'selecionar'],
  nl: ['klik', 'klikken', 'druk', 'drukken', 'tik', 'kies', 'kiezen', 'selecteer', 'selecteren'],
};

/** Small words that go with such a request and change nothing about it. */
const FILLER: Record<string, readonly string[]> = {
  en: ['the', 'a', 'an', 'on', 'button', 'link', 'tab', 'icon', 'key', 'please', 'now', 'just', 'it', 'that', 'this', 'one', 'called', 'named', 'labelled', 'labeled', 'says', 'saying'],
  de: ['der', 'die', 'das', 'den', 'auf', 'bitte', 'knopf', 'schaltfläche', 'taste', 'link', 'jetzt', 'mal', 'einmal'],
  fr: ['le', 'la', 'les', 'l', 'sur', 'bouton', 'lien', 'onglet', 'un', 'une', 's', 'il', 'te', 'vous', 'plaît', 'plait', 'maintenant'],
  es: ['el', 'la', 'los', 'las', 'en', 'sobre', 'botón', 'boton', 'enlace', 'un', 'una', 'por', 'favor', 'ahora'],
  it: ['il', 'lo', 'la', 'su', 'sul', 'sulla', 'pulsante', 'bottone', 'un', 'una', 'per', 'favore', 'ora', 'adesso'],
  pt: ['o', 'a', 'os', 'as', 'em', 'no', 'na', 'botão', 'botao', 'um', 'uma', 'por', 'favor', 'agora'],
  nl: ['de', 'het', 'op', 'knop', 'een', 'alsjeblieft', 'nu'],
};

const ALLOWED = new Set([...Object.values(PRESS), ...Object.values(FILLER)].flat());

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Whether the request asks for a press of the thing called `name` and nothing else: every word of
 * the name is in the request, and every other word is a word for pressing or a filler word. A
 * request that is only the name counts.
 */
export function asksOnlyToPress(request: string, name: string): boolean {
  const named = words(name);
  const asked = words(request);
  if (!named.length || !named.every((w) => asked.includes(w))) return false;
  const rest = asked.filter((w) => !named.includes(w));
  return rest.every((w) => ALLOWED.has(w));
}
