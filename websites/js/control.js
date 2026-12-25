// You stay in charge: Bungee's pointer reaches Send and stops. Only the visitor can answer, with
// Y or N or a click, and, like the real prompt, a click or key made by a script does not count.
(() => {
'use strict';
const { Scene, Pointer, play, giveWay, STILL } = window.Bungee;

const $ = (id) => document.getElementById(id);

function control() {
  const desk = $('c-desk');
  const win = $('c-win');
  const send = $('c-send');
  const ask = $('c-ask');
  const yes = $('c-yes');
  const no = $('c-no');
  const out = $('c-out');
  const again = $('c-again');
  const timer = $('c-timer');

  const scene = new Scene(23);
  const ptr = new Pointer(scene, desk, 'Bungee');
  let waiting = false;

  function open(on) {
    waiting = on;
    ask.classList.toggle('asking', on);
    yes.disabled = !on;
    no.disabled = !on;
  }
  function reset() {
    send.textContent = 'Send';
    send.classList.remove('sent');
    out.textContent = '';
    out.className = 'ask-out';
    again.hidden = true;
  }
  /** The prompt, up and waiting. Also the state a visitor without motion sees. */
  function showAsking() {
    reset();
    ask.style.opacity = '';
    ask.style.transform = '';
    timer.style.transform = '';
    ptr.say('Bungee');
    if (!STILL) {
      ptr.stand(send, 0.5, 0.6);
      ptr.show();
    }
    open(true);
  }
  let answered = false;
  scene.finish = () => {
    scene.stop();
    if (!answered) showAsking();
    ptr.show(false);
  };

  async function approach() {
    answered = false;
    reset();
    open(false);
    ask.style.opacity = '0.25';
    ptr.say('Bungee');
    ptr.stand(win, 0.1, 1, 0, 30);
    ptr.show();
    await scene.wait(300);
    await ptr.moveTo(send, 0.5, 0.6);
    await scene.wait(260);
    ptr.say('asking you');
    ask.style.opacity = '';
    play(ask, [{ opacity: 0.25, transform: 'translate3d(0,12px,0)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
    play(timer, [{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 700, easing: 'cubic-bezier(.2,.8,.2,1)' });
    await scene.wait(420); // the real prompt also holds its buttons for a moment
    open(true);
  }
  const start = () => {
    release();
    return scene.run(approach);
  };
  const release = giveWay(scene, win);

  function answer(allowed, e) {
    if (!waiting) return;
    if (!e.isTrusted) {
      out.className = 'ask-out';
      out.textContent = `That ${e.type === 'click' ? 'click' : 'key press'} came from a script, so it doesn’t count. Only your own does.`;
      return;
    }
    open(false);
    answered = true;
    again.hidden = false;
    if (!allowed) {
      out.className = 'ask-out';
      out.textContent = 'Not sent. A no leaves things untouched.';
      ptr.say('Bungee');
      if (!STILL) scene.run(async () => { await ptr.moveTo(win, 0.3, 0.7); await scene.wait(500); ptr.show(false); });
      return;
    }
    out.className = 'ask-out yes';
    out.textContent = 'Sent. This step can’t be undone, which is why it asked.';
    const sent = () => { send.textContent = 'Sent'; send.classList.add('sent'); };
    if (STILL) return void sent();
    ptr.say('Bungee');
    scene.run(async () => { await ptr.press(send); sent(); await scene.wait(700); ptr.show(false); }).then(sent);
  }
  yes.addEventListener('click', (e) => answer(true, e));
  no.addEventListener('click', (e) => answer(false, e));
  // Y and N answer it while it is asking and in view, unless the visitor is typing or using a shortcut.
  addEventListener('keydown', (e) => {
    if (!waiting || scene.holds.has('off-screen') || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea')) return;
    const key = e.key.toLowerCase();
    if (key !== 'y' && key !== 'n') return;
    e.preventDefault();
    answer(key === 'y', e);
  });
  again.addEventListener('click', () => {
    answered = false;
    if (STILL || document.documentElement.classList.contains('stopped')) showAsking();
    else start();
  });

  showAsking();
  ptr.show(false);
  if (!STILL) {
    // Until the pointer has arrived there is nothing to answer yet.
    ask.style.opacity = '0.25';
    open(false);
  }
  let seen = false;
  return {
    scene,
    enter() {
      if (seen || STILL) return;
      seen = true;
      start();
    },
  };
}

window.Bungee.control = control;
})();
