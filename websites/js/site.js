// Page-wide behaviour: the band, Stop motion, Esc twice, and starting each scene when it is in view.
(() => {
'use strict';
const { scenes, Scene, STILL, SNAP_MS, easeOut, play, snapEasing, hero, snap, control, privacy, models, fast, numbers, how } = window.Bungee;

const root = document.documentElement;
// The scripts came after the page gave up waiting and showed itself without them. Someone may be reading it, so it stays as it is.
if (root.classList.contains('late')) return;
window.bungeeUp = true;
root.classList.add('js');

// The band stretches with the page. One write per frame, transform only.
const band = document.getElementById('band');
let queued = false;
function paint() {
  queued = false;
  const max = root.scrollHeight - innerHeight;
  band.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max).toFixed(4) : 0})`;
  root.classList.toggle('scrolled', scrollY > 8);
}
addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(paint); } }, { passive: true });
addEventListener('resize', paint, { passive: true });
paint();

// Stop motion: the button in the top bar, or Esc twice. Every scene jumps to its finished state.
const stopper = document.getElementById('stop-motion');
function setStopped(on) {
  root.classList.toggle('stopped', on);
  stopper.setAttribute('aria-pressed', String(on));
  stopper.querySelector('.s-long').textContent = on ? 'Motion stopped' : 'Stop motion';
  stopper.querySelector('.s-short').textContent = on ? 'Stopped' : 'Stop';
  if (on) for (const scene of scenes) scene.finish();
}
stopper.addEventListener('click', () => setStopped(!root.classList.contains('stopped')));
let lastEsc = -Infinity;
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (e.timeStamp - lastEsc < 700) setStopped(true);
  lastEsc = e.timeStamp;
});

// Scenes rest while they are off screen or the tab is hidden.
const watched = new Map();
const io = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    watched.get(entry.target).scene.hold('off-screen', !entry.isIntersecting);
  }
}, { threshold: 0.05 });
// The first time a desk is well inside the window it puts itself together, and then the pointer starts its work.
const arrive = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    arrive.unobserve(entry.target);
    const part = watched.get(entry.target);
    if (!root.classList.contains('stopped')) part.prepare?.();
    const wait = assemble(entry.target);
    if (!part.enter) continue;
    if (wait) setTimeout(() => part.enter(), wait);
    else part.enter();
  }
}, { rootMargin: '0px 0px -30% 0px' });
document.addEventListener('visibilitychange', () => { for (const scene of scenes) scene.hold('hidden', document.hidden); });
/** Each part of a desk drops into place on the spring, one after another. Returns how long that takes. */
function assemble(el) {
  const desk = el.closest('.desk');
  if (!desk || desk.classList.contains('built') || desk.classList.contains('hero-desk')) return 0;
  desk.classList.add('built');
  if (STILL || root.classList.contains('stopped')) return 0;
  const parts = [...desk.querySelectorAll('.win, .bbar, .ask, .node, .plug, .m-slot, .f-ctl')];
  parts.forEach((part, i) => {
    const side = i % 2 ? 1 : -1;
    // No end opacity is given, so each part lands at whatever its own is (the approval prompt arrives dim).
    play(part, [{ opacity: 0, transform: `translate3d(${side * 30}px,40px,0) rotate(${side * 2}deg) scale(.94)` }, { transform: 'none' }], { duration: SNAP_MS, delay: i * 85, easing: snapEasing(), fill: 'backwards' });
  });
  return Math.min(900, parts.length * 85 + 260);
}
function watch(el, part) {
  watched.set(el, part);
  io.observe(el);
  arrive.observe(el);
}

const $ = (id) => document.getElementById(id);
watch($('hero-desk'), hero());
// The rest is set up a piece at a time, between frames, so the hero never waits on it.
const later = [
  () => watch($('s-desk'), snap()),
  () => watch($('c-desk'), control()),
  () => watch($('p-wire'), privacy()),
  () => watch($('m-desk'), models()),
  () => watch($('f-win'), fast()),
  () => watch($('numbers-title'), numbers()),
  () => watch($('how-loop'), how()),
  () => entrances(),
];
const idle = window.requestIdleCallback ? (fn) => requestIdleCallback(fn, { timeout: 150 }) : (fn) => setTimeout(fn, 30);
function setUp() {
  // With motion off there is no hero to protect, so everything is ready at once.
  do {
    const job = later.shift();
    if (!job) {
      window.bungeeReady = true;
      return;
    }
    job();
  } while (STILL);
  idle(setUp);
}

// Entrances: what comes into view together rises in turn. Figures count up, bars and squares fill.
const page = new Scene(3);
page.finish = () => {};
const seen = new IntersectionObserver((entries) => {
  let n = 0;
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const el = entry.target;
    seen.unobserve(el);
    el.style.setProperty('--d', String(n++));
    el.classList.add('in');
    for (const count of el.querySelectorAll('.count')) {
      const to = Number(count.dataset.to);
      if (!STILL && to) page.tween(1100, (k) => { count.textContent = String(Math.round(to * k)); }, easeOut).catch(() => { count.textContent = String(to); });
    }
  }
}, { rootMargin: '0px 0px -8% 0px' });
// Which coding agent: the command and what was checked for it change together.
const AGENT_PROOF = {
  'claude-code': ['ok', 'Verified here', ' with Claude Code 2.1.358: added, connected and removed.'],
  codex: ['ok', 'Verified here', ' with Codex 0.180.0: added, and it ran steps against a stand-in app.'],
  antigravity: ['part', 'Builds only:', ' it follows Google’s documentation and hasn’t been run with Antigravity here yet.'],
};
const agentButtons = document.querySelectorAll('[data-agent]');
for (const button of agentButtons) {
  button.addEventListener('click', () => {
    const name = button.dataset.agent;
    const [kind, word, rest] = AGENT_PROOF[name];
    for (const b of agentButtons) b.setAttribute('aria-pressed', String(b === button));
    document.getElementById('a-name').textContent = name;
    const mark = document.createElement('span');
    mark.className = `st ${kind}`;
    mark.textContent = word;
    document.getElementById('a-proof').replaceChildren(mark, rest);
  });
}
// The install command: one press copies it.
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const code = button.previousElementSibling;
    try {
      await navigator.clipboard.writeText(code.textContent.trim());
      button.textContent = 'Copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      button.textContent = 'Selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1600);
  });
}
function entrances() {
  document.querySelectorAll('.fails li').forEach((li, i) => li.style.setProperty('--n', String(i)));
  for (const el of document.querySelectorAll('.rise, .fails, .waffle')) seen.observe(el);
}
setUp();
})();
