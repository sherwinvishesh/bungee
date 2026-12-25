/** Says a short text aloud with one of this system's own voices, or stays quiet if it has none. */
export function speak(text: string): void {
  const synth = window.speechSynthesis;
  if (!synth) return;
  // Only the system's own voices: a network voice would send the words away.
  const voices = synth.getVoices().filter((x) => x.localService);
  const lang = navigator.language;
  const voice = voices.find((x) => x.default) ?? voices.find((x) => x.lang === lang) ?? voices.find((x) => x.lang.startsWith(lang.split('-')[0]!)) ?? voices[0];
  if (!voice) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text.slice(0, 400));
  u.voice = voice;
  u.lang = voice.lang;
  synth.speak(u);
}
