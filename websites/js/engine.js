// The motion engine: a clock each scene owns, one frame loop for the page, seeded chance,
// the one spring, Bungee's pointer, typing, and a journal that can reverse what was done.
// A plain script, not a module, so the page also works when the file is opened straight from a folder.
(() => {
'use strict';

const query = new URLSearchParams(location.search);
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

/** `?speed=4` runs every scene four times as fast. */
const SPEED = Math.min(16, Math.max(0.25, parseFloat(query.get('speed')) || 1));
/** `?still=1`, or the system's reduced-motion setting: every scene shows its finished state. */
const STILL = query.get('still') === '1' || reduce.matches;

/** The same numbers on every run. */
function chance(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The snap: a damped spring with one small overshoot. `--snap` in the stylesheet is this curve. */
const spring = (t) => (t >= 1 ? 1 : 1 - Math.exp(-6.2 * t) * (Math.cos(8.27 * t) + 0.75 * Math.sin(8.27 * t)));
const SNAP_MS = 620;
const inOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

const root = document.documentElement;
let snapEase = 'cubic-bezier(.34,1.56,.64,1)';
/** The spring as an easing for element.animate(), read from the stylesheet so there is one definition. */
function snapEasing() {
  const css = getComputedStyle(root).getPropertyValue('--snap').trim();
  if (css) snapEase = css;
  return snapEase;
}

/** element.animate() at the page's speed, and nothing at all when the page is still. */
function play(el, frames, options) {
  if (STILL || !el.animate) return null;
  let a;
  try {
    a = el.animate(frames, options);
  } catch {
    a = el.animate(frames, { ...options, easing: 'cubic-bezier(.34,1.56,.64,1)' });
  }
  a.playbackRate = SPEED;
  return a;
}

/** Reduced motion's stand-in for the snap: a quick fade where the thing is. Nothing travels. */
function fade(el) {
  if (STILL && !root.classList.contains('stopped') && el.animate) el.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 150 });
}

// One frame loop. A scene is in it only while it has something moving.
const moving = new Set();
let frameId = 0;
let lastFrame = 0;
function frame(now) {
  const dt = Math.min(64, now - lastFrame) * SPEED;
  lastFrame = now;
  for (const scene of moving) scene.step(dt);
  frameId = moving.size ? requestAnimationFrame(frame) : 0;
}
function wake(scene) {
  moving.add(scene);
  if (!frameId) {
    lastFrame = performance.now();
    frameId = requestAnimationFrame(frame);
  }
}

/** What a cancelled scene throws at the point it had reached. */
class Stopped extends Error {}

/** Every scene on the page, so Stop motion and Esc twice can reach them all. */
const scenes = new Set();

class Scene {
  constructor(seed = 1) {
    this.random = chance(seed);
    this.seed = seed;
    this.jobs = new Set();
    this.holds = new Set();
    this.paused = false;
    this.running = false;
    this.control = new AbortController();
    /** Set by the scene's owner: jump to the finished state. */
    this.finish = () => this.stop();
    scenes.add(this);
  }

  /** Pauses for a named reason (off screen, the visitor's pointer, the pause button). Runs when none is left. */
  hold(reason, on) {
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    this.pause(this.holds.size > 0);
  }

  /** The signal of the run in progress. It aborts on stop(). */
  get signal() {
    return this.control.signal;
  }

  /** Starts a run: the same chance as last time, and a fresh signal. */
  begin() {
    this.stop();
    this.control = new AbortController();
    this.random = chance(this.seed);
    this.running = true;
    return this.control.signal;
  }

  step(dt) {
    // A paused scene has nothing to draw. It leaves the loop here too, in case a job was added while it waited.
    if (this.paused) {
      moving.delete(this);
      return;
    }
    for (const job of [...this.jobs]) {
      job.t += dt;
      if (job.run(job.t)) {
        this.jobs.delete(job);
        job.done();
      }
    }
    if (!this.jobs.size) moving.delete(this);
  }

  job(run) {
    return new Promise((done, fail) => {
      if (this.signal.aborted) return fail(new Stopped());
      this.jobs.add({ t: 0, run, done, fail });
      wake(this);
    });
  }

  wait(ms) {
    return STILL ? Promise.resolve() : this.job((t) => t >= ms);
  }

  /** Calls draw(eased, raw) every frame for ms. When the page is still it draws the end once. */
  tween(ms, draw, ease = inOut) {
    if (STILL) {
      draw(1, 1);
      return Promise.resolve();
    }
    return this.job((t) => {
      const k = Math.min(1, t / ms);
      draw(ease(k), k);
      return k >= 1;
    });
  }

  /** While paused the scene is out of the frame loop, so a page of waiting scenes asks for no frames. */
  pause(on) {
    this.paused = on;
    if (on) moving.delete(this);
    else if (this.jobs.size) wake(this);
  }

  stop() {
    this.control.abort();
    for (const job of this.jobs) job.fail(new Stopped());
    this.jobs.clear();
    moving.delete(this);
    this.paused = this.holds.size > 0;
    this.running = false;
  }

  /** Runs a script to its end, and says whether it got there. A stop part-way is not an error. */
  async run(script) {
    const signal = this.begin();
    try {
      await script(signal);
      return true;
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      return false;
    } finally {
      if (this.signal === signal) this.running = false;
    }
  }
}

const ARROW = '<svg class="ptr-arrow" viewBox="-2 -2 24 35" aria-hidden="true"><path d="M0 0V26l6.6-5.7 4.8 10.1 4.2-1.9-4.8-10.1h8.9z"/></svg>';

/** Bungee's pointer. It aims at elements, never at coordinates. */
class Pointer {
  constructor(scene, layer, name = 'Bungee') {
    this.scene = scene;
    this.layer = layer;
    this.x = 0;
    this.y = 0;
    this.aim = null;
    const el = (this.el = document.createElement('div'));
    el.className = 'ptr';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = ARROW; // a constant: the arrow's own drawing
    this.tag = el.appendChild(document.createElement('span'));
    this.tag.className = 'ptr-tag';
    this.tag.textContent = name;
    this.ring = el.appendChild(document.createElement('i'));
    this.ring.className = 'ptr-ring';
    layer.append(el);
    // A resize, a rotation or a late font moves the target: stand on it again.
    this.wide = layer.clientWidth;
    if ('ResizeObserver' in window) new ResizeObserver(() => { this.wide = layer.clientWidth; this.settle(); }).observe(layer);
  }

  /** A point on an element, in the layer's own coordinates. Read at the moment it is needed. */
  at(el, ax = 0.5, ay = 0.5) {
    const r = el.getBoundingClientRect();
    const l = this.layer.getBoundingClientRect();
    return { x: r.left - l.left + r.width * ax, y: r.top - l.top + r.height * ay, size: Math.max(10, Math.min(r.width, r.height)) };
  }

  put(x, y) {
    this.x = x;
    this.y = y;
    this.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    // Near the right edge the name stands on the pointer's other side, so it is never cut off.
    this.el.classList.toggle('flip', x > this.wide - 104);
  }

  settle() {
    if (!this.aim || this.scene.jobs.size) return;
    const p = this.at(...this.aim);
    this.put(p.x, p.y);
  }

  say(words) {
    this.tag.textContent = words;
  }

  show(on = true) {
    this.el.classList.toggle('on', on && !STILL);
  }

  /** Appears standing on an element, without travelling there. */
  stand(el, ax, ay, dx = 0, dy = 0) {
    this.aim = [el, ax, ay];
    const p = this.at(el, ax, ay);
    this.put(p.x + dx, p.y + dy);
  }

  /** Travels on a gentle curve. Longer for distance, shorter for a big target, a little overshoot on long moves. */
  async moveTo(el, ax = 0.5, ay = 0.5) {
    this.aim = [el, ax, ay];
    if (STILL) return;
    const to = this.at(el, ax, ay);
    const x0 = this.x;
    const y0 = this.y;
    const dx = to.x - x0;
    const dy = to.y - y0;
    const far = Math.hypot(dx, dy);
    if (far < 2) return;
    const ms = Math.min(600, 180 + 92 * Math.log2(far / to.size + 1));
    const bend = (this.scene.random() - 0.5) * 0.34 * far;
    const cx = x0 + dx / 2 - (dy / far) * bend;
    const cy = y0 + dy / 2 + (dx / far) * bend;
    const over = far > 260 ? 7 : 0;
    const ex = to.x + (dx / far) * over;
    const ey = to.y + (dy / far) * over;
    this.el.classList.add('moving');
    try {
      await this.scene.tween(ms, (k) => {
        const u = 1 - k;
        this.put(u * u * x0 + 2 * u * k * cx + k * k * ex, u * u * y0 + 2 * u * k * cy + k * k * ey);
      });
      if (over) await this.scene.tween(130, (k) => this.put(ex + (to.x - ex) * k, ey + (to.y - ey) * k), easeOut);
    } finally {
      this.el.classList.remove('moving');
    }
  }

  /** The dip, the pressed look on the target, and one ring. */
  async press(el) {
    if (STILL) return;
    await this.scene.wait(80 + this.scene.random() * 60);
    this.el.classList.add('down');
    el?.classList.add('is-pressed');
    play(this.ring, [{ transform: 'scale(.3)', opacity: 0.8 }, { transform: 'scale(1.9)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.2,.7,.3,1)' });
    try {
      await this.scene.wait(110);
    } finally {
      this.el.classList.remove('down');
      el?.classList.remove('is-pressed');
    }
  }

  async click(el, ax, ay) {
    await this.moveTo(el, ax, ay);
    await this.press(el);
  }

  /**
   * Carries an element into the place it already has in the layout, from `from` pixels away.
   * The element lifts, tilts and follows the pointer with a lag, then settles on the spring.
   */
  async carry(el, from, grab = [0.5, 0.1]) {
    const write = (x, y, tilt) => {
      el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) rotate(${tilt.toFixed(2)}deg)`;
    };
    if (STILL) {
      el.style.transform = '';
      el.style.opacity = '';
      return;
    }
    const home = this.at(el, ...grab);
    write(from.x, from.y, 2);
    el.style.opacity = '1';
    el.classList.add('lifted');
    this.put(home.x + from.x, home.y + from.y);
    this.aim = [el, ...grab];
    this.show();
    const far = Math.hypot(from.x, from.y);
    const ms = Math.min(600, 280 + far * 0.45);
    const bend = (this.scene.random() - 0.5) * 0.2 * far;
    const cx = from.x / 2 - (from.y / far) * bend;
    const cy = from.y / 2 + (from.x / far) * bend;
    const path = (k) => {
      const u = 1 - k;
      return [2 * u * k * cx + u * u * from.x, 2 * u * k * cy + u * u * from.y];
    };
    this.el.classList.add('moving');
    el.classList.add('moving');
    try {
      await this.scene.tween(ms, (k, raw) => {
        const [px, py] = path(k);
        const [ix, iy] = path(inOut(Math.max(0, raw - 0.1) / 0.9) * 0.94);
        this.put(home.x + px, home.y + py);
        write(ix, iy, 2);
      });
      el.classList.remove('lifted');
      const [sx, sy] = path(0.94);
      await this.scene.tween(SNAP_MS * 0.7, (k) => write(sx * (1 - k), sy * (1 - k), 2 * (1 - k)), spring);
    } finally {
      this.el.classList.remove('moving');
      el.classList.remove('moving', 'lifted');
      el.style.transform = '';
    }
  }
}

/** Types into an element one character at a time, 35 to 90 ms each, slower at spaces and marks. */
async function type(scene, field, text) {
  if (STILL) {
    field.textContent = text;
    return;
  }
  field.parentElement.classList.add('typing');
  try {
    for (const ch of text) {
      field.textContent += ch;
      await scene.wait((35 + scene.random() * 40) * (/[\s.,@-]/.test(ch) ? 1.4 : 1));
    }
  } finally {
    field.parentElement.classList.remove('typing');
  }
}

/**
 * Someone holds the talk key and speaks, as in the app: the key goes down, the pill shows its
 * three bars, the words are said one at a time, the key comes up and the pill shows what it heard.
 *   key    the key cap                  said   one element per spoken word (may be absent)
 *   pill   gets `listen` while held     heard  where the heard words land, in quotes
 */
async function hear(scene, voice, text) {
  const words = voice.said ? [...voice.said.children] : [];
  if (STILL) return heardAll(voice, text);
  voice.heard.textContent = '';
  for (const w of words) w.style.opacity = '0';
  voice.key.classList.add('down');
  voice.pill.classList.add('listen');
  try {
    await scene.wait(words.length ? 240 : 420);
    for (const w of words) {
      w.style.opacity = '';
      play(w, [{ opacity: 0, transform: 'translate3d(0,5px,0)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'ease-out' });
      await scene.wait(140 + w.textContent.length * 24 + scene.random() * 50);
    }
    await scene.wait(words.length ? 200 : 0);
  } finally {
    voice.key.classList.remove('down');
    voice.pill.classList.remove('listen');
  }
  heardAll(voice, text);
  play(voice.heard, [{ opacity: 0, transform: 'translate3d(-9px,0,0)' }, { opacity: 1, transform: 'none' }], { duration: SNAP_MS * 0.6, easing: snapEasing() });
}
/** What hear() leaves behind: the key up, every word said, and the words in the pill. Empty text clears it. */
function heardAll(voice, text) {
  voice.key.classList.remove('down');
  voice.pill.classList.remove('listen');
  for (const w of voice.said ? voice.said.children : []) w.style.opacity = '';
  voice.heard.textContent = text ? `“${text}”` : '';
}

/**
 * The journal. Each step says how to do itself again and how to reverse itself, and the
 * reversal reports what happened: 'back' (put back and read back), 'kept' (the person
 * changed it since, so it was left), 'soft' (asked for, can't be checked) or 'none'.
 */
class Journal {
  constructor() {
    this.steps = [];
    this.done = 0;
  }

  /** Writes a step down. Call it before the step shows. */
  record(step) {
    this.steps.length = this.done;
    this.steps.push(step);
    this.done++;
    return step;
  }

  /** Reverses the newest step that is still in place. */
  back() {
    if (!this.done) return null;
    const step = this.steps[--this.done];
    step.result = step.undo() || 'back';
    return step;
  }

  /** Does the next step again. */
  forward() {
    if (this.done >= this.steps.length) return null;
    const step = this.steps[this.done++];
    step.result = step.redo() || '';
    return step;
  }
}

/**
 * Two pointers. While the visitor's own pointer is on `el`, the scene waits, and `say` is told.
 * A finger can't hover, so a touch on `el` switches the wait on and off while the scene runs.
 * Pass `touch` as false where nothing would say why the demo stopped: there only a mouse makes it wait.
 */
function giveWay(scene, el, say = () => {}, touch = true) {
  const set = (on) => {
    if (on === scene.holds.has('yours')) return;
    scene.hold('yours', on);
    if (scene.running) say(on);
  };
  el.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && set(true));
  el.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && set(false));
  if (touch) el.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' && scene.running) set(!scene.holds.has('yours'));
  });
  return () => set(false);
}

/**
 * A word with a ring at its end, on something elastic. Drag the ring and the word stretches; let go
 * and both snap back, and `fire` is called. A press, Enter or Space does the same pull for the visitor.
 */
function elastic({ box, word, ring, max = 150, blocked = () => false, fire }) {
  let grab = null;
  function set(px) {
    if (!px) {
      word.style.transform = '';
      ring.style.transform = '';
      return;
    }
    const w = word.offsetWidth || 1;
    word.style.transform = `scale(${(1 + px / w).toFixed(4)},${(1 - Math.min(0.1, px / w / 3)).toFixed(4)})`;
    ring.style.transform = `translate3d(${px.toFixed(1)}px,0,0)`;
  }
  /** How far the ring may travel: never past the edge of the screen. */
  const limit = () => Math.max(4, Math.min(max, root.clientWidth - ring.getBoundingClientRect().right - 8));
  function release() {
    const from = [word.style.transform || 'none', ring.style.transform || 'none'];
    set(0);
    const easing = snapEasing();
    play(word, [{ transform: from[0] }, { transform: 'none' }], { duration: SNAP_MS, easing });
    play(ring, [{ transform: from[1] }, { transform: 'none' }], { duration: SNAP_MS, easing });
  }
  function press() {
    if (blocked()) return;
    if (STILL || root.classList.contains('stopped')) return void fire();
    set(Math.min(64, limit()));
    play(word, [{ transform: 'none' }, { transform: word.style.transform }], { duration: 170, easing: 'ease-out' });
    play(ring, [{ transform: 'none' }, { transform: ring.style.transform }], { duration: 170, easing: 'ease-out' });
    setTimeout(() => {
      release();
      fire();
    }, 190);
  }
  box.addEventListener('pointerdown', (e) => {
    if (blocked() || e.button > 0) return;
    grab = { x: e.clientX, id: e.pointerId, moved: false, dx: 0, limit: limit() };
    box.setPointerCapture(e.pointerId);
    box.classList.add('held');
  });
  box.addEventListener('pointermove', (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const dx = Math.max(0, e.clientX - grab.x);
    if (dx > 4) grab.moved = true;
    grab.dx = dx;
    // The word stretches as far as the screen allows. How far the finger went is what counts.
    set(Math.min(grab.limit, 150 * (1 - Math.exp(-dx / 150))));
  });
  const letGo = (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const { dx, moved } = grab;
    grab = null;
    box.classList.remove('held');
    release();
    if (dx > 22) fire();
    else if (!moved && e.type === 'pointerup') press();
  };
  box.addEventListener('pointerup', letGo);
  box.addEventListener('pointercancel', letGo);
  ring.addEventListener('click', (e) => {
    if (e.detail === 0) press(); // Enter or Space; a mouse or finger is handled above
  });
  return { set, release, limit };
}

window.Bungee = { SPEED, STILL, chance, spring, SNAP_MS, inOut, easeOut, snapEasing, play, fade, Stopped, scenes, Scene, Pointer, type, hear, heardAll, Journal, giveWay, elastic };
})();
