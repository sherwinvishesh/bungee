// Snap back: Bungee does four steps across three small apps, and the visitor drags them back.
// The journal is real. A step the visitor changed afterwards is left alone, and says so.
(() => {
'use strict';
const { Scene, Pointer, Journal, play, fade, snapEasing, giveWay, STILL, SNAP_MS } = window.Bungee;

const $ = (id) => document.getElementById(id);
const NOTE = 'Passport, charger, hiking boots';
const OUT = {
  back: 'Put back.',
  kept: 'Left as you have it: you changed this after Bungee did.',
  soft: 'Asked the app to undo. Bungee can’t check a canvas, so it doesn’t call this reversed.',
};

function snap() {
  const desk = $('s-desk');
  const name = $('s-name');
  const note = $('s-note');
  const toggle = $('s-switch');
  const pin = $('s-pin-dot');
  const rows = [...$('s-steps').children];
  const track = $('s-track');
  const handle = $('s-handle');
  const fill = $('s-fill');
  const tag = $('s-tag');
  const line = $('s-line');
  const led = $('s-led');
  const snapBtn = $('s-snap');
  const redoBtn = $('s-redo');

  const scene = new Scene(11);
  const ptr = new Pointer(scene, desk);
  const journal = new Journal();
  // The status line is read aloud only from the visitor's own press or key. The demo playing by itself stays quiet.
  const aloud = () => line.setAttribute('aria-live', 'polite');
  const targets = [$('s-file'), note, $('s-pin'), $('s-map')];

  // The four steps. Each knows how to do itself and how to reverse itself, and the reversal
  // reports what really happened.
  const STEPS = [
    { doing: 'Renaming “untitled.txt” in Files', redo: () => { name.textContent = 'packing-list.txt'; }, undo: () => { name.textContent = 'untitled.txt'; } },
    {
      doing: 'Typing the list into Notes',
      redo() { if (note.value.trim()) return 'kept'; note.value = NOTE; },
      undo() { if (note.value !== NOTE) return 'kept'; note.value = ''; },
    },
    { doing: 'Switching on “Pin to top”', redo: () => { toggle.classList.add('on'); }, undo: () => { toggle.classList.remove('on'); } },
    { doing: 'Clicking the map in Board', redo: () => { pin.classList.add('on'); }, undo: () => { pin.classList.remove('on'); return 'soft'; } },
  ];

  function status(kind, title, words) {
    led.className = `led ${kind}`;
    tag.textContent = title;
    line.textContent = words;
  }
  function place(k, spring) {
    const x = track.offsetWidth * k;
    const from = handle.style.transform;
    handle.style.transform = `translate3d(${x.toFixed(1)}px,0,0)`;
    fill.style.transform = `scaleX(${k.toFixed(4)})`;
    if (spring && from) play(handle, [{ transform: from }, { transform: handle.style.transform }], { duration: SNAP_MS, easing: snapEasing() });
  }
  function paint() {
    const n = journal.done;
    rows.forEach((row, i) => {
      if (i > 3) return;
      const step = journal.steps[i];
      row.classList.toggle('undone', i >= n);
      row.lastElementChild.textContent = step && i >= n ? OUT[step.result] || OUT.back : step?.result === 'kept' ? OUT.kept : '';
    });
    handle.setAttribute('aria-valuenow', String(n));
    handle.setAttribute('aria-valuetext', `${n} of 4 steps in place`);
    snapBtn.disabled = scene.running || !n;
    redoBtn.disabled = scene.running;
  }
  function say() {
    const n = journal.done;
    if (n === 4) status('wait', 'Done, and waiting for you', '4 steps done. The fifth is Send, and that one asks first.');
    else if (n === 0) status('', 'Snapped back', 'Everything Bungee did is reversed, newest first. Send never ran.');
    else status('', `Snapped back to step ${n}`, `${4 - n} of 4 steps reversed. Drag right to do them again.`);
  }
  /** Moves the journal to n steps in place, one step at a time. */
  function seek(n) {
    n = Math.max(0, Math.min(4, n));
    while (journal.done > n) {
      const i = journal.done - 1;
      journal.back();
      play(targets[i], [{ transform: 'translate3d(-10px,0,0)' }, { transform: 'none' }], { duration: SNAP_MS, easing: snapEasing() });
      fade(targets[i]);
    }
    while (journal.done < n) journal.forward();
    paint();
    say();
  }

  /** Everything in place, nothing moving: the state a visitor without motion sees. */
  function showDone() {
    journal.steps.length = 0;
    journal.done = 0;
    for (const [i, step] of STEPS.entries()) {
      if (i !== 1 || !note.value.trim() || note.value === NOTE) step.redo();
      journal.record({ undo: () => step.undo(), redo: () => step.redo() });
    }
    rows.forEach((row) => row.classList.remove('off'));
    ptr.show(false);
    place(1);
    paint();
    say();
  }
  let snapping = false;
  scene.finish = () => {
    const was = scene.running;
    scene.stop();
    if (was && snapping) {
      seek(0);
      place(0);
    } else if (was || waiting) showDone();
    else paint();
    waiting = false;
  };

  /** The desk as it is before Bungee has done anything. */
  function clear() {
    journal.steps.length = 0;
    journal.done = 0;
    name.textContent = 'untitled.txt';
    note.value = '';
    toggle.classList.remove('on');
    pin.classList.remove('on');
    rows.forEach((row) => { row.className = row.classList.contains('step-wait') ? 'step step-wait off' : 'step off'; row.lastElementChild.textContent = ''; });
    place(0);
    paint();
  }
  // True between the desk being cleared for its entrance and the pointer starting on it.
  let waiting = false;
  async function task() {
    waiting = false;
    clear();
    ptr.stand(desk, 0.5, 1, 0, -20);
    ptr.show();
    for (const [i, step] of STEPS.entries()) {
      status('work', `Working, step ${i + 1} of 5`, step.doing);
      journal.record({ undo: () => step.undo(), redo: () => step.redo() });
      if (i === 0) {
        await ptr.click(targets[0], 0.4, 0.5);
        name.textContent = '';
        name.parentElement.classList.add('typing');
        for (const ch of 'packing-list.txt') { name.textContent += ch; await scene.wait(34 + scene.random() * 30); }
        name.parentElement.classList.remove('typing');
      } else if (i === 1) {
        await ptr.click(note, 0.2, 0.4);
        for (const ch of NOTE) { note.value += ch; await scene.wait(30 + scene.random() * 30); }
      } else if (i === 2) {
        await ptr.click(toggle, 0.5, 0.5);
        step.redo();
      } else {
        await ptr.click(targets[3], 0.62, 0.44);
        step.redo();
      }
      rows[i].classList.remove('off');
      play(rows[i], [{ opacity: 0, transform: 'translate3d(0,7px,0)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      place((i + 1) / 4, true);
      paint();
      await scene.wait(140);
    }
    // The fifth step is Send. The pointer goes to it and stops.
    rows[4].classList.remove('off');
    rows[4].lastElementChild.textContent = 'Not run. It asks first.';
    await ptr.moveTo(rows[4], 0.5, 0.5);
    say();
    await scene.wait(900);
    ptr.show(false);
  }
  const run = async () => {
    release();
    await scene.run(task);
    paint();
  };
  const release = giveWay(scene, desk.querySelector('.s-wins'), (on) => {
    if (on) status('wait', 'Paused', 'Your pointer is on the apps, so Bungee’s waits. Move away and it carries on.');
    else status('work', 'Working', 'Carrying on.');
  });

  // The handle: drag it, or use the arrow keys.
  let drag = null;
  const at = (e) => {
    const r = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  };
  track.addEventListener('pointerdown', (e) => {
    if (scene.running || e.button > 0) return;
    aloud();
    drag = e.pointerId;
    track.setPointerCapture(e.pointerId);
    handle.classList.add('held');
    const k = at(e);
    place(k);
    seek(Math.round(k * 4));
  });
  track.addEventListener('pointermove', (e) => {
    if (drag !== e.pointerId) return;
    const k = at(e);
    place(k);
    const n = Math.round(k * 4);
    if (n !== journal.done) seek(n);
  });
  const drop = (e) => {
    if (drag !== e.pointerId) return;
    drag = null;
    handle.classList.remove('held');
    place(journal.done / 4, true);
  };
  track.addEventListener('pointerup', drop);
  track.addEventListener('pointercancel', drop);
  handle.addEventListener('keydown', (e) => {
    if (scene.running) return;
    const to = { ArrowLeft: journal.done - 1, ArrowDown: journal.done - 1, ArrowRight: journal.done + 1, ArrowUp: journal.done + 1, Home: 0, End: 4 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    aloud();
    seek(to);
    place(journal.done / 4, true);
  });
  // The handle stands where the track says. Whenever the track changes size (a late font, a rotation), it stands there again.
  new ResizeObserver(() => { if (!scene.running && drag === null) place(journal.done / 4); }).observe(track);

  snapBtn.addEventListener('click', async () => {
    aloud();
    if (STILL) {
      seek(0);
      place(0);
      return;
    }
    snapping = true;
    await scene.run(async () => {
      paint();
      while (journal.done) {
        seek(journal.done - 1);
        place(journal.done / 4, true);
        await scene.wait(190);
      }
    });
    snapping = false;
    paint();
  });
  redoBtn.addEventListener('click', () => {
    aloud();
    if (STILL) showDone();
    else run();
  });

  showDone();
  let seen = false;
  return {
    scene,
    // The desk builds itself empty, so the pointer's work is the first thing that happens on it.
    prepare() {
      if (STILL || seen) return;
      waiting = true;
      clear();
    },
    enter() {
      if (seen || STILL) return;
      seen = true;
      // Motion was stopped while the desk was arriving: show the finished work, and leave it there.
      if (document.documentElement.classList.contains('stopped')) {
        scene.finish();
        return;
      }
      run();
    },
  };
}

window.Bungee.snap = snap;
})();
