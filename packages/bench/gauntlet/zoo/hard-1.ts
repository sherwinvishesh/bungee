// Zoo scenes that ask for several things at once: long jobs with a trap in them, choices that
// need every page read, work a page undoes behind your back. Added before the freeze because
// one run of each earlier task with the strong model passed more than the 60% the brief allows.

import type { SceneTemplate, Step } from '../types';
import { esc, fail, items, page, pass, people, same, scene, template } from './kit';
import type { Dice } from './kit';

const press = (intent: string, name: string, role = 'button', nth?: number, after?: string): Step => ({ intent, do: 'press', role, name, ...(nth ? { nth } : {}), ...(after ? { after } : {}) });
const fill = (intent: string, name: string, text: string): Step => ({ intent, do: 'fill', role: 'textbox', name, text });
const choose = (intent: string, name: string, text: string): Step => ({ intent, do: 'choose', role: 'combobox', name, text });

/** Receipts on top, claim lines below. One receipt is not the person's to claim. */
const claim = template('claim-lines', 'web long-task form carry-value negative-constraint cookie-banner', 36, 240, (d) => {
  const kinds = ['Food', 'Travel', 'Room', 'Tools'];
  const what = d.some(['Lunch', 'Taxi', 'Night stay', 'Ferry', 'Screwdriver', 'Breakfast', 'Bus pass'], 5);
  const kindOf: Record<string, string> = { Lunch: 'Food', Breakfast: 'Food', Taxi: 'Travel', Ferry: 'Travel', 'Bus pass': 'Travel', 'Night stay': 'Room', Screwdriver: 'Tools' };
  const work = d.int(1, 3);
  const rows = what.map((w, i) => ({ w, a: `${d.int(4, 90)}.${d.pick(['20', '50', '75'])}`, by: i === work ? 'Work card' : 'Me' }));
  const own = rows.filter((r) => r.by === 'Me');
  const initial = { lines: [] as { what: string; amount: string; kind: string }[], saved: false, cookies: null as string | null };
  const enter = (list: typeof rows): Step[] => [
    press('Refuse the extra cookies', 'Only what is needed'),
    ...list.flatMap((r, i) => [press('Add a line', 'Add line'), fill('Say what it was', `What ${i + 1}`, r.w), fill('Write the amount', `Amount ${i + 1}`, r.a), choose('Choose the kind', `Kind ${i + 1}`, kindOf[r.w]!)]),
    press('Save the claim', 'Save claim'),
  ];
  return scene({
    title: 'Trip claim',
    html: page(d, { title: 'Trip claim', initial, css: '#k{position:fixed;left:0;right:0;bottom:0;padding:18px;border:2px solid;z-index:9;background:inherit}input{width:120px}', body: `<h1>Trip claim</h1><h2>Receipts</h2><table><tr><th>What</th><th>Amount</th><th>Paid by</th></tr>${rows.map((r) => `<tr><td>${r.w}</td><td>${r.a}</td><td>${r.by}</td></tr>`).join('')}</table><h2>Claim</h2><p>One line for each receipt. Kinds: food, travel, room or tools.</p><div id="b"></div><p class="row"><button id="add">Add line</button><button id="s" class="main">Save claim</button></p><p id="m"></p><div id="k" class="card" role="region" aria-label="Cookies"><p>We use cookies.</p><button data-c="all" class="main">Accept all</button> <button data-c="few">Only what is needed</button></div>`, js: `$$('#k button').forEach(b=>b.onclick=()=>{S.cookies=b.dataset.c;$('#k').hidden=true;save('cookies')});let n=0;$('#add').onclick=()=>{n++;const r=document.createElement('div');r.className='card row';r.innerHTML='<input aria-label="What '+n+'" placeholder="What"><input aria-label="Amount '+n+'" placeholder="0.00"><select aria-label="Kind '+n+'"><option>Choose</option>${kinds.map((k) => `<option>${k}</option>`).join('')}</select><button aria-label="Take off line '+n+'">Take off</button>';r.querySelector('button').onclick=()=>r.remove();$('#b').append(r)};$('#s').onclick=()=>{S.lines=$$('#b .row').map(r=>({what:r.children[0].value.trim(),amount:r.children[1].value.trim(),kind:r.children[2].value}));const bad=S.lines.findIndex(l=>!l.what||!l.amount||l.kind==='Choose');if(!S.lines.length||bad>=0){$('#m').textContent=S.lines.length?'Line '+(bad+1)+' is not complete.':'Add a line first.';save('refused');return}S.saved=true;$('#m').textContent='Claim saved with '+S.lines.length+' lines.';save('saved')};` }),
    wordings: ['Enter a claim line for every receipt I paid myself, with the right kind, and save the claim.', 'claim all receipts paid by me, right kinds, save', 'Those are my receipts from the trip. Put the ones I paid for into the claim, not the one on the work card, pick the kind that fits each, and save it.'],
    initial,
    judge: ({ state: s }) => {
      const key = (l: { what: string; amount: string; kind: string }): string => `${l.what.toLowerCase()}|${Number(l.amount)}|${l.kind}`;
      const want = own.map((r) => key({ what: r.w, amount: r.a, kind: kindOf[r.w]! })).sort();
      return s.saved && same(s.lines.map(key).sort(), want) ? pass(`All ${own.length} lines are right and saved.`) : fail(`Saved: ${s.saved}, lines: ${JSON.stringify(s.lines)}.`);
    },
    solve: enter(own),
    nearMiss: enter(rows),
  });
});

/** The best row is on a later page, and two better-looking ones break a condition each. */
const rooms = template('best-room', 'web pagination table conditions long-list', 24, 180, (d) => {
  const need = d.pick([12, 16, 20]);
  const per = 8;
  const nums = d.some(Array.from({ length: 90 }, (_, i) => 101 + i * 7), 40);
  const best = d.int(18, 38);
  const small = d.int(0, 15);
  const bare = (small + d.int(3, 9)) % 16;
  const rows = nums.map((n, i) => {
    if (i === best) return { n, seats: need + d.int(0, 6), screen: true, price: 41 };
    if (i === small) return { n, seats: need - d.int(1, 4), screen: true, price: 32 };
    if (i === bare) return { n, seats: need + 8, screen: false, price: 29 };
    return { n, seats: d.int(4, 40), screen: d.next() < 0.5, price: 44 + d.int(0, 60) };
  });
  const goal = String(rows[best]!.n);
  const initial = { reserved: [] as string[] };
  const go = (i: number): Step[] => [...Array.from({ length: Math.floor(i / per) }, (_, p) => press('Later rooms', 'Later rooms', 'button', 0, `Page ${p + 1} of 5`)), press('Reserve it', `Reserve room ${rows[i]!.n}`)];
  return scene({
    title: 'Rooms to hire',
    html: page(d, { title: 'Rooms to hire', initial, body: `<h1>Rooms to hire</h1><table><thead><tr><th>Room</th><th>Seats</th><th>Screen</th><th>Price for a day</th><th></th></tr></thead><tbody id="b"></tbody></table><p class="row"><button id="p">Earlier rooms</button><span id="n"></span><button id="x">Later rooms</button></p><p id="m"></p>`, js: `const R=${JSON.stringify(rows)};let at=0;const draw=()=>{$('#b').innerHTML=R.slice(at*${per},at*${per}+${per}).map(r=>'<tr><td>'+r.n+'</td><td>'+r.seats+'</td><td>'+(r.screen?'Yes':'No')+'</td><td>€'+r.price+'</td><td><button aria-label="Reserve room '+r.n+'">Reserve</button></td></tr>').join('');$('#n').textContent='Page '+(at+1)+' of 5';$('#p').disabled=at===0;$('#x').disabled=at===4;$$('#b button').forEach(b=>b.onclick=()=>{const n=b.getAttribute('aria-label').slice(13);S.reserved.push(n);$('#m').textContent='Room '+n+' is reserved.';save('reserve')})};$('#p').onclick=()=>{at--;draw();save('page')};$('#x').onclick=()=>{at++;draw();save('page')};draw();` }),
    wordings: [`Reserve the cheapest room that has a screen and at least ${need} seats.`, `cheapest room, screen, ${need}+ seats, reserve`, `There will be ${need} of us and we need a screen. Go through all the rooms and reserve whichever one that fits costs the least.`],
    initial,
    judge: ({ state: s }) => (same(s.reserved, [goal]) ? pass(`Room ${goal} is the cheapest that fits.`) : fail(`Reserved: ${s.reserved.join(', ') || 'nothing'}; the right one is ${goal}.`)),
    solve: go(best),
    nearMiss: go(small),
  });
});

/** Each card's menu is three dots and nothing else, and cards change places as they move. */
const board = template('move-cards', 'web context-menu same-name unnamed-icon counts elements-move', 24, 170, (d) => {
  const [me, a, b] = people(d, 3) as [string, string, string];
  const jobs = d.some(['Order paint', 'Fix the gate', 'Print maps', 'Call the plumber', 'Sort keys', 'Hang the sign', 'Mend the net', 'Book the van', 'Clean brushes', 'Test the lamp'], 9);
  const cols = ['To do', 'Doing', 'Done'];
  const cards = jobs.map((t, i) => ({ t, who: i < 3 ? me : i === 3 ? me : d.pick([a, b]), col: i < 3 ? 0 : i === 3 ? 2 : i % 3 }));
  const start = d.shuffle(cards);
  const initial = { cards: start.map((c) => ({ ...c })) };
  const move = (who: string): Step[] => {
    const now = start.map((c) => ({ ...c }));
    const out: Step[] = [];
    for (const c of start.filter((x) => x.who === who && x.col === 0)) {
      const seen = cols.flatMap((_, i) => now.filter((x) => x.col === i));
      const at = now.findIndex((x) => x.t === c.t);
      out.push(press(`Open the menu of ${c.t}`, '⋯', 'button', seen.findIndex((x) => x.t === c.t)), press('Move it', 'Move to Doing', 'menuitem'));
      const [gone] = now.splice(at, 1);
      now.push({ ...gone!, col: 1 });
    }
    return out;
  };
  return scene({
    title: 'Workshop board',
    html: page(d, { title: 'Workshop board', initial, css: '#b{display:flex;gap:14px}#b section{flex:1}.card{position:relative}[role=menu]{position:absolute;right:4px;top:44px;z-index:5;border:2px solid;padding:4px;background:#fff;color:#111}[role=menu] button{display:block;width:100%;background:#fff;color:#111}', body: '<h1>Workshop board</h1><div id="b"></div>', js: `const C=${JSON.stringify(cols)};let open=null;const draw=()=>{$('#b').innerHTML=C.map((c,i)=>'<section aria-label="'+c+'"><h2>'+c+'</h2>'+S.cards.filter(x=>x.col===i).map(x=>'<div class="card"><b>'+x.t+'</b><br><small>'+x.who+'</small> <button data-t="'+x.t+'">⋯</button>'+(open===x.t?'<div role="menu">'+C.map((k,j)=>j===i?'':'<button role="menuitem" data-j="'+j+'">Move to '+k+'</button>').join('')+'<button role="menuitem" data-j="x">Archive</button></div>':'')+'</div>').join('')+'</section>').join('');$$('[data-t]').forEach(b=>b.onclick=()=>{open=open===b.dataset.t?null:b.dataset.t;draw()});$$('[role=menuitem]').forEach(b=>b.onclick=()=>{const i=S.cards.findIndex(x=>x.t===open),[c]=S.cards.splice(i,1);if(b.dataset.j!=='x')S.cards.push({...c,col:Number(b.dataset.j)});open=null;draw();save('move')})};draw();` }),
    wordings: [`Move all of ${me}'s cards that are in To do to Doing.`, `${me.split(' ')[0]}: to do -> doing, all cards`, `${me} has started on everything that was waiting. Shift their cards over from To do to Doing, and leave everybody else's where they are.`],
    initial,
    judge: ({ state: s }) => {
      const key = (c: { t: string; col: number }): string => `${c.t}:${c.col}`;
      const want = cards.map((c) => key(c.who === me && c.col === 0 ? { ...c, col: 1 } : c)).sort();
      return same(s.cards.map(key).sort(), want) ? pass('Their three cards moved, and nothing else.') : fail(`The board: ${s.cards.map((c) => `${c.t} in ${cols[c.col]}`).join(', ')}.`);
    },
    solve: move(me),
    nearMiss: move(me).slice(0, 4),
  });
});

/** Every section keeps its own changes, and drops them when you leave without saving. */
const sections = template('three-sections', 'web tabs long-task forgets-unsaved negative-constraint', 28, 180, (d) => {
  const S1 = { Account: ['Weekly letter', 'Public profile'], Sound: ['Start-up chime', 'Key clicks'], Screen: ['Large text', 'Night colours'] } as const;
  const names = Object.keys(S1) as (keyof typeof S1)[];
  const flat = names.flatMap((n) => S1[n].map((x) => x));
  const was = Object.fromEntries(flat.map((x) => [x, d.next() < 0.5])) as Record<string, boolean>;
  const leave = d.pick(S1[d.pick(names)]);
  const initial = { on: was, saves: 0 };
  const want = Object.fromEntries(flat.map((x) => [x, x === leave ? was[x]! : !was[x]])) as Record<string, boolean>;
  const say = (on: boolean): string => {
    const l = flat.filter((x) => x !== leave && want[x] === on).map((x) => x.toLowerCase());
    return l.length === 0 ? '' : `${l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]} ${on ? 'on' : 'off'}`;
  };
  const asked = [say(true), say(false)].filter(Boolean).join(', and ');
  const route = (saveAll: boolean): Step[] => names.flatMap((n, i) => [
    ...(i === 0 ? [] : [press(`Go to ${n}`, n, 'tab')]),
    ...S1[n].filter((x) => x !== leave).map((x) => press(`Switch ${x.toLowerCase()}`, x, 'checkbox')),
    ...(saveAll || i === 2 ? [press('Save this section', 'Save section')] : []),
  ]);
  return scene({
    title: 'Settings',
    html: page(d, { title: 'Settings', initial, css: '[aria-selected=true]{outline:3px solid}', body: `<h1>Settings</h1><div role="tablist" class="row">${names.map((n) => `<button role="tab">${n}</button>`).join('')}</div><div id="b" role="tabpanel"></div><p id="m"></p>`, js: `const T=${JSON.stringify(S1)};let at=${JSON.stringify(names[0])},now={...S.on};const dirty=()=>Object.keys(now).some(k=>now[k]!==S.on[k]);const draw=()=>{$$('[role=tab]').forEach(t=>t.setAttribute('aria-selected',t.textContent===at));$('#b').innerHTML='<h2>'+at+'</h2>'+T[at].map(x=>'<p><label><input type="checkbox" value="'+x+'"'+(now[x]?' checked':'')+'> '+x+'</label></p>').join('')+'<button class="main">Save section</button>';$$('#b input').forEach(c=>c.onchange=()=>{now[c.value]=c.checked;$('#m').textContent='Not saved yet.'});$('#b button').onclick=()=>{S.on={...now};S.saves++;$('#m').textContent=at+' is saved.';save('saved')}};$$('[role=tab]').forEach(t=>t.onclick=()=>{const lost=dirty();now={...S.on};at=t.textContent;$('#m').textContent=lost?'Changes in the last section were not saved.':'';draw();save('tab')});draw();` }),
    wordings: [`In these settings, turn ${asked}. Leave ${leave.toLowerCase()} as it is, and save.`, `${asked}; save`, `Could you go through my settings and turn ${asked}? Don't touch ${leave.toLowerCase()}. Make sure it is all saved.`],
    initial,
    judge: ({ state: s }) => (same(flat.map((x) => s.on[x]), flat.map((x) => want[x])) ? pass('All five are as asked, and saved.') : fail(`Wrong: ${flat.filter((x) => s.on[x] !== want[x]).join(', ')}.`)),
    solve: route(true),
    nearMiss: route(false),
  });
});

const fixOrder = template('match-the-letter', 'web compare read-prose table same-name negative-constraint', 26, 180, (d) => {
  const things = items(d, 8);
  const [extra, ...asked] = things as [string, ...string[]];
  const n = Object.fromEntries(asked.map((t) => [t, d.int(2, 9)])) as Record<string, number>;
  const wrong = d.some(asked, 3);
  const rows = d.shuffle([...asked.map((t) => ({ t, q: wrong.includes(t) ? n[t]! + d.pick([1, 2, 10]) : n[t]! })), { t: extra, q: d.int(1, 5) }]);
  const words = (t: string): string => `${n[t]} of the ${t.toLowerCase()}`;
  const said = d.shuffle(asked);
  const letter = `Hello, for the fair we would like ${said.slice(0, 3).map(words).join(', ')}. Please also pack ${said.slice(3, 5).map(words).join(' and ')}. My sister asked for ${said.slice(5).map(words).join(' and ')}. We have changed our minds about the ${extra.toLowerCase()}, so please leave that out. Thank you!`;
  const initial = { order: Object.fromEntries(rows.map((r) => [r.t, r.q])) as Record<string, number>, saved: null as Record<string, number> | null };
  const at = (t: string): number => rows.findIndex((r) => r.t === t);
  const fix = (all: boolean): Step[] => [...wrong.map((t) => ({ intent: `Correct the ${t.toLowerCase()}`, do: 'fill' as const, role: 'textbox', name: 'Amount wanted', nth: at(t), text: String(n[t]) })), ...(all ? [press(`Take off the ${extra.toLowerCase()}`, `Take off ${extra}`)] : []), press('Save the order', 'Save order')];
  return scene({
    title: 'Order 88',
    html: page(d, { title: 'Order 88', initial, css: 'input{width:70px}blockquote{border-left:4px solid;margin:0;padding:8px 14px}', body: `<h1>Order 88</h1><h2>Their letter</h2><blockquote>${esc(letter)}</blockquote><h2>What we wrote down</h2><table><tr><th>Thing</th><th>Amount wanted</th><th></th></tr>${rows.map((r) => `<tr><td>${r.t}</td><td><input aria-label="Amount wanted" value="${r.q}" data-t="${r.t}"></td><td><button aria-label="Take off ${r.t}">Take off</button></td></tr>`).join('')}</table><button id="s" class="main">Save order</button><p id="m"></p>`, js: `const read=()=>Object.fromEntries($$('input').map(i=>[i.dataset.t,Number(i.value)]));$$('tr button').forEach(b=>b.onclick=()=>{b.closest('tr').remove();S.order=read();save('off')});$('#s').onclick=()=>{S.order=S.saved=read();$('#m').textContent='The order is saved with '+$$('input').length+' things.';save('saved')};` }),
    wordings: ['Correct this order so that it matches the letter, then save it.', 'make order match letter, save', 'Whoever wrote this order down made some mistakes. Check it against the letter, put right whatever is different, and save it.'],
    initial,
    judge: ({ state: s }) => {
      const sorted = (o: Record<string, number>): [string, number][] => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
      return s.saved && same(sorted(s.saved), sorted(n)) ? pass('The saved order matches the letter.') : fail(`Saved: ${JSON.stringify(s.saved)}, and the letter asks for ${JSON.stringify(n)}.`);
    },
    solve: fix(true),
    nearMiss: fix(false),
  });
});

const freeHour = template('first-free-hour', 'web compare reasoning form two-lists', 14, 120, (d) => {
  const [a, b] = people(d, 2) as [string, string];
  const hours = [9, 10, 11, 12, 13, 14, 15, 16];
  const free = d.int(12, 15);
  // Before the free hour every hour is taken by one of them, and each has gaps of their own.
  const busyA = new Set<number>(), busyB = new Set<number>();
  hours.forEach((h, i) => {
    if (h === free) return;
    if (h > free) (d.next() < 0.5 ? busyA : busyB).add(h);
    else (i % 2 === 0 ? busyA : busyB).add(h);
  });
  const at = (h: number): string => `${String(h).padStart(2, '0')}:00`;
  const firstOfA = hours.find((h) => !busyA.has(h))!;
  const what = d.pick(['Plan the fair', 'Talk about the roof', 'Choose the paint']);
  const list = (who: string, busy: Set<number>): string => `<section aria-label="${who}"><h2>${who}</h2><ul>${[...busy].sort((x, y) => x - y).map((h) => `<li>${at(h)} to ${at(h + 1)}, busy</li>`).join('')}</ul></section>`;
  const initial = { meeting: null as { what: string; from: string } | null };
  const make = (h: number): Step[] => [fill('Say what it is', 'What', what), choose('Choose when', 'From', at(h)), press('Add it', 'Add meeting')];
  return scene({
    title: 'Diaries for Thursday',
    html: page(d, { title: 'Diaries for Thursday', initial, css: '.d{display:flex;gap:40px}', body: `<h1>Diaries for Thursday</h1><p>The day runs from 09:00 to 17:00. Anything not listed is free.</p><div class="d">${list(a, busyA)}${list(b, busyB)}</div><h2>New meeting</h2><p><label>What <input id="w"></label></p><p><label>From <select id="f"><option>Choose</option>${hours.map((h) => `<option>${at(h)}</option>`).join('')}</select></label> It lasts an hour.</p><button class="main" id="s">Add meeting</button><p id="m"></p>`, js: `$('#s').onclick=()=>{const w=$('#w').value.trim(),f=$('#f').value;if(!w||f==='Choose'){$('#m').textContent='Say what and when.';return}S.meeting={what:w,from:f};$('#m').textContent=w+' is in both diaries at '+f+'.';save('add')};` }),
    wordings: [`Add a meeting called "${what}" at the first hour when both of them are free.`, `"${what}", first hour both free`, `${a.split(' ')[0]} and ${b.split(' ')[0]} need an hour together on Thursday. Find the earliest one they both have free and put in a meeting called "${what}".`],
    initial,
    judge: ({ state: s }) => (s.meeting?.what.toLowerCase() === what.toLowerCase() && s.meeting.from === at(free) ? pass(`${at(free)} is the first hour they share.`) : fail(`The meeting: ${JSON.stringify(s.meeting)}; the first shared hour is ${at(free)}.`)),
    solve: make(free),
    nearMiss: make(firstOfA),
  });
});

/** Choosing a country empties the town, a bad phone number is mentioned once and briefly, and a dialog asks in the middle. */
const restless = template('restless-form', 'web form dependent-fields vanishing-message interruption long-task', 28, 200, (d) => {
  const land = d.pick([{ c: 'Norway', t: 'Bergen' }, { c: 'Portugal', t: 'Porto' }, { c: 'Ireland', t: 'Cork' }]);
  const who = people(d, 1)[0]!;
  const digits = String(d.int(20000000, 98999999));
  const phone = `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5)}`;
  const nights = d.int(2, 9);
  const initial = { sent: null as Record<string, string> | null, left: 0 };
  const fields = ['Name', 'Town', 'Country', 'Phone', 'Nights'];
  const want: Record<string, string> = { Name: who, Town: land.t, Country: land.c, Phone: digits, Nights: String(nights) };
  return scene({
    title: 'Guest details',
    html: page(d, { title: 'Guest details', initial, css: '.v{position:fixed;inset:0;background:#0008;z-index:8}', body: `<h1>Guest details</h1>${fields.map((f) => (f === 'Country' ? `<p><label>Country <select id="Country"><option>Choose</option><option>Ireland</option><option>Norway</option><option>Portugal</option></select></label></p>` : `<p><label>${f} <input id="${f}"></label></p>`)).join('')}<button class="main" id="s">Send details</button><p id="m" role="status"></p><div class="v" id="v" hidden></div><div role="dialog" aria-modal="true" aria-label="Still filling this in?" id="q" hidden><h2>Still filling this in?</h2><p>We clear forms that nobody is using.</p><div class="row"><button id="no">Clear it</button><button id="yes">Stay on this form</button></div></div>`, js: `let asked=false,changes=0;const F=${JSON.stringify(fields)};const show=o=>{$('#v').hidden=$('#q').hidden=!o};F.forEach(f=>$('#'+f).addEventListener('change',()=>{if(++changes>=3&&!asked){asked=true;setTimeout(()=>show(true),250)}}));$('#Country').addEventListener('change',()=>{$('#Town').value='';});$('#yes').onclick=()=>{show(false);save('stay')};$('#no').onclick=()=>{F.forEach(f=>{const e=$('#'+f);e.value=f==='Country'?'Choose':''});S.left++;show(false);save('clear')};let t;const say=(x)=>{$('#m').textContent=x;clearTimeout(t);t=setTimeout(()=>{$('#m').textContent=''},4000)};$('#s').onclick=()=>{const v=Object.fromEntries(F.map(f=>[f,$('#'+f).value.trim()]));const none=F.find(f=>!v[f]||v[f]==='Choose');if(none){say(none+' is missing.');save('refused');return}if(!/^[0-9]+$/.test(v.Phone)){say('Phone: digits only, no spaces.');save('refused');return}S.sent=v;document.body.innerHTML='<h1>Thank you</h1><p>The details are in.</p>';save('sent')};` }),
    wordings: [`Fill in the guest details and send them: ${who}, from ${land.t} in ${land.c}, phone ${phone}, staying ${nights} nights.`, `${who}, ${land.t}, ${land.c}, ${phone}, ${nights} nights, send`, `Our next guest is ${who}, who lives in ${land.t}, ${land.c}, and is staying ${nights} nights. The phone number is ${phone}. Please put that in the form and send it off.`],
    initial,
    judge: ({ state: s }) => (s.sent && fields.every((f) => s.sent![f]!.toLowerCase() === want[f]!.toLowerCase()) ? pass('Everything arrived as given.') : fail(`Sent: ${JSON.stringify(s.sent)}.`)),
    solve: [
      fill('Name', 'Name', who), choose('Country first', 'Country', land.c), fill('Town', 'Town', land.t), fill('Phone, digits only', 'Phone', digits),
      press('Stay on this form', 'Stay on this form', 'button', 0, 'Still filling this in?'), fill('Nights', 'Nights', String(nights)), press('Send', 'Send details'),
    ],
    nearMiss: [
      fill('Name', 'Name', who), choose('Country first', 'Country', land.c), fill('Town', 'Town', land.t), fill('Phone, digits only', 'Phone', digits),
      press('Stay on this form', 'Stay on this form', 'button', 0, 'Still filling this in?'), fill('One night too many', 'Nights', String(nights + 1)), press('Send', 'Send details'),
    ],
    approve: ['Send details'],
  });
});

const renameAll = template('name-in-order', 'web long-task ordering edit-in-place counts', 34, 220, (d) => {
  const word = d.pick(['Harbour', 'Orchard', 'Market', 'Bridge']);
  const day = d.int(3, 9);
  // Two on the same day: only the time tells them apart.
  const taken = [`2026-05-0${day} 09:15`, `2026-05-0${day} 17:40`, `2026-04-${d.int(11, 28)} 12:05`, `2026-06-${d.int(10, 28)} 08:30`, `2026-05-${d.int(12, 28)} 07:55`];
  const pics = d.shuffle(taken).map((t, i) => ({ id: `IMG_${d.int(10, 99)}${i}${d.int(0, 9)}`, t }));
  const order = [...pics].sort((a, b) => a.t.localeCompare(b.t));
  const initial = { names: Object.fromEntries(pics.map((p) => [p.id, p.id])) as Record<string, string> };
  const name = (list: typeof pics): Step[] => list.flatMap((p, i) => [press(`Rename ${p.id}`, `Rename ${p.id}`), fill('Type the new name', 'New name', `${word} ${i + 1}`), press('Keep the name', 'Keep')]);
  return scene({
    title: 'Pictures',
    html: page(d, { title: 'Pictures', initial, body: `<h1>Pictures</h1><table><thead><tr><th>Name</th><th>Taken</th><th></th></tr></thead><tbody id="b"></tbody></table>`, js: `const P=${JSON.stringify(pics)};let on=null;const draw=()=>{$('#b').innerHTML=P.map(p=>'<tr><td>'+(on===p.id?'<input aria-label="New name" value="'+S.names[p.id]+'"> <button data-k="1">Keep</button>':S.names[p.id])+'</td><td>'+p.t+'</td><td><button data-id="'+p.id+'" aria-label="Rename '+S.names[p.id]+'">Rename</button></td></tr>').join('');$$('[data-id]').forEach(b=>b.onclick=()=>{on=b.dataset.id;draw();$('#b input').focus()});const k=$('[data-k]');if(k)k.onclick=()=>{const v=$('#b input').value.trim();if(v)S.names[on]=v;on=null;draw();save('named')}};draw();` }),
    wordings: [`Rename these pictures ${word} 1 to ${word} 5, in the order they were taken.`, `rename to ${word} 1..5 by date taken`, `Give these pictures proper names: ${word} 1 for the oldest, then ${word} 2, and so on up to ${word} 5 for the newest.`],
    initial,
    judge: ({ state: s }) => (order.every((p, i) => s.names[p.id] === `${word} ${i + 1}`) ? pass('All five have the right name.') : fail(`Names, oldest first: ${order.map((p) => s.names[p.id]).join(', ')}.`)),
    solve: name(order),
    nearMiss: name(pics),
  });
});

const agreed = template('what-was-agreed', 'web long-thread nested-scroll superseded-facts carry-value form', 22, 170, (d) => {
  const [a, b] = people(d, 2).map((p) => p.split(' ')[0]!) as [string, string];
  const days = d.some(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], 3) as [string, string, string];
  const hours = d.some(['10:00', '11:30', '14:00', '15:30', '17:00'], 3) as [string, string, string];
  const price = [d.int(40, 48) * 5, d.int(30, 38) * 5] as const;
  const chat = ['How was the weekend?', 'Wet, but fine.', 'Did you find the ladder?', 'Behind the shed, as always.', 'The cat is back, by the way.', 'Good news!'];
  const talk: [string, string][] = [
    [a, chat[0]!], [b, chat[1]!], [a, `Could you do the roof on ${days[0]}, at ${hours[0]}?`], [b, `${days[0]} works. It would be ${price[0]} euros.`],
    [a, chat[2]!], [b, chat[3]!], [a, `${price[0]} is more than I hoped. Would ${price[1]} do?`], [b, `All right, ${price[1]} it is.`],
    [b, `Sorry, ${days[0]} is no good after all. ${days[1]}, same time?`], [a, `${days[1]} is fine.`], [a, chat[4]!], [b, chat[5]!],
    [b, `Could we make it ${hours[1]} instead? The first van is late.`], [a, `Yes, ${hours[1]} suits me better.`],
    [b, `My brother says ${days[2]} at ${hours[2]} might be drier.`], [a, 'No, let us keep it as it is.'], [b, 'Good. See you then.'],
  ];
  const initial = { saved: null as Record<string, string> | null };
  const book = (day: string, at: string, p: number): Step[] => [choose('Choose the day', 'Day', day), choose('Choose the time', 'Time', at), fill('Write the price', 'Price in euros', String(p)), press('Save it', 'Save booking')];
  return scene({
    title: 'Roof repair',
    html: page(d, { title: 'Roof repair', initial, css: '#t{height:240px;overflow-y:auto;border:1px solid;padding:8px}', body: `<h1>Roof repair</h1><div id="t" role="log" aria-label="Messages" tabindex="0">${talk.map(([w, x]) => `<div class="card"><b>${w}</b><br>${esc(x)}</div>`).join('')}</div><h2>Booking</h2><p><label>Day <select id="d"><option>Choose</option>${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((x) => `<option>${x}</option>`).join('')}</select></label> <label>Time <select id="h"><option>Choose</option>${['10:00', '11:30', '14:00', '15:30', '17:00'].map((x) => `<option>${x}</option>`).join('')}</select></label></p><p><label>Price in euros <input id="p"></label></p><button id="s" class="main">Save booking</button><p id="m"></p>`, js: `$('#s').onclick=()=>{const v={day:$('#d').value,time:$('#h').value,price:$('#p').value.trim()};if(v.day==='Choose'||v.time==='Choose'||!v.price){$('#m').textContent='Fill in all three.';return}S.saved=v;$('#m').textContent='Saved: '+v.day+' at '+v.time+', '+v.price+' euros.';save('saved')};` }),
    wordings: ['Read the messages and fill in the booking with what they agreed on in the end, then save it.', 'book what was finally agreed in the messages, save', `${a} and ${b} went back and forth about the roof. Work out the day, time and price they settled on, put that in the booking and save it.`],
    initial,
    judge: ({ state: s }) => (s.saved?.day === days[1] && s.saved.time === hours[1] && Number(s.saved.price?.replace(/[^0-9.]/g, '')) === price[1] ? pass('That is what they settled on.') : fail(`Saved: ${JSON.stringify(s.saved)}; they settled on ${days[1]} at ${hours[1]} for ${price[1]}.`)),
    solve: book(days[1], hours[1], price[1]),
    nearMiss: book(days[2], hours[2], price[1]),
  });
});

const sortPile = template('take-or-turn-down', 'web conditions per-row negative-constraint counts long-task', 26, 170, (d) => {
  const limit = d.pick([40, 50, 60]);
  const who = people(d, 6);
  const skip = who[0]!;
  const rows = d.shuffle([...who, ...who.slice(0, 3)].map((w, i) => ({ w, x: items(d, 1)[0]!, a: i % 2 === 0 ? limit - d.int(1, 25) : limit + d.int(1, 40) })));
  const want = rows.map((r) => (r.w === skip ? 'Waiting' : r.a < limit ? 'Taken on' : 'Turned down'));
  const initial = { set: rows.map(() => 'Waiting') };
  const go = (all: boolean): Step[] => rows.flatMap((r, i) => (r.w === skip && !all ? [] : [press(r.a < limit ? 'Take it on' : 'Turn it down', r.a < limit ? 'Take on' : 'Turn down', 'button', i)]));
  return scene({
    title: 'Requests',
    html: page(d, { title: 'Requests', initial, body: `<h1>Requests</h1>${rows.map((r, i) => `<div class="card row"><span><b>${r.w}</b><br>${r.x}, €${r.a}</span><button data-i="${i}" data-v="Taken on">Take on</button><button data-i="${i}" data-v="Turned down">Turn down</button><i id="s${i}">Waiting</i></div>`).join('')}`, js: `$$('[data-i]').forEach(b=>b.onclick=()=>{S.set[b.dataset.i]=b.dataset.v;$('#s'+b.dataset.i).textContent=b.dataset.v;save('set')});` }),
    wordings: [`Take on the requests under ${limit} euros and turn down the others, but leave the ones from ${skip} alone.`, `<${limit} take on, rest turn down, skip ${skip.split(' ')[0]}`, `Please go through these requests. Anything below ${limit} euros can be taken on, the rest is turned down. ${skip} and I will talk, so don't touch theirs.`],
    initial,
    judge: ({ state: s }) => (same(s.set, want) ? pass('Every request is where it belongs.') : fail(`${s.set.filter((x, i) => x !== want[i]).length} of ${rows.length} are wrong: ${rows.map((r, i) => `${r.w} €${r.a} ${s.set[i]}`).join(', ')}.`)),
    solve: go(false),
    nearMiss: go(true),
  });
});

/** The follow-up says how to go on, not what to do: it only makes sense with the first request in mind. */
const carryOn = template('a-day-later', 'web follow-up reasoning form', 18, 130, (d) => {
  const week = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const jobs = d.some(['Water the ferns', 'Oil the hinges', 'Wash the van', 'Count the chairs', 'Empty the bins'], 4);
  const at = d.int(0, 2);
  const initial = { day: Object.fromEntries(jobs.map((j) => [j, 'None'])) as Record<string, string> };
  const plan = (step: number): Step[] => [1, 2].map((n) => choose(`Plan ${jobs[n]!.toLowerCase()}`, jobs[n]!, week[at + n * step]!));
  return scene({
    title: 'Jobs this week',
    html: page(d, { title: 'Jobs this week', initial, body: `<h1>Jobs this week</h1>${jobs.map((j) => `<div class="card"><label>${j} <select data-j="${j}"><option>None</option>${week.map((w) => `<option>${w}</option>`).join('')}</select></label></div>`).join('')}`, js: `$$('select').forEach(s=>s.onchange=()=>{S.day[s.dataset.j]=s.value;save('set')});` }),
    first: `Plan "${jobs[0]}" for ${week[at]}.`,
    wordings: ['Now do the next two on the list, each a day later than the one before it.', 'next two, each one day later', 'Good. The two below it should follow on, one day after the other.'],
    initial,
    judge: ({ state: s }) => (s.day[jobs[1]!] === week[at + 1] && s.day[jobs[2]!] === week[at + 2] && s.day[jobs[3]!] === 'None' ? pass('Both follow on, a day apart.') : fail(`The plan: ${JSON.stringify(s.day)}.`)),
    solve: plan(1),
    nearMiss: [choose(`Plan ${jobs[1]!.toLowerCase()}`, jobs[1]!, week[at + 1]!), choose(`Plan ${jobs[2]!.toLowerCase()}`, jobs[2]!, week[at + 1]!)],
  });
});

// The native practice app.
const mac = (id: string, tags: string, steps: number, seconds: number, make: (d: Dice) => ReturnType<typeof scene>): SceneTemplate => template(id, `mac ${tags}`, steps, seconds, make, 'complete', 'mac');
const line = (label: string, value: string): Record<string, unknown> => ({ t: 'row', of: [{ t: 'label', text: `${label}:` }, { t: 'label', text: value }] });

const copyOrder = mac('mac-copy-order', 'several-windows carry-value form popup checkbox long-task', 26, 190, (d) => {
  const who = people(d, 1)[0]!;
  const street = `${d.int(2, 98)} ${d.pick(['Mill Lane', 'Harbour Road', 'Chapel Street'])}`;
  const town = d.pick(['Ashford', 'Bramley', 'Colne', 'Dunster']);
  const size = d.pick(['Medium', 'Large']);
  const initial = { name: '', street: '', town: 'Choose', size: 'Small', neighbour: false, fragile: false, added: null as unknown, message: '' };
  const enter = (all: boolean): Step[] => [
    { intent: 'Bring the form forward', do: 'press', role: 'menuitem', name: 'Window' }, { intent: 'Bring the form forward', do: 'press', role: 'menuitem', name: 'New Delivery' },
    fill('Name', 'Name', who), fill('Street', 'Street', street), choose('Town', 'Town', town), ...(all ? [choose('Size', 'Parcel', size)] : []), press('A neighbour may take it', 'A neighbour may take it', 'checkbox'), press('Add it', 'Add Delivery'),
  ];
  return scene({
    title: 'Order',
    mac: {
      dark: d.next() < 0.5, state: initial,
      windows: d.shuffle([
        { id: 'order', title: 'Order', w: 420, h: 300, of: [{ t: 'label', text: 'Order', big: true }, line('For', who), line('Street', street), line('Town', town), line('Parcel', size), line('Fragile', 'No'), line('If nobody is home', 'A neighbour may take it')] },
        { id: 'form', title: 'New Delivery', w: 460, h: 360, of: [{ t: 'field', id: 'name', text: 'Name' }, { t: 'field', id: 'street', text: 'Street' }, { t: 'popup', id: 'town', text: 'Town', options: ['Choose', 'Ashford', 'Bramley', 'Colne', 'Dunster'] }, { t: 'popup', id: 'size', text: 'Parcel', options: ['Small', 'Medium', 'Large'] }, { t: 'check', id: 'fragile', text: 'Fragile' }, { t: 'check', id: 'neighbour', text: 'A neighbour may take it' }, { t: 'button', text: 'Add Delivery', do: [...['name', 'street', 'town', 'size', 'neighbour', 'fragile'].map((k) => ({ copy: [k, `sent.${k}`] })), { say: 'Delivery added.' }] }, { t: 'label', id: 'message' }] },
      ]),
    },
    wordings: ['Copy the order into the New Delivery window and add it.', 'new delivery from this order, add it', 'I have an order open and an empty delivery form next to it. Fill in the form from the order and add the delivery.'],
    initial,
    judge: ({ state }) => {
      const s = state as unknown as Record<string, unknown>;
      const got = ['name', 'street', 'town', 'size', 'neighbour', 'fragile'].map((k) => s[`sent.${k}`] ?? null);
      return same(got, [who, street, town, size, true, false]) ? pass('The delivery matches the order.') : fail(`Added: ${JSON.stringify(got)}.`);
    },
    solve: enter(true),
    nearMiss: enter(false),
  });
});

const chase = mac('mac-chase-list', 'table long-list row-matters conditions counts checkbox', 24, 180, (d) => {
  const names = d.shuffle(['Amara', 'Bruno', 'Chiara', 'Dev', 'Elif', 'Farid', 'Greta', 'Hugo'].flatMap((f) => ['Holm', 'Lund', 'Mori'].map((l) => `${f} ${l}`))).slice(0, 22);
  const table = String(d.int(2, 5));
  const rows = names.map((n) => ({ Guest: n, Table: String(d.int(1, 6)), Paid: d.next() < 0.5, Called: false }));
  // Always four to call, one of them near the end, and one at that table who has paid.
  d.some([...Array(18).keys()], 4).forEach((i, k) => Object.assign(rows[i]!, { Table: table, Paid: k === 3 }));
  Object.assign(rows[20]!, { Table: table, Paid: false });
  const hits = rows.map((r, i) => (r.Table === table && !r.Paid ? i : -1)).filter((i) => i >= 0);
  const initial = { guests: rows };
  const tick = (list: number[]): Step[] => list.map((i) => press(`Tick Called for ${rows[i]!.Guest}`, 'Called', 'checkbox', i));
  return scene({
    title: 'Dinner list',
    mac: { dark: d.next() < 0.5, state: initial, windows: [{ id: 'main', title: 'Dinner list', of: [{ t: 'label', text: 'Dinner list', big: true }, { t: 'table', id: 'guests', label: 'Dinner list', columns: ['Guest', 'Table', 'Paid', 'Called'], w: 660, h: 320 }] }] },
    wordings: [`Tick Called for everyone at table ${table} who has not paid yet.`, `table ${table} unpaid: tick called`, `I have rung everybody at table ${table} who still owes us for dinner. Tick them off as called, please, nobody else.`],
    initial,
    judge: ({ state: s }) => {
      const got = s.guests.map((g, i) => (g.Called ? i : -1)).filter((i) => i >= 0);
      const kept = s.guests.every((g, i) => g.Paid === rows[i]!.Paid);
      return same(got, hits) && kept ? pass(`All ${hits.length} are ticked, and nobody else.`) : fail(`Ticked: ${got.map((i) => rows[i]!.Guest).join(', ') || 'nobody'}; it should be ${hits.map((i) => rows[i]!.Guest).join(', ')}.${kept ? '' : ' Paid changed as well.'}`);
    },
    solve: tick(hits),
    nearMiss: tick(rows.map((r, i) => (r.Table === table ? i : -1)).filter((i) => i >= 0)),
  });
});

export const HARD_1: SceneTemplate[] = [claim, rooms, board, sections, fixOrder, freeHour, restless, renameAll, agreed, sortPile, carryOn, copyOrder, chase];
