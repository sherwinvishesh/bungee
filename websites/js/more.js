// The smaller demos: the real jobs and their times, the privacy switch, the model slot, instant commands, the numbers and the loop.
(() => {
'use strict';
const { Scene, Pointer, hear, heardAll, play, snapEasing, giveWay, STILL, SNAP_MS, SPEED, easeOut } = window.Bungee;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const quiet = () => STILL || root.classList.contains('stopped');

/** Jobs: press a time and it runs as long as the job really took. One at a time. */
function asks() {
  const rows = [...$('ask-list').children].map((row) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ask-t';
    const time = row.querySelector('p.ask-t');
    button.append(...time.childNodes);
    time.replaceWith(button);
    const ms = Number(row.dataset.ms);
    const shown = button.querySelector('.ask-s');
    const seconds = (ms / 1000).toFixed(1);
    button.setAttribute('aria-label', `Sit through these ${seconds} seconds`);
    return { row, button, shown, seconds, ms, bar: row.querySelector('.ask-bar') };
  });
  const scene = new Scene(29);
  let on = null;
  const rest = () => {
    if (!on) return;
    on.row.classList.remove('on');
    on.bar.style.removeProperty('--k');
    on.shown.textContent = on.seconds;
    on = null;
  };
  async function sit(r) {
    const same = on === r;
    scene.stop();
    rest();
    if (same || quiet()) return;
    on = r;
    r.row.classList.add('on');
    const whole = await scene.run(() => scene.tween(r.ms, (k) => {
      r.bar.style.setProperty('--k', k.toFixed(4));
      const now = ((r.ms * k) / 1000).toFixed(1);
      if (now !== r.shown.textContent) r.shown.textContent = now;
    }, (k) => k));
    if (whole && on === r) setTimeout(() => { if (on === r && !scene.running) rest(); }, 900);
  }
  for (const r of rows) r.button.addEventListener('click', () => sit(r));
  scene.finish = () => { scene.stop(); rest(); };
  let seen = false;
  return { scene, enter() { if (!seen && !quiet()) { seen = true; sit(rows[0]); } } };
}

/** Privacy: one switch decides where the request goes, and the table shows what that means. */
function privacy() {
  const grid = $('p-grid');
  const button = $('p-switch');
  const wire = $('p-wire');
  const scene = new Scene(31);
  const [inside, outside] = [wire.querySelector('.pk-in'), wire.querySelector('.pk-out')];
  let running = [];

  function packets() {
    for (const a of running) a.cancel();
    running = [];
    if (quiet()) return;
    const local = grid.dataset.mode === 'local';
    const dot = local ? inside : outside;
    let from = 0;
    let far = wire.querySelector('.cable').offsetWidth;
    if (local) {
      const [a, b] = [...wire.querySelectorAll('.node-mac .chipbox')].map((el) => el.offsetLeft + el.offsetWidth / 2);
      from = a;
      far = b - a;
    }
    const at = (x) => `translate3d(${(from + x).toFixed(1)}px,0,0)`;
    const a = play(dot, [
      { transform: at(0), opacity: 0 },
      { transform: at(0), opacity: 1, offset: 0.08 },
      { transform: at(far), opacity: 1, offset: 0.46 },
      { transform: at(far), opacity: 1, offset: 0.54 },
      { transform: at(0), opacity: 1, offset: 0.92 },
      { transform: at(0), opacity: 0 },
    ], { duration: 1500, iterations: 3, easing: 'ease-in-out' });
    if (a) running.push(a);
  }
  function set(local) {
    grid.dataset.mode = local ? 'local' : 'cloud';
    button.setAttribute('aria-checked', String(local));
    button.firstElementChild.classList.toggle('on', local);
    packets();
  }
  button.addEventListener('click', () => set(grid.dataset.mode !== 'local'));
  scene.finish = () => { for (const a of running) a.cancel(); };
  let seen = false;
  return { scene, enter() { if (!seen) { seen = true; packets(); } } };
}

/** Models: each one plugs into the same slot. */
function models() {
  const desk = $('m-desk');
  const plugs = $('m-plugs');
  const slot = $('m-slot-in');
  const scene = new Scene(37);
  const ptr = new Pointer(scene, desk);
  const buttons = new Map();

  for (const el of $('m-list').children) {
    if (el.matches('.list-h')) {
      const h = document.createElement('h3');
      h.className = 'list-h';
      h.textContent = el.textContent;
      plugs.append(h);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'plug';
    b.append(el.dataset.name, el.querySelector('.st').cloneNode(true));
    b.addEventListener('click', () => {
      // The visitor chose: Bungee's pointer stops choosing, and from here the slot is read aloud.
      scene.stop();
      ptr.show(false);
      slot.setAttribute('aria-live', 'polite');
      choose(el.dataset.name, true);
    });
    buttons.set(el.dataset.name, [b, el]);
    plugs.append(b);
  }
  function choose(name, moved) {
    for (const [key, [b]] of buttons) b.setAttribute('aria-pressed', String(key === name));
    slot.replaceChildren(...[...buttons.get(name)[1].children].map((n) => n.cloneNode(true)));
    if (moved) play(slot, [{ transform: 'translate3d(-26px,0,0)', opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: SNAP_MS, easing: snapEasing() });
  }
  choose('Ollama', false);
  // Two pointers: while the visitor's mouse is on the desk, Bungee's waits.
  giveWay(scene, desk, undefined, false);
  scene.finish = () => { scene.stop(); ptr.show(false); choose('Ollama', false); };
  let seen = false;
  return {
    scene,
    enter() {
      if (seen || quiet()) return;
      seen = true;
      scene.run(async () => {
        ptr.stand(desk, 0.3, 1, 0, -10);
        ptr.show();
        for (const name of ['OpenAI', 'Ollama']) {
          await ptr.click(buttons.get(name)[0], 0.3, 0.5);
          choose(name, true);
          await scene.wait(1100);
        }
        ptr.show(false);
      });
    },
  };
}

/** Fast: three instant commands. In the app you hold the key and say one; here the visitor presses it. */
function fast() {
  const page = $('f-page');
  const tabs = $('f-tabs');
  const out = $('f-out');
  const strip = $('f-strip');
  const desk = page.closest('.desk');
  const scene = new Scene(41);
  // The person's key, and Bungee's pill at the bottom of the window. No pointer: nothing here is clicked.
  const voice = { key: $('f-key'), pill: $('f-pill'), heard: $('f-heard') };
  let rest = 0;
  let down = 0;
  let zoom = 0;
  const draw = () => { page.style.transform = `translate3d(0,${-down * 62}px,0) scale(${1 + zoom * 0.16})`; };
  const DO = {
    scroll() { down = (down + 1) % 4; draw(); return down ? 'Scrolled down.' : 'At the bottom, so back to the top.'; },
    zoom() { zoom = (zoom + 1) % 3; draw(); return zoom ? 'Zoomed in.' : 'Back to normal size.'; },
    tab() {
      const extra = tabs.querySelectorAll('.tab').length;
      if (extra >= 3) { [...tabs.children].slice(1).forEach((t) => t.remove()); tabs.firstElementChild.classList.add('on'); return 'Closed the extra tabs.'; }
      const t = document.createElement('span');
      t.className = 'tab on';
      t.textContent = 'New tab';
      tabs.querySelector('.on')?.classList.remove('on');
      tabs.append(t);
      play(t, [{ transform: 'translate3d(0,10px,0)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: SNAP_MS, easing: snapEasing() });
      return 'Opened a tab.';
    },
  };
  /** The pill shows what it heard, the command runs at once, and a moment later the pill is at rest again. */
  function run(name, words, shown = false) {
    clearTimeout(rest);
    heardAll(voice, words);
    out.textContent = `${DO[name]()} No model was asked.`;
    if (quiet()) return;
    if (!shown) play(voice.heard, [{ opacity: 0, transform: 'translate3d(-9px,0,0)' }, { opacity: 1, transform: 'none' }], { duration: SNAP_MS * 0.6, easing: snapEasing() });
    rest = setTimeout(() => heardAll(voice, ''), 1700);
  }
  for (const b of desk.querySelectorAll('.cmd')) {
    b.addEventListener('click', () => {
      scene.stop();
      out.setAttribute('aria-live', 'polite');
      run(b.dataset.cmd, b.textContent);
      if (quiet()) return;
      // The visitor's press stands in for holding the key: it dips for a moment.
      voice.key.classList.add('down');
      setTimeout(() => voice.key.classList.remove('down'), 170);
    });
  }

  // The strip drifts three times across, then rests. It is a list of real command names.
  let drift = null;
  if (!STILL) {
    strip.append(...[...strip.children].map((n) => n.cloneNode(true)));
    drift = play(strip, [{ transform: 'translate3d(0,0,0)' }, { transform: 'translate3d(-50%,0,0)' }], { duration: 38000, iterations: 3, easing: 'linear' });
    drift?.pause();
  }
  scene.finish = () => { scene.stop(); clearTimeout(rest); heardAll(voice, ''); for (const b of desk.querySelectorAll('.cmd')) b.classList.remove('is-pressed'); drift?.cancel(); };
  const pause = scene.pause.bind(scene);
  scene.pause = (on) => { pause(on); if (drift && drift.playState !== 'finished' && drift.playState !== 'idle') { if (on) drift.pause(); else drift.play(); } };
  let seen = false;
  return {
    scene,
    enter() {
      if (seen || quiet()) return;
      seen = true;
      // Two commands, said one after the other: the key goes down, the bars move, and it is done.
      scene.run(async () => {
        await scene.wait(500);
        for (const name of ['scroll', 'tab']) {
          const b = desk.querySelector(`.cmd[data-cmd="${name}"]`);
          b.classList.add('is-pressed');
          try {
            await hear(scene, voice, b.textContent);
          } finally {
            b.classList.remove('is-pressed');
          }
          run(name, b.textContent, true);
          await scene.wait(1300);
        }
      });
    },
  };
}

/** Numbers: every real-screen run as a square, and the pointer underlines its own miss. */
function numbers() {
  const layer = $('numbers').querySelector('.wrap');
  layer.style.position = 'relative';
  const miss = $('n-miss');
  const scene = new Scene(43);
  const ptr = new Pointer(scene, layer);
  for (const grid of document.querySelectorAll('.waffle')) {
    const pass = Number(grid.dataset.pass);
    const cells = [];
    for (let i = 0; i < Number(grid.dataset.total); i++) {
      const c = document.createElement('i');
      if (i < pass) { c.className = 'p'; c.style.setProperty('--i', String(i)); }
      cells.push(c);
    }
    grid.append(...cells);
  }
  giveWay(scene, $('numbers-title'), undefined, false);
  scene.finish = () => { scene.stop(); ptr.show(false); miss.classList.add('marked'); };
  let seen = false;
  return {
    scene,
    enter() {
      if (seen || quiet()) return;
      seen = true;
      scene.run(async () => {
        ptr.stand(miss, 0, 1, -60, 70);
        ptr.show();
        await ptr.moveTo(miss, 0, 1.02);
        ptr.el.classList.add('down');
        miss.classList.add('marked');
        const a = ptr.at(miss, 0, 1.02);
        const b = ptr.at(miss, 1, 1.02);
        await scene.tween(520 * SPEED, (k) => ptr.put(a.x + (b.x - a.x) * k, a.y), easeOut);
        ptr.el.classList.remove('down');
        ptr.aim = [miss, 1, 1.02];
        await scene.wait(900);
        ptr.show(false);
      });
    },
  };
}

/** How it works: the pointer walks the six steps, and each lights as it is reached. */
function how() {
  const layer = $('how-layer');
  layer.style.position = 'relative';
  const loop = $('how-loop');
  const items = [...loop.children];
  const fill = document.createElement('i');
  fill.className = 'loop-fill';
  fill.setAttribute('aria-hidden', 'true');
  loop.prepend(fill);
  const scene = new Scene(47);
  const ptr = new Pointer(scene, layer);
  const wide = () => getComputedStyle(loop).gridTemplateColumns.split(' ').length > 1;
  const draw = (k) => { fill.style.transform = wide() ? `scaleX(${k})` : `scaleY(${k})`; };
  const rest = () => { items.forEach((li) => li.classList.remove('lit')); draw(0); ptr.show(false); };
  /** Where the walk ends: every step lit and the whole line drawn. What the button shows when motion is off. */
  const whole = () => { items.forEach((li) => li.classList.add('lit')); draw(1); };
  const release = giveWay(scene, loop, undefined, false);
  scene.finish = () => { scene.stop(); rest(); };

  async function walk() {
    rest();
    ptr.stand(items[0].firstElementChild, 0.5, 0.5, -40, 60);
    ptr.show();
    for (let lap = 0; lap < 2; lap++) {
      for (const [i, li] of items.entries()) {
        ptr.say(li.querySelector('h3').textContent.replace('.', '').toLowerCase());
        await ptr.moveTo(li.firstElementChild, 0.5, 0.5);
        li.classList.add('lit');
        const k0 = i ? (i - 0.5) / 6 : 0;
        scene.tween(260, (k) => draw(k0 + ((i + 0.5) / 6 - k0) * k)).catch(() => {});
        await scene.wait(520);
      }
      await scene.wait(300);
      if (lap === 0) { items.forEach((li) => li.classList.remove('lit')); draw(0); }
    }
    ptr.say('Bungee');
    await scene.wait(500);
    ptr.show(false);
  }
  $('how-play').addEventListener('click', () => {
    if (quiet()) return void whole();
    release();
    scene.run(walk);
  });
  let seen = false;
  return { scene, enter() { if (!seen && !quiet()) { seen = true; scene.run(walk); } } };
}

window.Bungee.asks = asks;
window.Bungee.privacy = privacy;
window.Bungee.models = models;
window.Bungee.fast = fast;
window.Bungee.numbers = numbers;
window.Bungee.how = how;
})();
