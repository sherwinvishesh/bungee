// The hero: Bungee's pointer puts the desk together, fills in a form, then pulls the ring at
// the end of the headline, and the work snaps back. The visitor can pull the ring too.
(() => {
'use strict';
const { Scene, Pointer, Journal, type, play, fade, snapEasing, STILL, SNAP_MS, easeOut } = window.Bungee;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;

const DONE = 'Filled in 4 fields. It did not press Create account: that always asks you first.';

function hero() {
  const layer = $('hero-layer');
  const desk = $('hero-desk');
  const win = $('h-win');
  const bar = $('h-bar');
  const rows = [...$('h-steps').children];
  const tag = $('h-tag');
  const line = $('h-step');
  const led = $('h-led');
  const snapBtn = $('h-snap');
  const snapWord = $('h-snap-word');
  const pauseBtn = $('h-pause');
  const progress = $('h-progress');
  const pull = $('pull');
  const word = $('pull-word');
  const ring = $('pull-ring');
  const hint = $('pull-hint');
  const value = (id) => $(id).querySelector('.v');
  const fields = { request: value('h-field'), name: value('h-name'), email: value('h-email'), plan: value('h-plan') };
  const check = $('h-check');

  const scene = new Scene(7);
  const ptr = new Pointer(scene, layer);
  const journal = new Journal();

  // What the task does, as the journal holds it: each step can be done again and reversed.
  const TASK = [
    { field: fields.name, text: 'Mira Costa', doing: 'Typing “Mira Costa” into Name' },
    { field: fields.email, text: 'mira@example.com', doing: 'Typing “mira@example.com” into Email' },
    { field: fields.plan, text: 'Team', doing: 'Choosing “Team” in Plan' },
    { field: null, text: '', doing: 'Ticking “Weekly summary”' },
  ];
  const write = (i, on) => {
    const step = TASK[i];
    if (step.field) step.field.textContent = on ? step.text : '';
    else check.classList.toggle('on', on);
  };
  const target = (i) => (TASK[i].field ? TASK[i].field.parentElement : check);

  function status(kind, title, words) {
    led.className = `led ${kind}`;
    tag.textContent = title;
    line.textContent = words;
  }
  function meter(k) {
    progress.style.transform = `scaleX(${k})`;
  }
  function controls() {
    const running = scene.running;
    pauseBtn.hidden = !running;
    snapBtn.disabled = running;
    snapWord.textContent = running || journal.done ? 'Snap back' : 'Run it again';
  }

  /** The finished task, with nothing moving. Also what a visitor without motion sees. */
  function showDone() {
    journal.steps.length = 0;
    journal.done = 0;
    fields.request.textContent = 'fill in the sign-up form';
    TASK.forEach((_, i) => {
      write(i, true);
      rows[i].className = 'step';
      journal.record({ undo: () => write(i, false), redo: () => write(i, true) });
    });
    status('', 'Done', DONE);
    meter(1);
  }
  function settle() {
    for (const el of [win, bar]) {
      el.style.opacity = '';
      el.style.transform = '';
    }
    $('h-menu').classList.remove('open');
    setPull(0);
    pull.classList.remove('taken');
    ptr.show(false);
    root.classList.remove('intro');
  }
  let mode = '';
  function allBack() {
    const n = journal.steps.length;
    while (journal.done) {
      journal.back();
      rows[journal.done].classList.add('back');
    }
    meter(0);
    status('', 'Snapped back', `${n} steps put back, newest first. The form is as it was before Bungee touched it.`);
  }
  scene.finish = () => {
    const was = scene.running ? mode : '';
    scene.stop();
    settle();
    if (was === 'snap') allBack();
    else if (was === 'task') showDone();
    controls();
  };

  // The pull: the word stretches like something elastic, and the ring goes with it.
  let pulled = 0;
  function setPull(px) {
    pulled = px;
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
  function pullLimit() {
    return Math.max(4, Math.min(96, document.documentElement.clientWidth - ring.getBoundingClientRect().right - 8));
  }
  function release() {
    const from = [word.style.transform || 'none', ring.style.transform || 'none'];
    setPull(0);
    const easing = snapEasing();
    play(word, [{ transform: from[0] }, { transform: 'none' }], { duration: SNAP_MS, easing });
    play(ring, [{ transform: from[1] }, { transform: 'none' }], { duration: SNAP_MS, easing });
  }

  /** Reverses the task, newest step first. Each row is ticked as its step goes back. */
  async function snapBack() {
    if (!journal.done) {
      status('', 'Nothing to snap back', 'Every step is already back where it started. Run it again, then pull.');
      return;
    }
    const n = journal.done;
    hint.classList.add('used'); // keeps its line, so nothing below it moves
    scene.hold('yours', false);
    mode = 'snap';
    await scene.run(async () => {
      controls();
      status('work', 'Snapping back', `Putting ${n} steps back, newest first.`);
      for (let i = n - 1; i >= 0; i--) {
        journal.back();
        rows[i].classList.add('back');
        play(target(i), [{ transform: 'translate3d(-12px,0,0)' }, { transform: 'none' }], { duration: SNAP_MS, easing: snapEasing() });
        fade(target(i));
        meter(i / n);
        await scene.wait(150);
      }
      await scene.wait(200);
      allBack();
    });
    controls();
  }

  /** The task itself: the pointer types the request, then does the four steps. */
  async function task() {
    for (const [i, row] of rows.entries()) {
      row.className = 'step off';
      write(i, false);
    }
    journal.steps.length = 0;
    journal.done = 0;
    fields.request.textContent = '';
    meter(0);
    status('wait', 'Ready', 'Waiting for a request.');
    controls();

    ptr.show();
    await ptr.click($('h-field'), 0.3, 0.5);
    await type(scene, fields.request, 'fill in the sign-up form');
    await scene.wait(260);

    for (const [i, step] of TASK.entries()) {
      status('work', `Working, step ${i + 1} of 4`, step.doing);
      // Written down first, then done: the journal has the step before the screen changes.
      journal.record({ undo: () => write(i, false), redo: () => write(i, true) });
      if (i === 2) {
        await ptr.click($('h-plan'), 0.8, 0.5);
        $('h-menu').classList.add('open');
        await scene.wait(240);
        await ptr.click($('h-team'), 0.3, 0.5);
        $('h-menu').classList.remove('open');
        write(i, true);
      } else if (i === 3) {
        await ptr.click(check.firstElementChild, 0.5, 0.5);
        write(i, true);
      } else {
        await ptr.click(target(i), 0.16, 0.5);
        await type(scene, step.field, step.text);
      }
      rows[i].className = 'step';
      play(rows[i], [{ opacity: 0, transform: 'translate3d(0,7px,0)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      meter((i + 1) / 4);
      await scene.wait(110);
    }
    status('', 'Done', DONE);
    await scene.wait(420);
  }

  /** The whole intro: the desk arrives, the task runs, and the pointer pulls the ring. */
  async function intro() {
    try {
      sessionStorage.setItem('bungee-intro', '1');
    } catch {
      /* private mode: the intro simply plays again next time */
    }
    win.style.opacity = '0';
    bar.style.opacity = '0';
    for (const [i, row] of rows.entries()) {
      row.className = 'step off';
      write(i, false);
    }
    fields.request.textContent = '';
    status('wait', 'Ready', 'Waiting for a request.');
    meter(0);
    root.classList.remove('intro');

    mode = 'task';
    await scene.run(async () => {
      controls();
      const wide = desk.offsetWidth;
      // The bar drops in by itself while the pointer carries the window, so the first key is typed about a second in.
      bar.style.opacity = '';
      play(bar, [{ opacity: 0, transform: 'translate3d(26px,-54px,0) rotate(2deg) scale(.95)' }, { opacity: 1, transform: 'none' }], { duration: SNAP_MS, delay: 220, easing: snapEasing(), fill: 'backwards' });
      await ptr.carry(win, { x: Math.min(220, wide * 0.36), y: 130 });
      await task();

      // Up to the headline, and pull.
      status('', 'Done', 'Now watch the ring at the end of the headline.');
      await ptr.moveTo(ring, 0.5, 0.5);
      pull.classList.add('taken');
      ptr.el.classList.add('down');
      await scene.wait(160);
      const reach = pullLimit();
      const x0 = ptr.x;
      await scene.tween(460, (k) => {
        setPull(reach * k);
        ptr.put(x0 + reach * k, ptr.y);
      }, easeOut);
      await scene.wait(200);
      ptr.el.classList.remove('down');
      release();
      pull.classList.remove('taken');
    });
    if (scene.signal.aborted) return;
    await snapBack();
    if (scene.signal.aborted) return;
    mode = 'rest';
    await scene.run(async () => {
      await scene.wait(500);
      await ptr.moveTo(snapBtn, 0.5, 0.5);
      await scene.wait(900);
      ptr.show(false);
    });
    controls();
  }

  async function again() {
    hint.classList.add('used'); // keeps its line, so nothing below it moves
    scene.hold('yours', false);
    mode = 'task';
    await scene.run(task);
    if (scene.signal.aborted) return;
    ptr.show(false);
    controls();
  }

  // The visitor's controls.
  snapBtn.addEventListener('click', () => (journal.done ? snapBack() : again()));
  pauseBtn.addEventListener('click', () => {
    const on = !scene.holds.has('button');
    scene.hold('button', on);
    pauseBtn.textContent = on ? 'Continue' : 'Pause';
  });

  // Two pointers: when the visitor's pointer comes onto the desk, Bungee's waits.
  let before = null;
  const yours = (on) => {
    if (on === scene.holds.has('yours')) return;
    scene.hold('yours', on);
    if (!scene.running) return;
    if (on) {
      before = [led.className, tag.textContent, line.textContent];
      status('wait', 'Paused', 'Your pointer is on the demo, so Bungee’s waits. Move away and it carries on.');
    } else if (before) {
      [led.className, tag.textContent, line.textContent] = before;
    }
  };
  win.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && yours(true));
  win.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && yours(false));
  win.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' && scene.running) yours(!scene.holds.has('yours'));
  });

  // The ring: drag it, or press it.
  let grab = null;
  /** A pull made up at the headline has to be seen. On a phone the desk is below it, so bring the desk into view. */
  const show = () => {
    const box = bar.getBoundingClientRect();
    if (box.top >= 0 && box.bottom <= innerHeight) return;
    bar.scrollIntoView({ block: 'center', behavior: STILL || root.classList.contains('stopped') ? 'auto' : 'smooth' });
  };
  const fire = () => {
    show();
    if (journal.done) snapBack();
    else status('', 'Nothing to snap back', 'Every step is already back. Press Run it again, then pull.');
  };
  pull.addEventListener('pointerdown', (e) => {
    if (scene.running || e.button > 0) return;
    grab = { x: e.clientX, id: e.pointerId, moved: false, dx: 0, limit: Math.min(150, pullLimit()) };
    pull.setPointerCapture(e.pointerId);
    pull.classList.add('held');
  });
  pull.addEventListener('pointermove', (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const dx = Math.max(0, e.clientX - grab.x);
    if (dx > 4) grab.moved = true;
    grab.dx = dx;
    // The word stretches as far as the screen allows. How far the finger went is what counts.
    setPull(Math.min(grab.limit, 150 * (1 - Math.exp(-dx / 150))));
  });
  const letGo = (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const far = grab.dx;
    const moved = grab.moved;
    grab = null;
    pull.classList.remove('held');
    release();
    if (far > 22) fire();
    else if (!moved && e.type === 'pointerup') press();
  };
  pull.addEventListener('pointerup', letGo);
  pull.addEventListener('pointercancel', letGo);
  /** A press, or Enter on the ring: the same pull, done for you. */
  function press() {
    if (scene.running) return;
    if (STILL) return void fire();
    setPull(Math.min(64, pullLimit()));
    play(word, [{ transform: 'none' }, { transform: word.style.transform }], { duration: 170, easing: 'ease-out' });
    play(ring, [{ transform: 'none' }, { transform: ring.style.transform }], { duration: 170, easing: 'ease-out' });
    setTimeout(() => {
      release();
      fire();
    }, 190);
  }
  ring.addEventListener('click', (e) => {
    if (e.detail === 0) press(); // Enter or Space; a mouse or finger is handled above
  });

  // Any scroll, tap or key during the intro ends it at once, with the task done.
  const skip = (e) => {
    if (!root.classList.contains('intro-on')) return;
    if (e.type === 'pointerdown' && e.target.closest?.('#h-win, #h-pause')) return;
    if (e.type === 'keydown' && (e.key === 'Tab' || e.key === 'Shift')) return;
    scene.finish();
  };
  for (const name of ['wheel', 'touchmove', 'keydown', 'pointerdown']) addEventListener(name, skip, { passive: true });

  const first = root.classList.contains('intro') && !STILL;
  if (first) {
    root.classList.add('intro-on');
    intro().finally(() => root.classList.remove('intro-on'));
  } else {
    settle();
    showDone();
    controls();
  }

  return { scene };
}

window.Bungee.hero = hero;
})();
