// Coding agents: the person asks their agent in a terminal, Bungee takes its steps in the app,
// and at Publish both of them wait for the person. The steps can snap back like any others.
(() => {
'use strict';
const { Scene, Pointer, Journal, type, play, fade, snapEasing, giveWay, STILL, SNAP_MS } = window.Bungee;

const $ = (id) => document.getElementById(id);
const quiet = () => STILL || document.documentElement.classList.contains('stopped');

function agents() {
  const ask = $('a-ask');
  const say = $('a-say');
  const lines = [...$('a-log').children];
  const rows = [...$('a-steps').children];
  const menu = $('a-menu');
  const button = $('a-snap');
  const word = $('a-snap-word');
  const [status, note] = [$('a-status').querySelector('.v'), $('a-note').querySelector('.v')];
  const REQUEST = ask.textContent;
  const WAITING = ['wait', $('a-tag').textContent, $('a-line').textContent];

  const scene = new Scene(53);
  const ptr = new Pointer(scene, $('a-desk'));
  const journal = new Journal();
  const release = giveWay(scene, $('a-win'), undefined, false);

  const tickable = (el) => ({ el, write: (on) => el.classList.toggle('on', on), act: () => ptr.click(el.firstElementChild) });
  const TASK = [
    { ...tickable($('a-tests')), doing: 'Ticking “Tests pass”' },
    { ...tickable($('a-log-ok')), doing: 'Ticking “Changelog written”' },
    {
      el: status.parentElement,
      doing: 'Choosing “Ready” in Status',
      write: (on) => { status.textContent = on ? 'Ready' : ''; },
      async act() {
        await ptr.click(status.parentElement, 0.8, 0.5);
        menu.classList.add('open');
        await scene.wait(240);
        await ptr.click($('a-ready'), 0.3, 0.5);
        menu.classList.remove('open');
      },
    },
    {
      el: note.parentElement,
      doing: 'Typing “Fixes the login timeout” into Note',
      write: (on) => { note.textContent = on ? 'Fixes the login timeout' : ''; },
      async act() {
        await ptr.click(note.parentElement, 0.16, 0.5);
        await type(scene, note, 'Fixes the login timeout');
      },
    },
  ];
  // The first two lines are the agent's own work and its look at the window. Then one line for each step, and Publish.
  const FIRST = 2;

  function tell(kind, title, words) {
    $('a-led').className = `led ${kind}`;
    $('a-tag').textContent = title;
    $('a-line').textContent = words;
  }
  function controls() {
    button.disabled = scene.running;
    word.textContent = scene.running || journal.done ? 'Snap back' : 'Run it again';
  }
  /** Before the request: an empty terminal and an untouched checklist. */
  function clear() {
    ask.textContent = '';
    say.classList.add('off');
    for (const li of lines) li.classList.add('off');
    for (const row of rows) row.className = 'step off';
    for (const step of TASK) step.write(false);
    journal.steps.length = 0;
    journal.done = 0;
    tell('', 'Ready', 'Waiting for something to do.');
  }
  const keep = (step) => journal.record({ undo: () => step.write(false), redo: () => step.write(true) });
  /** The end of the task, with nothing moving. Also what a visitor without motion sees. */
  function showDone() {
    clear();
    ask.textContent = REQUEST;
    say.classList.remove('off');
    for (const li of lines) li.classList.remove('off');
    for (const [i, step] of TASK.entries()) {
      keep(step);
      step.write(true);
      rows[i].className = 'step';
    }
    tell(...WAITING);
  }
  function allBack() {
    while (journal.done) {
      journal.back();
      rows[journal.done].classList.add('back');
    }
    tell('', 'Snapped back', `${TASK.length} steps put back, newest first. Publish never ran.`);
  }
  let mode = '';
  // Cleared and about to start. A stop in that moment still has to end with the finished checklist.
  let due = false;
  scene.finish = () => {
    const was = scene.running || due ? mode : '';
    due = false;
    scene.stop();
    menu.classList.remove('open');
    ptr.show(false);
    ptr.say('Bungee');
    if (was === 'snap') allBack();
    else if (was === 'task') showDone();
    controls();
  };

  const arrive = (el, y = 7) => play(el, [{ opacity: 0, transform: `translate3d(0,${y}px,0)` }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  function print(i) {
    lines[i].classList.remove('off');
    arrive(lines[i]);
  }

  async function task() {
    clear();
    controls();
    ptr.say('Bungee');
    await type(scene, ask, REQUEST);
    await scene.wait(420);
    print(0);
    await scene.wait(620);
    print(1);
    tell('work', 'Working', 'Asked by a connected agent. Reading the controls in the Checklist window.');
    ptr.stand($('a-win'), 0.1, 1, 0, 24);
    ptr.show();
    await scene.wait(480);
    for (const [i, step] of TASK.entries()) {
      // The agent asks, Bungee writes the step down, and only then does the app change.
      print(FIRST + i);
      tell('work', `Working, step ${i + 1}`, step.doing);
      keep(step);
      await step.act();
      step.write(true);
      rows[i].className = 'step';
      arrive(rows[i]);
      await scene.wait(160);
    }
    print(lines.length - 1);
    await ptr.moveTo($('a-publish'), 0.15, 0.6);
    ptr.say('asking you');
    tell(...WAITING);
    await scene.wait(500);
    say.classList.remove('off');
    arrive(say);
    await scene.wait(260);
  }

  async function snapBack() {
    ptr.show(false);
    tell('work', 'Snapping back', `Putting ${journal.done} steps back, newest first.`);
    for (let i = journal.done - 1; i >= 0; i--) {
      journal.back();
      rows[i].classList.add('back');
      play(TASK[i].el, [{ transform: 'translate3d(-12px,0,0)' }, { transform: 'none' }], { duration: SNAP_MS, easing: snapEasing() });
      fade(TASK[i].el);
      await scene.wait(150);
    }
    allBack();
  }

  async function go(which, script) {
    release();
    mode = which;
    due = false;
    const run = scene.run(script);
    controls();
    await run;
    if (!scene.running) controls();
  }
  button.addEventListener('click', () => {
    $('a-line').setAttribute('aria-live', 'polite');
    if (journal.done) return void go('snap', snapBack);
    if (!quiet()) return void go('task', task);
    showDone();
    controls();
  });

  showDone();
  controls();
  let seen = false;
  return {
    scene,
    prepare() {
      if (seen || quiet()) return;
      clear();
      mode = 'task';
      due = true;
    },
    enter() {
      if (seen || quiet()) return;
      seen = true;
      go('task', task);
    },
  };
}

window.Bungee.agents = agents;
})();
