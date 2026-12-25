// The documentation pages: a Copy button on each block of commands, and which part of the page is being read.
(() => {
'use strict';
for (const head of document.querySelectorAll('.d-code-h')) {
  const code = head.nextElementSibling.firstElementChild;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy copy-quiet';
  button.style.display = 'flex';
  button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent.trim());
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(code);
      button.textContent = 'Selected';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1600);
  });
  head.append(button);
}

const links = new Map([...document.querySelectorAll('.d-toc a')].map((a) => [a.hash.slice(1), a]));
const heads = [...document.querySelectorAll('.doc h2[id]')];
if (links.size) {
  const mark = () => {
    // The last heading above the top third of the window is the part being read.
    const now = heads.filter((h) => h.getBoundingClientRect().top < innerHeight / 3).at(-1) ?? heads[0];
    for (const [id, a] of links) a.classList.toggle('here', id === now.id);
  };
  let queued = false;
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; mark(); }); } }, { passive: true });
  mark();
}
})();
