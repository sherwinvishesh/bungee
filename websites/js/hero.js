// The hero: a small Mac screen with Bungee's pill at the bottom. Someone holds the talk key and says
// a whole job, Bungee's pointer does it, and the ring at the end of the headline snaps it all back.
// Two more jobs follow by themselves. The visitor can hold the key too: the one on the page, or the
// real one on their keyboard.
(() => {
'use strict';
const { Scene, Pointer, Journal, elastic, type, play, fade, snapEasing, STILL, SNAP_MS, easeOut } = window.Bungee;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const value = (id) => $(id).querySelector('.v');

/**
 * Three jobs. Each step says what the pill shows while it runs, what the journal calls it, how it
 * is written and unwritten, and what the pointer does. `soft` marks a step Bungee can ask an app to
 * undo and can't check afterwards.
 */
function jobs(scene, ptr) {
  const text = (el, on, off = '') => (yes) => { el.textContent = yes ? on : off; };
  const typed = (field, words, name) => ({
    doing: `Typing “${words}” into ${name}`, label: `Typed “${words}” into ${name}`, at: field.parentElement, write: text(field, words),
    async act() {
      await ptr.click(field.parentElement, 0.16, 0.5);
      await type(scene, field, words);
    },
  });
  const chosen = (field, menu, option, words, name) => ({
    doing: `Choosing “${words}” in ${name}`, label: `Chose “${words}” in ${name}`, at: field.parentElement, write: text(field, words),
    async act() {
      await ptr.click(field.parentElement, 0.82, 0.5);
      menu.classList.add('open');
      await scene.wait(220);
      await ptr.click(option, 0.3, 0.5);
      menu.classList.remove('open');
      field.textContent = words;
    },
  });

  // The pictures lie in the order the camera numbered them. The times say which was taken first.
  const pics = [...$('w-pics').querySelectorAll('.pic')].sort((a, b) => a.dataset.at.localeCompare(b.dataset.at));
  const rename = (pic, i) => {
    const name = pic.querySelector('.v');
    const [from, to] = [pic.dataset.name, `Harbour ${i + 1}`];
    return {
      doing: `Renaming ${from}, taken at ${pic.dataset.at}`, label: `Renamed ${from} to “${to}”`, at: pic, write: text(name, to, from),
      async act() {
        await ptr.click(name.parentElement, 0.3, 0.5);
        name.textContent = '';
        await type(scene, name, to);
      },
    };
  };

  const scan = $('d-scan');
  const meet = $('d-meet');
  const row = (n) => `translate3d(0,${n * 100}%,0)`;
  return {
    pics: {
      win: $('w-pics'), say: 'Rename these pictures Harbour 1 to 5, in the order they were taken',
      reading: 'Reading the names and times in Pictures', done: 'Renamed 5 pictures, earliest first.',
      steps: pics.map(rename),
    },
    diary: {
      win: $('w-diary'), say: 'Add ‘Plan the fair’ at the first hour Priya and I are both free',
      reading: 'Reading both diaries', done: 'Added “Plan the fair” at 13:00, the first hour you’re both free.',
      /** Bungee's eye goes down the hours and rests on the first one that is free in both columns. */
      async look() {
        scan.style.opacity = '1';
        try {
          for (let n = 0; n < 4; n++) {
            await scene.tween(n ? 150 : 1, (k) => { scan.style.transform = row(n - 1 + k); });
            await scene.wait(190);
          }
          await scene.tween(150, (k) => { scan.style.transform = row(3 + k); });
          await scene.wait(260);
        } finally {
          scan.style.opacity = '';
        }
      },
      steps: [
        typed(value('d-what'), 'Plan the fair', 'What'),
        chosen(value('d-from'), $('d-menu'), $('d-one'), '13:00', 'From'),
        {
          doing: 'Pressing Add', label: 'Pressed Add', soft: true, at: meet, write: (yes) => meet.classList.toggle('on', yes),
          async act() {
            await ptr.click($('d-add'), 0.5, 0.5);
            meet.classList.add('on');
          },
        },
      ],
    },
    form: {
      win: $('w-form'), say: 'Fill in the sign-up form with my details',
      reading: 'Reading the controls in Forms', done: 'Filled in 4 fields. It did not press Create account: that always asks you first.',
      steps: [
        typed(value('h-name'), 'Mira Costa', 'Name'),
        typed(value('h-email'), 'mira@example.com', 'Email'),
        chosen(value('h-plan'), $('h-menu'), $('h-team'), 'Team', 'Plan'),
        {
          doing: 'Ticking “Weekly summary”', label: 'Ticked “Weekly summary”', at: $('h-check'), write: (yes) => $('h-check').classList.toggle('on', yes),
          async act() {
            await ptr.click($('h-check').firstElementChild, 0.5, 0.5);
            $('h-check').classList.add('on');
          },
        },
      ],
    },
  };
}

function hero() {
  const screen = $('h-screen');
  const pill = $('h-bar');
  const doing = $('h-doing');
  const said = $('h-said');
  const panel = $('h-panel');
  const list = $('h-steps');
  const asked = $('h-asked');
  const snapBtn = $('h-snap');
  const snapWord = $('h-snap-word');
  const result = $('h-result');
  const key = $('h-key');
  const pull = $('pull');
  const ring = $('pull-ring');
  const chips = [...document.querySelectorAll('[data-job]')];

  const scene = new Scene(7);
  const ptr = new Pointer(scene, $('hero-layer'));
  const journal = new Journal();
  const JOBS = jobs(scene, ptr);
  let job = JOBS.pics;
  let next = 'diary';
  let mode = '';
  // The page ships the ring switched off, so that without scripts it is not a button that does nothing.
  ring.disabled = false;
  // What happened is read aloud only after the visitor's own press. The demo playing by itself stays quiet.
  const aloud = () => result.setAttribute('aria-live', 'polite');
  const quiet = () => STILL || root.classList.contains('stopped');

  /** The pill: at rest, listening, what it heard, the step it is on, or the result. As in the app. */
  function face(name, words = '') {
    screen.dataset.face = name;
    doing.textContent = words;
  }
  function open(on) {
    panel.classList.toggle('open', on);
    panel.inert = !on;
  }
  function tell(words) {
    result.textContent = words;
  }
  function controls() {
    snapBtn.disabled = scene.running;
    snapWord.textContent = scene.running || journal.done ? 'Snap back' : 'Do it again';
  }
  function rowsFor(steps) {
    list.replaceChildren(...steps.map((s) => {
      const li = document.createElement('li');
      li.className = `step${s.soft ? ' step-soft' : ''}`;
      li.append($('h-mark').content.cloneNode(true));
      li.querySelector('.step-label').textContent = s.label;
      return li;
    }));
  }
  /** Brings a job's window to the front, as it was before Bungee touched it. */
  function pick(name) {
    job = JOBS[name];
    const names = Object.keys(JOBS);
    next = names[(names.indexOf(name) + 1) % names.length];
    for (const { win } of Object.values(JOBS)) win.classList.toggle('front', win === job.win);
    for (const chip of chips) chip.setAttribute('aria-pressed', String(chip.dataset.job === name));
    for (const s of job.steps) s.write(false);
    journal.steps.length = 0;
    journal.done = 0;
    asked.textContent = `“${job.say}”`;
    rowsFor(job.steps);
  }
  const record = (s) => journal.record({ undo: () => { s.write(false); return s.soft ? 'soft' : 'back'; }, redo: () => s.write(true) });

  /** The finished job, with nothing moving. Also what a visitor without motion sees. */
  function showDone() {
    journal.steps.length = 0;
    journal.done = 0;
    for (const [i, s] of job.steps.entries()) {
      s.write(true);
      record(s);
      list.children[i].classList.remove('back', 'off');
    }
    face('result', 'Done');
    tell(job.done);
    open(true);
  }
  const soft = () => (job.steps.some((s) => s.soft) ? ' One was a press, so Bungee asked the app to undo it and can’t check.' : '');
  function allBack(n) {
    while (journal.done) {
      journal.back();
      list.children[journal.done].classList.add('back');
    }
    face('result', 'Snapped back');
    tell(`${n} ${n === 1 ? 'step' : 'steps'} put back, newest first.${soft()}`);
    open(true);
  }
  function settle() {
    for (const { win } of Object.values(JOBS)) { win.style.opacity = ''; win.style.transform = ''; }
    for (const m of [$('h-menu'), $('d-menu')]) m.classList.remove('open');
    $('d-scan').style.opacity = '';
    key.classList.remove('down');
    said.replaceChildren();
    pill.classList.remove('paused');
    band.set(0);
    pull.classList.remove('taken');
    ptr.show(false);
    root.classList.remove('intro');
  }
  scene.finish = () => {
    const was = scene.running ? mode : '';
    const n = journal.done;
    scene.stop();
    settle();
    if (root.classList.contains('intro-on')) {
      for (const j of Object.values(JOBS)) for (const s of j.steps) s.write(true);
      showDone();
    } else if (was === 'snap') allBack(n);
    else if (was === 'job') showDone();
    controls();
  };

  /** Someone holds the key and says it: the bars move, the words come one at a time, the key comes up. */
  async function listen(held) {
    open(false);
    tell('');
    face('listen');
    key.classList.add('down');
    said.replaceChildren(...job.say.split(' ').map((w) => Object.assign(document.createElement('span'), { textContent: w })));
    for (const w of said.children) w.style.opacity = '0';
    try {
      await scene.wait(260);
      for (const w of said.children) {
        // Let go early and the rest of the sentence is said at once.
        const quick = held && !held.on;
        w.style.opacity = '';
        play(w, [{ opacity: 0, transform: 'translate3d(0,9px,0)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'ease-out' });
        await scene.wait(quick ? 26 : 80 + w.textContent.length * 17 + scene.random() * 40);
      }
      while (held?.on) await scene.wait(40);
      await scene.wait(180);
    } finally {
      key.classList.remove('down');
    }
    face('heard', `“${job.say}”`);
    await scene.wait(620);
  }

  /** The job itself. Every step is written in the journal before the screen changes. */
  async function work() {
    face('work', job.reading);
    for (const li of list.children) li.className = `${li.classList.contains('step-soft') ? 'step step-soft' : 'step'} off`;
    ptr.stand(pill, 0.12, 0.5);
    ptr.show();
    if (job.look) await job.look();
    else await scene.wait(480);
    for (const [i, s] of job.steps.entries()) {
      face('work', s.doing);
      record(s);
      await s.act();
      s.write(true);
      list.children[i].classList.remove('off');
      await scene.wait(90);
    }
    face('result', 'Done');
    tell(job.done);
    open(true);
    list.style.opacity = '';
    for (const [i, li] of [...list.children].entries()) play(li, [{ opacity: 0, transform: 'translate3d(0,10px,0)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: i * 45, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
    await scene.wait(500);
  }

  async function snapBack() {
    const n = journal.done;
    if (!n) {
      tell('Every step is already back where it started.');
      return false;
    }
    scene.hold('yours', false);
    mode = 'snap';
    const whole = await scene.run(async () => {
      controls();
      open(true);
      face('work', 'Snapping back, newest first');
      for (let i = n - 1; i >= 0; i--) {
        const at = job.steps[i].at;
        journal.back();
        list.children[i].classList.add('back');
        play(at, [{ transform: 'translate3d(-14px,0,0)' }, { transform: 'none' }], { duration: SNAP_MS, easing: snapEasing() });
        fade(at);
        await scene.wait(170);
      }
      await scene.wait(160);
      allBack(n);
    });
    if (whole) controls();
    return whole;
  }

  /** Runs a job from the spoken words to the result. */
  async function run(name, held) {
    pick(name);
    mode = 'job';
    if (quiet()) {
      showDone();
      controls();
      return;
    }
    scene.hold('yours', false);
    const whole = await scene.run(async () => {
      controls();
      await listen(held);
      await work();
      ptr.show(false);
    });
    // Cut short by another job: that one has the controls now.
    if (whole) controls();
  }

  /**
   * What the page does by itself: the windows arrive, the first job is said and done, the pointer pulls
   * the ring and it all snaps back, and then the other two jobs follow. Scrolling doesn't end it: the
   * scene waits while it is off screen. A job the visitor starts does, and so do Stop motion and Esc twice.
   */
  async function intro() {
    try {
      sessionStorage.setItem('bungee-intro', '1');
    } catch {
      /* private mode: the headline simply arrives again next time */
    }
    for (const j of Object.values(JOBS)) for (const s of j.steps) s.write(false);
    pick('pics');
    open(false);
    face('rest');
    const wins = Object.values(JOBS).map((j) => j.win);
    root.classList.remove('intro');
    wins.forEach((win, i) => play(win, [{ opacity: 0, transform: `translate3d(${[-70, 80, 60][i]}px,${[50, 30, 90][i]}px,0) rotate(${[-2, 2, 3][i]}deg) scale(.94)` }, { transform: 'none' }], { duration: SNAP_MS, delay: 90 + i * 110, easing: snapEasing(), fill: 'backwards' }));
    play(pill, [{ opacity: 0, transform: 'translate3d(0,46px,0) scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: SNAP_MS, delay: 380, easing: snapEasing(), fill: 'backwards' });

    mode = 'job';
    const whole = await scene.run(async () => {
      controls();
      await scene.wait(700);
      await listen();
      await work();
      tell('Now watch the ring at the end of the headline.');
      await ptr.moveTo(ring, 0.5, 0.5);
      pull.classList.add('taken');
      ptr.el.classList.add('down');
      await scene.wait(160);
      const reach = Math.min(96, band.limit());
      const x0 = ptr.x;
      await scene.tween(460, (k) => {
        band.set(reach * k);
        ptr.put(x0 + reach * k, ptr.y);
      }, easeOut);
      await scene.wait(200);
      ptr.el.classList.remove('down');
      band.release();
      pull.classList.remove('taken');
    });
    if (!whole) return;
    ptr.show(false);
    if (!(await snapBack())) return;
    mode = 'job';
    const all = await scene.run(async () => {
      controls();
      for (const name of ['diary', 'form']) {
        await scene.wait(1000);
        pick(name);
        await listen();
        await work();
        ptr.show(false);
      }
    });
    if (!all) return;
    controls();
    key.classList.add('invite');
  }

  // The visitor's controls.
  /** Brings the screen into view when something done elsewhere on the page happens on it. */
  function show() {
    const box = pill.getBoundingClientRect();
    if (box.top >= 0 && box.bottom <= innerHeight) return;
    pill.scrollIntoView({ block: 'center', behavior: quiet() ? 'auto' : 'smooth' });
  }
  const begin = (name, held) => {
    root.classList.remove('intro-on');
    if (scene.running) scene.finish();
    key.classList.remove('invite');
    aloud();
    return run(name, held);
  };
  snapBtn.addEventListener('click', () => {
    aloud();
    if (journal.done) snapBack();
    else begin(Object.keys(JOBS).find((name) => JOBS[name] === job));
  });
  for (const chip of chips) chip.addEventListener('click', () => { show(); begin(chip.dataset.job); });
  $('h-stop').addEventListener('click', () => scene.finish());

  // Hold to talk. The page has no microphone: while the key is down it says the next job for the visitor.
  let held = null;
  const hold = () => {
    if (held?.on) return;
    held = { on: true };
    begin(next, held);
  };
  const letGo = () => { if (held) held.on = false; };
  key.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    key.setPointerCapture(e.pointerId);
    hold();
  });
  key.addEventListener('pointerup', letGo);
  key.addEventListener('pointercancel', letGo);
  key.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press on a phone is the hold itself
  key.addEventListener('click', (e) => { if (e.detail === 0) begin(next); }); // Enter, Space or a screen reader
  // The real key. Alone only: with another key or modifier it is somebody's shortcut.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Alt') {
      if (held?.on && held.keyboard) { letGo(); scene.finish(); }
      return;
    }
    if (e.repeat || e.ctrlKey || e.metaKey || e.shiftKey || scene.holds.has('off-screen')) return;
    e.preventDefault();
    hold();
    if (held) held.keyboard = true;
  });
  addEventListener('keyup', (e) => {
    if (e.key !== 'Alt' || !held?.keyboard) return;
    e.preventDefault();
    letGo();
  });
  addEventListener('blur', letGo);

  // Two pointers: when the visitor's moves on the window Bungee is working in, Bungee's waits, and
  // carries on once theirs has been still for a moment.
  let before = null;
  let still = 0;
  const yours = (on) => {
    clearTimeout(still);
    if (on) still = setTimeout(() => yours(false), 1400);
    if (on === scene.holds.has('yours')) return;
    scene.hold('yours', on);
    pill.classList.toggle('paused', on);
    if (!scene.running) return;
    if (on) {
      before = [screen.dataset.face, doing.textContent];
      face('work', 'Paused while you use the mouse');
    } else if (before) face(...before);
  };
  for (const { win } of Object.values(JOBS)) {
    win.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && win === job.win && scene.running && screen.dataset.face === 'work') yours(true); });
    win.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') yours(false); });
  }

  // The ring: drag it, or press it.
  const band = elastic({
    box: pull, word: $('pull-word'), ring, blocked: () => scene.running,
    fire() {
      show();
      aloud();
      snapBack();
    },
  });

  if (root.classList.contains('intro') && !STILL) {
    root.classList.add('intro-on');
    intro().finally(() => root.classList.remove('intro-on'));
  } else {
    pick('pics');
    settle();
    showDone();
    controls();
  }
  return { scene };
}

window.Bungee.hero = hero;
})();
