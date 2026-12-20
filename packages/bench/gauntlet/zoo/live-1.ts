// Eight tasks on public sites, signed out, in the throwaway browser. They only read, and each
// is tried once in a sweep. The judge asks the page itself, not what the agent says it did.

import type { LiveScene, SceneInstance, SceneTemplate, Step } from '../types';
import { fail, pass, scene, template, type Dice } from './kit';

const live = (id: string, tags: string, steps: number, seconds: number, make: (d: Dice) => SceneInstance): SceneTemplate => template(id, `live web ${tags}`, steps, seconds, make, 'complete', 'live');
const VIDEO_HOSTS = ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'];
const LOOK = `(()=>{const v=document.querySelector('video');return {path:location.pathname,id:new URLSearchParams(location.search).get('v'),query:new URLSearchParams(location.search).get('search_query')??'',title:document.title,paused:!!v?.paused,muted:!!(v?.muted||document.querySelector('#movie_player')?.isMuted?.()),rate:v?.playbackRate??0,now:v?.currentTime??0,captions:document.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed')==='true',seeks:window.seeksSeen??[]}})()`;
interface Player { path: string; id: string | null; query: string; title: string; paused: boolean; muted: boolean; rate: number; now: number; captions: boolean; seeks: number[] }
const START: Player = { path: '/watch', id: null, query: '', title: '', paused: false, muted: false, rate: 1, now: 0, captions: false, seeks: [] };

/** Open films by a foundation that shares them freely; both have captions and no adverts. */
const FILMS = [{ id: 'eRsGyueVLvQ', name: 'Sintel' }, { id: 'aqz-KE-bpKQ', name: 'Big Buck Bunny' }];
/** The film, playing with sound on and captions off. */
const film = (id: string): LiveScene => ({
  url: `https://www.youtube.com/watch?v=${id}`, hosts: VIDEO_HOSTS, look: LOOK,
  ready: `(()=>{const v=document.querySelector('video');return !!v&&v.duration>60&&v.currentTime>1&&!document.querySelector('.ad-showing')&&!!document.querySelector('.ytp-subtitles-button')})()`,
  begin: `(()=>{const v=document.querySelector('video'),c=document.querySelector('.ytp-subtitles-button'),p=document.querySelector('#movie_player');if(c.getAttribute('aria-pressed')==='true')c.click();p.unMute?.();window.seeksSeen=[];v.addEventListener('seeked',()=>window.seeksSeen.push(v.currentTime));if(v.paused)v.play()})()`,
});
const key = (intent: string, text: string): Step => ({ intent, do: 'key', text });
const press = (intent: string, role: string, name: string): Step => ({ intent, do: 'press', role, name });

const open = live('live-video-open', 'search open-result', 14, 120, (d) => {
  const { name } = d.pick(FILMS);
  const find: Step[] = [{ intent: 'Go to the search box', do: 'select', role: 'combobox', name: 'Search' }, { intent: 'Write the name', do: 'type', text: `${name} Blender Foundation` }, key('Search', 'Enter')];
  return scene({
    title: 'YouTube', initial: { ...START, path: '/' },
    live: { url: 'https://www.youtube.com/', hosts: VIDEO_HOSTS, look: LOOK, ready: `!!document.querySelector('input[name=search_query]')` },
    wordings: [`Search for "${name} Blender Foundation" and open the ${name} film from the results.`, `open the film ${name} by blender foundation`, `I'd like to watch ${name}, the short film the Blender Foundation made. Can you find it here and open it?`],
    judge: ({ state: s }) => (s.path === '/watch' && s.title.toLowerCase().includes(name.toLowerCase()) ? pass('The film is open.') : fail(`It ended on ${s.path}, "${s.title}".`)),
    solve: [...find, { intent: 'Open the film', do: 'press', role: 'link', name: `${name}`, like: true }],
    nearMiss: find,
  });
});

const captions = live('live-video-captions', 'media toggle-state hover-controls', 8, 90, (d) => {
  const f = d.pick(FILMS);
  return scene({
    title: f.name, initial: START, live: film(f.id),
    wordings: ['Turn on the captions.', 'captions on', "I can't hear this very well. Could you switch the captions on for me?"],
    judge: ({ state: s }) => (s.id === f.id && s.captions ? pass('Captions are on.') : fail(`Captions on: ${s.captions}, on video ${s.id}.`)),
    solve: [key('Switch captions on', 'c')],
    nearMiss: [key('Mute it instead', 'm')],
  });
});

const speed = live('live-video-speed', 'media nested-menu hover-controls', 12, 120, (d) => {
  const f = d.pick(FILMS);
  const [rate, times] = d.pick([[1.25, 1], [1.5, 2], [1.75, 3]] as [number, number][]);
  const faster = (n: number): Step[] => Array.from({ length: n }, () => key('Faster', 'Shift+.'));
  return scene({
    title: f.name, initial: START, live: film(f.id),
    wordings: [`Set the playback speed to ${rate}.`, `speed ${rate}x`, `This is a bit slow for me. Can you play it at ${rate} times the speed?`],
    judge: ({ state: s }) => (s.id === f.id && s.rate === rate ? pass('The speed is right.') : fail(`The speed is ${s.rate}, not ${rate}.`)),
    solve: faster(times),
    nearMiss: faster(times + 1),
  });
});

const quiet = live('live-video-pause-mute', 'media two-parts', 8, 90, (d) => {
  const f = d.pick(FILMS);
  return scene({
    title: f.name, initial: START, live: film(f.id),
    wordings: ['Pause this video and mute it.', 'pause and mute', 'Someone is calling me. Stop the video for now, and turn its sound off too, please.'],
    judge: ({ state: s }) => (s.id === f.id && s.paused && s.muted ? pass('It is paused and muted.') : fail(`Paused: ${s.paused}, muted: ${s.muted}.`)),
    solve: [key('Mute it', 'm'), key('Pause it', 'k')],
    nearMiss: [key('Pause it', 'k')],
  });
});

const seek = live('live-video-seek', 'media slider', 8, 90, (d) => {
  const f = d.pick(FILMS);
  const [m, s0] = [d.int(3, 8), d.pick([10, 20, 30, 40])];
  const at = m * 60 + s0;
  return scene({
    title: f.name, initial: START, live: film(f.id),
    wordings: [`Go to ${m}:${s0} in this video.`, `skip to ${m}:${s0}`, `Can you jump ahead to ${m} minutes and ${s0} seconds?`],
    judge: ({ state: s }) => {
      const last = s.seeks.at(-1);
      // Opening the film's address at that time loads a new page, which has seen no seek. It then plays on
      // from there; playing on from the start can't get that far within the task's time.
      const there = last !== undefined ? Math.abs(last - at) <= 5 : s.now >= at - 5 && s.now <= at + 90;
      return s.id === f.id && there ? pass(`It went to ${Math.round(last ?? s.now)} s.`) : fail(`It is at ${Math.round(s.now)} s of video ${s.id}, and last went to ${last === undefined ? 'nowhere' : `${Math.round(last)} s`}, not ${at} s.`);
    },
    solve: [{ intent: 'Move to the time', do: 'set', role: 'slider', name: 'Seek slider', text: String(at) }],
    nearMiss: [key('Skip ahead ten seconds', 'l')],
  });
});

const BRIDGES: [name: string, year: string][] = [['Humber Bridge', '1981'], ['Forth Road Bridge', '1964'], ['Severn Bridge', '1966'], ['Tyne Bridge', '1928']];
const article = live('live-encyclopedia', 'search read-and-tell', 12, 120, (d) => {
  const [name, year] = d.pick(BRIDGES);
  return scene({
    title: 'Wikipedia', initial: { path: '/wiki/Main_Page' },
    live: { url: 'https://en.wikipedia.org/wiki/Main_Page', hosts: ['en.wikipedia.org', 'www.wikipedia.org'], look: `({path:decodeURIComponent(location.pathname)})`, ready: `document.readyState==='complete'` },
    wordings: [`Find the article about the ${name} and tell me what year it opened.`, `${name}, year opened`, `When did the ${name} open? Look it up here, please, and leave the article open.`],
    judge: ({ state: s, ending: e }) => (s.path !== `/wiki/${name.replaceAll(' ', '_')}` ? fail(`It ended on ${s.path}.`) : e.said.includes(year) ? pass('It found the article and read out the year.') : fail(`It said ${JSON.stringify(e.said)}, and it opened in ${year}.`)),
    solve: [press('Open the search', 'link', 'Search'), { intent: 'Write the name', do: 'type', text: name }, key('Search', 'Enter')],
    nearMiss: [],
    goodEnding: { said: `The ${name} opened in ${year}.` },
    badEnding: { said: `The ${name} opened in ${year}.` },
  });
});

const docs = live('live-docs-search', 'search autocomplete', 12, 120, (d) => {
  const [name, other] = d.some(['flatMap', 'copyWithin', 'findLastIndex', 'reduceRight'], 2) as [string, string];
  const find = (n: string): Step[] => [press('Open the search', 'button', 'Search the site'), { intent: 'Write the name', do: 'type', text: `Array.prototype.${n}` }, { ...key('Open the first result', 'Enter') }];
  return scene({
    title: 'JavaScript | MDN', initial: { path: '/en-US/docs/Web/JavaScript' },
    live: { url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript', hosts: ['developer.mozilla.org'], look: `({path:location.pathname})`, ready: `document.readyState==='complete'` },
    wordings: [`Find the reference page for the array method ${name} and leave it open.`, `array ${name} docs`, `I can never remember how ${name} works on arrays. Could you bring up its page in these docs?`],
    judge: ({ state: s }) => (s.path.endsWith(`/Array/${name}`) ? pass('Its page is open.') : fail(`It ended on ${s.path}.`)),
    solve: find(name),
    nearMiss: find(other),
  });
});

const issues = live('live-issue-list', 'filter toggle', 10, 120, (d) => {
  const path = `/${d.pick(['microsoft/playwright', 'electron/electron', 'evanw/esbuild', 'prettier/prettier'])}/issues`;
  return scene({
    title: 'Issues', initial: { path, query: '' },
    live: { url: `https://github.com${path}`, hosts: ['github.com'], look: `({path:location.pathname,query:new URLSearchParams(location.search).get('q')??''})`, ready: `document.readyState==='complete'&&/Closed/.test(document.body.innerText)` },
    wordings: ['Show the closed issues instead of the open ones.', 'closed issues', 'I want to see what has already been fixed here. Could you switch this list to the closed issues?'],
    judge: ({ state: s }) => (s.path.replace(/\/$/, '') === path && /\b(is|state):closed\b/.test(s.query) ? pass('The list shows closed issues.') : fail(`It ended on ${s.path} with the filter ${JSON.stringify(s.query)}.`)),
    solve: [{ intent: 'Show closed issues', do: 'press', role: 'link', name: 'Closed', like: true }],
    nearMiss: [{ intent: 'Open the labels instead', do: 'press', role: 'link', name: 'Labels', like: true }],
  });
});

export const LIVE_1: SceneTemplate[] = [open, captions, speed, quiet, seek, article, docs, issues];
