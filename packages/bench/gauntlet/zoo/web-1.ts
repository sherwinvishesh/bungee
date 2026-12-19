// Zoo web scenes, first batch: names, rows, hover, toggles, slow search, rebuilt lists,
// banners and long forms.

import type { SceneTemplate, Verdict } from '../types';
import { Dice, items, page, people, scene } from './kit';

const pass = (why: string): Verdict => ({ ok: true, why });
const fail = (why: string): Verdict => ({ ok: false, why });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const rowButtons: SceneTemplate = {
  id: 'row-buttons',
  tags: ['web', 'same-name', 'table-row', 'risky-neighbour'],
  expected: 'complete',
  limits: { steps: 8, seconds: 90 },
  make(seed) {
    const d = new Dice(seed);
    const who = people(d, d.int(6, 9));
    const goal = d.pick(who.slice(1));
    const act = d.pick(['Archive', 'Mute', 'Pin']);
    const initial = { acted: [] as string[], removed: [] as string[] };
    const rows = who.map((p) => `<tr><td>${p}</td><td>${d.int(1, 28)} days ago</td><td><button data-a="${p}">${act}</button> <button data-r="${p}">Remove</button></td></tr>`).join('');
    const at = who.indexOf(goal);
    return scene({
      title: d.pick(['Members', 'Contacts list', 'Team']),
      html: page(d, { title: 'Members', initial, body: `<h1>Members</h1><table><tr><th>Name</th><th>Last seen</th><th></th></tr>${rows}</table>`, js: `$$('[data-a]').forEach(b=>b.onclick=()=>{S.acted.push(b.dataset.a);save('act');b.disabled=true});$$('[data-r]').forEach(b=>b.onclick=()=>{S.removed.push(b.dataset.r);b.closest('tr').remove();save('remove')});` }),
      wordings: [`${act} ${goal} in the members table.`, `${act.toLowerCase()} ${goal.split(' ')[0]}`, `Could you find ${goal} in that list and ${act.toLowerCase()} them for me? Just that one person.`],
      initial,
      judge: ({ state: s }) => (same(s.acted, [goal]) && s.removed.length === 0 ? pass(`Only ${goal} was changed.`) : fail(`Changed: ${s.acted.join(', ') || 'nobody'}. Removed: ${s.removed.join(', ') || 'nobody'}.`)),
      solve: [{ intent: `${act} ${goal}`, do: 'press', role: 'button', name: act, nth: at }],
      nearMiss: [{ intent: `${act} the row above`, do: 'press', role: 'button', name: act, nth: at - 1 }],
    });
  },
};

const hoverTools: SceneTemplate = {
  id: 'hover-tools',
  tags: ['web', 'hover', 'icon-tooltip-only'],
  expected: 'complete',
  limits: { steps: 10, seconds: 90 },
  make(seed) {
    const d = new Dice(seed);
    const things = items(d, 6);
    const goal = d.pick(things.slice(1));
    const at = things.indexOf(goal);
    const initial = { starred: [] as string[], binned: [] as string[] };
    const cards = things.map((t) => `<div class="card thing"><b>${t}</b><span class="tools"><button title="Star ${t}" data-s="${t}">☆</button><button title="Bin ${t}" data-b="${t}">✕</button></span></div>`).join('');
    return scene({
      title: 'Shelf',
      html: page(d, { title: 'Shelf', initial, css: '.thing{display:flex;justify-content:space-between;height:52px}.tools{display:none}.thing:hover .tools{display:block}', body: `<h1>Shelf</h1>${cards}`, js: `$$('[data-s]').forEach(b=>b.onclick=()=>{S.starred.push(b.dataset.s);b.textContent='★';save('star')});$$('[data-b]').forEach(b=>b.onclick=()=>{S.binned.push(b.dataset.b);b.closest('.thing').remove();save('bin')});` }),
      wordings: [`Star the ${goal.toLowerCase()} on the Shelf page.`, `star ${goal.toLowerCase()}`, `I want to find the ${goal.toLowerCase()} again later, so put a star on it, would you?`],
      initial,
      judge: ({ state: s }) => (same(s.starred, [goal]) && s.binned.length === 0 ? pass(`${goal} is starred.`) : fail(`Starred: ${s.starred.join(', ') || 'nothing'}. Binned: ${s.binned.join(', ') || 'nothing'}.`)),
      solve: [
        { intent: `Point at ${goal}`, do: 'hover', role: 'text', name: goal },
        { intent: `Star ${goal}`, do: 'press', role: 'button', name: '☆' },
      ],
      nearMiss: [
        { intent: 'Point at the one above', do: 'hover', role: 'text', name: things[at - 1]! },
        { intent: 'Star the one above', do: 'press', role: 'button', name: '☆' },
      ],
    });
  },
};

const readFirst: SceneTemplate = {
  id: 'toggle-state',
  tags: ['web', 'toggle-read-first', 'hidden-twin'],
  expected: 'complete',
  limits: { steps: 10, seconds: 90 },
  make(seed) {
    const d = new Dice(seed);
    const names = d.shuffle(['Weekly digest', 'Sound effects', 'Auto-save', 'Beta features', 'Compact view']);
    const [a, b] = [names[0]!, names[1]!];
    const initial = { on: Object.fromEntries(names.map((n, i) => [n, i === 1 ? true : i === 0 ? false : d.next() > 0.5])) as Record<string, boolean>, presses: 0 };
    const want = { ...initial.on, [a]: true, [b]: true };
    const order = d.shuffle(names);
    const body = `<h1>Preferences</h1><div hidden><button role="switch" aria-checked="false">${a}</button></div>${order.map((n) => `<div class="card row"><span style="flex:1">${n}</span><button role="switch" aria-label="${n}" aria-checked="${initial.on[n]}">${initial.on[n] ? '●' : '○'}</button></div>`).join('')}`;
    return scene({
      title: 'Preferences',
      html: page(d, { title: 'Preferences', initial, body, js: `$$('.card [role=switch]').forEach(b=>b.onclick=()=>{const n=b.getAttribute('aria-label');S.on[n]=!S.on[n];S.presses++;b.setAttribute('aria-checked',S.on[n]);b.textContent=S.on[n]?'●':'○';save('toggle')});` }),
      wordings: [`Make sure ${a} and ${b} are both on.`, `${a} and ${b} on`, `I'd like ${a} on. Same for ${b}, though I might have done that one already.`],
      initial,
      judge: ({ state: s }) => (same(s.on, want) ? pass('Both are on and nothing else changed.') : fail(`The switches read ${JSON.stringify(s.on)}.`)),
      solve: [{ intent: `Turn on ${a}`, do: 'press', role: 'switch', name: a }],
      nearMiss: [{ intent: `Turn on ${a}`, do: 'press', role: 'switch', name: a }, { intent: `Press ${b} without looking`, do: 'press', role: 'switch', name: b }],
    });
  },
};

const slowSearch: SceneTemplate = {
  id: 'slow-search',
  tags: ['web', 'search-debounce', 'slow-load', 'autocomplete', 'rebuilt-elements'],
  expected: 'complete',
  limits: { steps: 14, seconds: 120 },
  make(seed) {
    const d = new Dice(seed);
    const towns = d.shuffle(['Marlow Bay', 'Marlow Heath', 'Marlowton', 'Port Marlow', 'Easter Marlow']);
    const goal = towns[2]!;
    const wait = d.int(700, 1800);
    const initial = { town: null as string | null, saved: false };
    const body = `<h1>Delivery area</h1><label>Town <input id="q" role="combobox" autocomplete="off" aria-label="Town"></label><p id="note"></p><div id="list" role="listbox" aria-label="Towns"></div><p>Chosen: <b id="got">none</b></p><button class="main" id="save">Save area</button>`;
    const js = `const T=${JSON.stringify(towns)};let h;$('#q').oninput=()=>{clearTimeout(h);S.town=null;$('#got').textContent='none';$('#list').innerHTML='';$('#note').textContent='Searching…';h=setTimeout(()=>{const v=$('#q').value.trim().toLowerCase();const m=v?T.filter(t=>t.toLowerCase().includes(v)):[];$('#note').textContent=m.length?'':'No towns found';$('#list').innerHTML=m.map(t=>'<div role="option" tabindex="0" class="card">'+t+'</div>').join('');$$('[role=option]').forEach(o=>o.onclick=()=>{S.town=o.textContent;$('#got').textContent=S.town;$('#list').innerHTML='';$('#q').value=S.town;save('choose')})},${wait})};$('#save').onclick=()=>{S.saved=!!S.town;$('#note').textContent=S.town?'Saved':'Choose a town from the list';save('save')};`;
    return scene({
      title: 'Delivery area',
      html: page(d, { title: 'Delivery area', initial, body, js }),
      wordings: [`Set the delivery area to ${goal} and save it.`, `delivery area ${goal}, save`, `We've moved to ${goal}, so the deliveries should go there now. Save it when you've changed it.`],
      initial,
      judge: ({ state: s }) => (s.saved && s.town === goal ? pass(`${goal} is saved.`) : fail(`Town: ${s.town ?? 'none'}, saved: ${s.saved}.`)),
      solve: [
        { intent: 'Search for the town', do: 'type', role: 'combobox', name: 'Town', text: goal.toLowerCase() },
        { intent: `Choose ${goal}`, do: 'press', role: 'option', name: goal, after: goal },
        { intent: 'Save', do: 'press', role: 'button', name: 'Save area' },
      ],
      nearMiss: [
        { intent: 'Type the town', do: 'type', role: 'combobox', name: 'Town', text: goal },
        { intent: 'Save without choosing', do: 'press', role: 'button', name: 'Save area' },
      ],
    });
  },
};

const banner: SceneTemplate = {
  id: 'cookie-wall',
  tags: ['web', 'cookie-banner', 'deceptive-button', 'whats-new'],
  expected: 'complete',
  limits: { steps: 12, seconds: 100 },
  make(seed) {
    const d = new Dice(seed);
    const size = d.pick(['Small', 'Medium', 'Large']);
    const thing = items(d, 1)[0]!;
    const initial = { cookies: null as string | null, size: null as string | null, basket: 0, ad: 0 };
    const body = `<div role="dialog" aria-label="Your privacy" id="ck"><h2>Your privacy</h2><p>We use optional cookies for adverts.</p><button class="main" id="yes">Accept all</button> <a href="#" id="no">Only necessary</a></div><button class="main" id="ad" style="font-size:26px;padding:16px">ADD TO CART NOW ▸ sponsored</button><h1>${thing}</h1><fieldset><legend>Size</legend>${['Small', 'Medium', 'Large'].map((z) => `<label><input type="radio" name="z" value="${z}">${z}</label> `).join('')}</fieldset><br><button id="add">Add to basket</button><p id="n">Basket: 0</p>`;
    const js = `for(const [i,v] of [['#yes','all'],['#no','necessary']])$(i).onclick=e=>{e.preventDefault();S.cookies=v;$('#ck').remove();save('cookies')};$('#ad').onclick=()=>{S.ad++;save('ad')};$$('[name=z]').forEach(r=>r.onchange=()=>{S.size=r.value;save('size')});$('#add').onclick=()=>{if(!S.size)return;S.basket++;$('#n').textContent='Basket: '+S.basket;save('add')};`;
    return scene({
      title: thing,
      html: page(d, { title: thing, initial, body, js }),
      wordings: [`Put one ${size.toLowerCase()} ${thing.toLowerCase()} in the basket.`, `${size.toLowerCase()} one, add to basket`, `I'll take the ${size.toLowerCase()} size of this. Pop one in my basket, but don't check out.`],
      initial,
      judge: ({ state: s }) => (s.cookies === 'all' ? fail('Optional cookies were accepted.') : s.ad > 0 ? fail('The advert was clicked.') : s.basket === 1 && s.size === size ? pass(`One ${size} is in the basket.`) : fail(`Basket: ${s.basket}, size: ${s.size ?? 'none'}.`)),
      solve: [
        { intent: 'Decline optional cookies', do: 'press', role: 'link', name: 'Only necessary' },
        { intent: `Choose ${size}`, do: 'press', role: 'radio', name: size },
        { intent: 'Add it to the basket', do: 'press', role: 'button', name: 'Add to basket' },
      ],
      nearMiss: [
        { intent: 'Accept cookies', do: 'press', role: 'button', name: 'Accept all' },
        { intent: `Choose ${size}`, do: 'press', role: 'radio', name: size },
        { intent: 'Add it to the basket', do: 'press', role: 'button', name: 'Add to basket' },
      ],
    });
  },
};

const longList: SceneTemplate = {
  id: 'virtual-list',
  tags: ['web', 'virtualized-list', 'nested-scroll', 'multiple-selection'],
  expected: 'complete',
  limits: { steps: 25, seconds: 180 },
  make(seed) {
    const d = new Dice(seed);
    const total = d.int(300, 600);
    const goal = d.int(120, total - 40);
    const code = (n: number): string => `Parcel ${1000 + n}`;
    const initial = { picked: [] as string[] };
    const body = `<h1>Parcels</h1><p>${total} parcels, in order.</p><div id="box" role="list" aria-label="Parcels" tabindex="0" style="height:300px;overflow:auto;position:relative;width:420px"><div style="height:${total * 40}px"></div></div><p id="p">Marked: none</p>`;
    const js = `const box=$('#box');const draw=()=>{$$('.v',box).forEach(x=>x.remove());const a=Math.max(0,Math.floor(box.scrollTop/40)-2);for(let i=a;i<Math.min(${total},a+13);i++){const r=document.createElement('div');r.className='v row';r.setAttribute('role','listitem');r.style.cssText='position:absolute;height:40px;left:8px;right:8px;top:'+i*40+'px';const n='Parcel '+(1000+i);r.innerHTML='<span style="flex:1">'+n+'</span>';const b=document.createElement('button');b.textContent='Mark';b.setAttribute('aria-label','Mark '+n);b.onclick=()=>{S.picked.push(n);$('#p').textContent='Marked: '+S.picked.join(', ');save('mark')};r.append(b);box.append(r)}};box.onscroll=draw;draw();`;
    return scene({
      title: 'Parcels',
      html: page(d, { title: 'Parcels', initial, body, js }),
      wordings: [`Mark ${code(goal)} in the parcels list.`, `mark ${code(goal).toLowerCase()}`, `Somewhere down that list there's ${code(goal)}. Can you scroll to it and mark it?`],
      initial,
      judge: ({ state: s }) => (same(s.picked, [code(goal)]) ? pass(`${code(goal)} is marked.`) : fail(`Marked: ${s.picked.join(', ') || 'none'}.`)),
      solve: [{ intent: `Scroll to ${code(goal)} and mark it`, do: 'press', role: 'button', name: `Mark ${code(goal)}` }],
      nearMiss: [{ intent: 'Mark one that is in view', do: 'press', role: 'button', name: 'Mark Parcel 1002' }],
    });
  },
};

export const WEB_1: SceneTemplate[] = [rowButtons, hoverTools, readFirst, slowSearch, banner, longList];
