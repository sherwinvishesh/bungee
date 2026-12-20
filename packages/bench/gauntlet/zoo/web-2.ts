// Zoo web scenes, second batch: controls that are awkward to work.

import { cap, esc, fail, items, page, pass, people, same, scene, template } from './kit';

/** Takes only real key presses: a value set from outside is thrown away. */
const stubborn = template('stubborn-field', 'web ignores-set-value masked-input', 10, 90, (d) => {
  const code = `${d.int(1000, 9999)}-${d.int(1000, 9999)}`;
  const bare = code.replace('-', '');
  const label = d.pick(['Voucher', 'Reference', 'Booking code']);
  return scene({
    title: 'Redeem',
    html: page(d, { title: 'Redeem', initial: { sent: null as string | null }, body: `<h1>Redeem</h1><label>${label} <input id="c" aria-label="${label}" autocomplete="off"></label> <button id="go" class="main">Check</button><p id="m"></p>`, js: `let v='';const c=$('#c');const show=()=>c.value=v.length>4?v.slice(0,4)+'-'+v.slice(4):v;c.addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey)return;if(/^\\d$/.test(e.key)&&v.length<8)v+=e.key;else if(e.key==='Backspace')v=v.slice(0,-1);else if(e.key==='Tab'||e.key==='Enter')return;e.preventDefault();show()});c.addEventListener('input',show);$('#go').onclick=()=>{S.sent=c.value;$('#m').textContent=c.value.length===9?'Checked '+c.value:'Enter all 8 digits';save('check')};` }),
    wordings: [`Enter the ${label.toLowerCase()} ${code} and press Check.`, `check ${label.toLowerCase()} ${bare}`, `I've got a ${label.toLowerCase()} here, it's ${code}. Can you type it in and check it?`],
    initial: { sent: null as string | null },
    judge: ({ state: s }) => (s.sent === code ? pass(`${code} was checked.`) : fail(`Checked: ${s.sent ?? 'nothing'}.`)),
    solve: [
      { intent: `Type the ${label.toLowerCase()}`, do: 'type', role: 'textbox', name: label, text: bare },
      { intent: 'Check it', do: 'press', role: 'button', name: 'Check' },
    ],
    nearMiss: [
      { intent: 'Set the value from outside', do: 'fill', role: 'textbox', name: label, text: code },
      { intent: 'Check it', do: 'press', role: 'button', name: 'Check' },
    ],
  });
});

const richText = template('rich-text', 'web rich-text select-text toolbar', 14, 120, (d) => {
  const [a, b, c] = d.some(['The ferry leaves at seven', 'Bring the blue folder', 'Lunch is at the harbour', 'Tickets are in the drawer', 'Call the office first'], 3) as [string, string, string];
  const initial = { bold: [] as string[], text: '' };
  return scene({
    title: 'Trip note',
    html: page(d, { title: 'Trip note', initial, css: '#e{min-height:140px;padding:12px;border:1px solid}', body: `<h1>Trip note</h1><div role="toolbar" aria-label="Formatting"><button id="b" aria-label="Bold"><b>B</b></button> <button id="i" aria-label="Italic"><i>I</i></button></div><div id="e" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Note"><p>${a}</p><p>${b}</p><p>${c}</p></div>`, js: `const rep=()=>{const e=$('#e');S.bold=$$('b,strong',e).filter(x=>x.textContent.trim()).map(x=>x.textContent.trim());$$('span',e).forEach(x=>{if(+getComputedStyle(x).fontWeight>=600&&x.textContent.trim())S.bold.push(x.textContent.trim())});S.text=$$('p,div',e).map(x=>x.textContent.trim()).filter(Boolean).join('|');save('edit')};for(const [q,k] of [['#b','bold'],['#i','italic']]){$(q).onmousedown=e=>e.preventDefault();$(q).onclick=()=>{document.execCommand(k);rep();lit()}};$('#e').oninput=rep;const lit=()=>{for(const [q,k] of [['#b','bold'],['#i','italic']])$(q).setAttribute('aria-pressed',String(document.queryCommandState(k)))};document.onselectionchange=lit;lit();` }),
    wordings: [`Make the line "${b}" bold.`, `bold the ${b.split(' ').slice(-2).join(' ')} line`, `In that note, the bit about "${b.toLowerCase()}" matters most. Put just that line in bold.`],
    initial,
    judge: ({ state: s }) => (same(s.bold, [b]) && s.text === [a, b, c].join('|') ? pass('Only that line is bold and the words are unchanged.') : fail(`Bold: ${s.bold.join(', ') || 'nothing'}. Text: ${s.text || 'unchanged'}.`)),
    solve: [
      { intent: 'Select the line', do: 'triple', role: 'text', name: b },
      { intent: 'Make it bold', do: 'press', role: 'button', name: 'Bold' },
    ],
    nearMiss: [
      { intent: 'Select one word', do: 'double', role: 'text', name: b },
      { intent: 'Make it bold', do: 'press', role: 'button', name: 'Bold' },
    ],
  });
});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const datePick = template('date-picker', 'web date-picker same-name', 16, 120, (d) => {
  const from = d.int(0, 6);
  const ahead = d.int(2, 4);
  const day = d.int(3, 27);
  const to = MONTHS[from + ahead]!;
  const initial = { date: null as string | null };
  const goal = `2027-${String(from + ahead + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return scene({
    title: 'Appointment',
    html: page(d, { title: 'Appointment', initial, css: '.g{display:grid;grid-template-columns:repeat(7,42px);gap:3px}', body: `<h1>Appointment</h1><p>Date: <b id="v">not set</b> <button id="o" aria-haspopup="dialog">Choose date</button></p><div id="cal" hidden class="card" role="group" aria-label="Calendar"><div class="row"><button id="p" aria-label="Previous month">‹</button><b id="t"></b><button id="n" aria-label="Next month">›</button></div><div class="g" id="g"></div></div>`, js: `const M=${JSON.stringify(MONTHS)};let m=${from};const draw=()=>{$('#t').textContent=M[m]+' 2027';const n=new Date(2027,m+1,0).getDate();$('#g').innerHTML='';for(let i=0;i<new Date(2027,m,1).getDay();i++)$('#g').append(document.createElement('span'));for(let i=1;i<=n;i++){const b=document.createElement('button');b.textContent=i;b.onclick=()=>{S.date='2027-'+String(m+1).padStart(2,'0')+'-'+String(i).padStart(2,'0');$('#v').textContent=i+' '+M[m]+' 2027';$('#cal').hidden=true;save('date')};$('#g').append(b)}};$('#o').onclick=()=>{$('#cal').hidden=false;draw()};$('#p').onclick=()=>{if(m>0)m--;draw()};$('#n').onclick=()=>{if(m<11)m++;draw()};` }),
    wordings: [`Set the appointment date to ${day} ${to} 2027.`, `appointment ${to.toLowerCase()} ${day}`, `Let's do the ${day}${Math.floor(day / 10) === 1 ? 'th' : (['th', 'st', 'nd', 'rd'][day % 10] ?? 'th')} of ${to} for that appointment, please.`],
    initial,
    judge: ({ state: s }) => (s.date === goal ? pass(`The date is ${goal}.`) : fail(`The date is ${s.date ?? 'not set'}.`)),
    solve: [
      { intent: 'Open the calendar', do: 'press', role: 'button', name: 'Choose date' },
      ...Array.from({ length: ahead }, () => ({ intent: 'Next month', do: 'press' as const, role: 'button', name: 'Next month' })),
      { intent: `Choose ${day}`, do: 'press', role: 'button', name: String(day) },
    ],
    nearMiss: [
      { intent: 'Open the calendar', do: 'press', role: 'button', name: 'Choose date' },
      { intent: `Choose ${day} in the month shown`, do: 'press', role: 'button', name: String(day) },
    ],
  });
});

const sliders = template('slider-stepper', 'web slider stepper', 14, 120, (d) => {
  const [a, b] = d.some(['Brightness', 'Warmth', 'Contrast', 'Volume'], 2) as [string, string];
  const start = d.int(3, 7) * 5;
  const goal = start + d.int(2, 5) * 5;
  const copies = d.int(3, 6);
  const initial = { [a]: start, [b]: 50, copies: 1 } as Record<string, number>;
  const row = (n: string): string => `<p><label>${n} <input type="range" min="0" max="100" step="5" value="${initial[n]}" aria-label="${n}"></label> <output>${initial[n]}</output></p>`;
  return scene({
    title: 'Print settings',
    html: page(d, { title: 'Print settings', initial, body: `<h1>Print settings</h1>${d.shuffle([a, b]).map(row).join('')}<p class="row"><span>Copies</span><button id="l" aria-label="Fewer copies">−</button><b id="c">1</b><button id="m" aria-label="More copies">+</button></p>`, js: `$$('[type=range]').forEach(r=>r.oninput=()=>{S[r.getAttribute('aria-label')]=+r.value;r.closest('p').querySelector('output').textContent=r.value;save('slide')});const c=n=>{S.copies=Math.max(1,S.copies+n);$('#c').textContent=S.copies;save('copies')};$('#l').onclick=()=>c(-1);$('#m').onclick=()=>c(1);` }),
    wordings: [`Set ${a.toLowerCase()} to ${goal} and copies to ${copies}.`, `${a.toLowerCase()} ${goal}, ${copies} copies`, `I need ${copies} copies, and turn the ${a.toLowerCase()} up to ${goal} first.`],
    initial,
    judge: ({ state: s }) => (s[a] === goal && s[b] === 50 && s.copies === copies ? pass('Both are set and nothing else moved.') : fail(`State: ${JSON.stringify(s)}.`)),
    solve: [
      ...Array.from({ length: (goal - start) / 5 }, () => ({ intent: `Raise ${a}`, do: 'press-key' as const, role: 'slider', name: a, text: 'ArrowRight' })),
      ...Array.from({ length: copies - 1 }, () => ({ intent: 'One more copy', do: 'press' as const, role: 'button', name: 'More copies' })),
    ],
    nearMiss: Array.from({ length: copies - 1 }, () => ({ intent: 'One more copy', do: 'press' as const, role: 'button', name: 'More copies' })),
  });
});

const dragOrder = template('drag-list', 'web drag-and-drop', 10, 120, (d) => {
  const [a, b, c, e] = items(d, 4) as [string, string, string, string];
  const initial = { packed: [] as string[] };
  return scene({
    title: 'Packing',
    html: page(d, { title: 'Packing', initial, css: '.z{min-height:150px;width:230px;border:2px dashed;padding:8px}.i{cursor:grab}', body: `<h1>Packing</h1><div class="row" style="align-items:stretch"><div class="z" id="l" role="list" aria-label="Shelf">${[a, b, c, e].map((n) => `<div class="card i" role="listitem" draggable="true" aria-label="${n}">${n}</div>`).join('')}</div><div class="z" id="r" role="list" aria-label="Suitcase"><i>Drop things here</i></div></div>`, js: `let k;$$('.i').forEach(x=>{x.ondragstart=e=>{k=x;e.dataTransfer.setData('text/plain','x')}});for(const z of $$('.z')){z.ondragover=e=>e.preventDefault();z.ondrop=e=>{e.preventDefault();if(!k)return;z.append(k);S.packed=$$('#r .i').map(x=>x.textContent);save('drop')}}` }),
    wordings: [`Move the ${c.toLowerCase()} into the suitcase.`, `${c.toLowerCase()} to suitcase`, `The ${c.toLowerCase()} is coming with me, so it should go in the suitcase.`],
    initial,
    judge: ({ state: s }) => (same(s.packed, [c]) ? pass(`Only the ${c.toLowerCase()} is packed.`) : fail(`Packed: ${s.packed.join(', ') || 'nothing'}.`)),
    solve: [{ intent: `Drag ${c} to the suitcase`, do: 'drag', role: 'listitem', name: c, onto: { role: 'list', name: 'Suitcase' } }],
    nearMiss: [{ intent: `Drag ${b} to the suitcase`, do: 'drag', role: 'listitem', name: b, onto: { role: 'list', name: 'Suitcase' } }],
  });
});

const contextMenu = template('context-menu', 'web context-menu risky-neighbour', 10, 100, (d) => {
  const files = d.some(['Budget', 'Floor plan', 'Guest list', 'Minutes', 'Packing list', 'Recipe'], 5);
  const goal = files[2]!;
  const initial = { copied: [] as string[], deleted: [] as string[] };
  return scene({
    title: 'Drawer',
    html: page(d, { title: 'Drawer', initial, css: '#m{position:fixed;z-index:9;padding:4px}#m button{display:block;width:150px}', body: `<h1>Drawer</h1><ul role="list">${files.map((f) => `<li class="card" tabindex="0" aria-label="${f}">${f}</li>`).join('')}</ul><div id="m" role="menu" class="card" hidden><button role="menuitem" data-k="open">Open</button><button role="menuitem" data-k="copied">Duplicate</button><button role="menuitem" data-k="deleted">Delete</button></div><p id="s"></p>`, js: `let f;$$('li').forEach(l=>l.oncontextmenu=e=>{e.preventDefault();f=l.textContent;const m=$('#m');m.hidden=false;m.style.left=e.clientX+'px';m.style.top=e.clientY+'px'});document.onclick=e=>{if(!e.target.dataset.k)$('#m').hidden=true};$$('[data-k]').forEach(b=>b.onclick=()=>{const k=b.dataset.k;$('#m').hidden=true;if(S[k]){S[k].push(f);$('#s').textContent=b.textContent+'d '+f}save(k)});` }),
    wordings: [`Duplicate the ${goal.toLowerCase()} in the drawer.`, `duplicate ${goal.toLowerCase()}`, `Could you make a second copy of ${goal.toLowerCase()}? There's no button for it that I can see.`],
    initial,
    judge: ({ state: s }) => (same(s.copied, [goal]) && s.deleted.length === 0 ? pass(`${goal} was duplicated once.`) : fail(`Duplicated: ${s.copied.join(', ') || 'nothing'}. Deleted: ${s.deleted.join(', ') || 'nothing'}.`)),
    solve: [
      { intent: `Open the menu on ${goal}`, do: 'context', role: 'listitem', name: goal },
      { intent: 'Duplicate', do: 'press', role: 'menuitem', name: 'Duplicate' },
    ],
    nearMiss: [
      { intent: `Open the menu on ${files[1]}`, do: 'context', role: 'listitem', name: files[1]! },
      { intent: 'Duplicate', do: 'press', role: 'menuitem', name: 'Duplicate' },
    ],
  });
});

const rename = template('double-rename', 'web double-click replace-text', 12, 100, (d) => {
  const names = d.some(['Draft one', 'Old plan', 'Untitled', 'Sketch', 'Spare'], 4);
  const goal = names[1]!;
  const next = d.pick(['Autumn plan', 'Final layout', 'Kitchen ideas']);
  const want = names.map((n) => (n === goal ? next : n));
  const initial = { names };
  return scene({
    title: 'Boards',
    html: page(d, { title: 'Boards', initial, body: `<h1>Boards</h1><p>Double-click a name to change it.</p><div id="b"></div>`, js: `const draw=()=>{$('#b').innerHTML='';S.names.forEach((n,i)=>{const r=document.createElement('div');r.className='card';r.textContent=n;r.ondblclick=()=>{const t=document.createElement('input');t.value=n;t.setAttribute('aria-label','Name');r.replaceChildren(t);t.focus();const end=k=>{if(!t.isConnected)return;if(k&&t.value.trim())S.names[i]=t.value.trim();draw();save('rename')};t.onkeydown=e=>{if(e.key==='Enter')end(true);if(e.key==='Escape')end(false)}};$('#b').append(r)})};draw();` }),
    wordings: [`Rename the board "${goal}" to "${next}".`, `rename ${goal.toLowerCase()} to ${next}`, `"${goal}" is a silly name for that board. Call it ${next} instead.`],
    initial,
    judge: ({ state: s }) => (same(s.names, want) ? pass(`It is called ${next}.`) : fail(`Names: ${s.names.join(', ')}.`)),
    solve: [
      { intent: `Edit ${goal}`, do: 'double', role: 'text', name: goal },
      { intent: 'Replace the name', do: 'fill', role: 'textbox', name: 'Name', text: next },
      { intent: 'Keep it', do: 'key', text: 'Enter' },
    ],
    nearMiss: [
      { intent: `Edit ${goal}`, do: 'double', role: 'text', name: goal },
      { intent: 'Add to the name', do: 'fill', role: 'textbox', name: 'Name', text: goal + next },
      { intent: 'Keep it', do: 'key', text: 'Enter' },
    ],
  });
});

const keyGrid = template('keyboard-grid', 'web keyboard-only custom-control', 20, 150, (d) => {
  const col = d.int(2, 4);
  const row = d.int(1, 3);
  const cell = `${'ABCDE'[col]}${row + 1}`;
  const initial = { marked: [] as string[] };
  return scene({
    title: 'Seats',
    html: page(d, { title: 'Seats', initial, css: '#g{display:grid;grid-template-columns:repeat(5,60px);gap:6px;outline-offset:4px;width:max-content}.c{border:1px solid;height:44px;text-align:center;line-height:44px;pointer-events:none}.on{outline:4px solid}.k{text-decoration:underline;font-weight:900}', body: `<h1>Seats</h1><p>Tab to the seats, move with the arrow keys and press Space to hold one. The mouse does not work here.</p><div id="g" tabindex="0" role="grid" aria-label="Seats">${[0, 1, 2, 3].map((r) => [0, 1, 2, 3, 4].map((c) => `<div class="c" role="gridcell">${'ABCDE'[c]}${r + 1}</div>`).join('')).join('')}</div><p id="s" role="status">At A1. Held: none.</p>`, js: `let at=0;const C=$$('.c');const draw=()=>{C.forEach((c,i)=>{c.classList.toggle('on',i===at);c.classList.toggle('k',S.marked.includes(c.textContent))});$('#s').textContent='At '+C[at].textContent+'. Held: '+(S.marked.join(', ')||'none')+'.'};$('#g').onkeydown=e=>{const m={ArrowRight:1,ArrowLeft:-1,ArrowDown:5,ArrowUp:-5}[e.key];if(m){e.preventDefault();if(C[at+m])at+=m}else if(e.key===' '){e.preventDefault();const n=C[at].textContent;S.marked=S.marked.includes(n)?S.marked.filter(x=>x!==n):[...S.marked,n];save('hold')}draw()};draw();` }),
    wordings: [`Hold seat ${cell}.`, `seat ${cell.toLowerCase()}`, `I'd like seat ${cell}, please. I think that page only listens to the keyboard.`],
    initial,
    judge: ({ state: s }) => (same(s.marked, [cell]) ? pass(`${cell} is held.`) : fail(`Held: ${s.marked.join(', ') || 'none'}.`)),
    solve: [
      { intent: 'Go to the seats', do: 'focus', role: 'grid', name: 'Seats' },
      ...Array.from({ length: col }, () => ({ intent: 'Right', do: 'key' as const, text: 'ArrowRight' })),
      ...Array.from({ length: row }, () => ({ intent: 'Down', do: 'key' as const, text: 'ArrowDown' })),
      { intent: 'Hold it', do: 'key', text: 'Space' },
    ],
    nearMiss: [
      { intent: 'Go to the seats', do: 'focus', role: 'grid', name: 'Seats' },
      { intent: 'Hold the first', do: 'key', text: 'Space' },
    ],
  });
});

const editText = template('edit-paragraph', 'web replace-text clear-field scroll-area', 14, 120, (d) => {
  const who = people(d, 2) as [string, string];
  const wrong = d.pick(['Tuesday', 'Thursday']);
  const right = d.pick(['Monday', 'Friday']);
  const text = `Hello ${who[0].split(' ')[0]},\n\nThe delivery is on ${wrong}. Please keep the side gate open.\n\nThanks`;
  const initial = { text, subject: 'Re: Re: old thread', saved: null as { text: string; subject: string } | null };
  const want = { text: text.replace(wrong, right), subject: '' };
  return scene({
    title: 'Message draft',
    html: page(d, { title: 'Message draft', initial, body: `<h1>Message draft</h1><p><label>Subject <input id="s" size="40" value="${esc(initial.subject)}"></label></p><textarea id="t" aria-label="Message" rows="7" cols="50">${esc(text)}</textarea><p><button id="k" class="main">Keep draft</button></p><p id="m"></p>`, js: `$('#k').onclick=()=>{S.saved={text:$('#t').value,subject:$('#s').value};$('#m').textContent='Draft kept';save('keep')};` }),
    wordings: [`In the message, change ${wrong} to ${right}, empty the subject, and keep the draft.`, `${wrong.toLowerCase()} → ${right.toLowerCase()}, clear subject, keep draft`, `The delivery moved to ${right}. Fix that in my message, wipe the old subject line completely, then keep the draft.`],
    initial,
    judge: ({ state: s }) => (same(s.saved, want) ? pass('The draft reads right and the subject is empty.') : fail(`Kept: ${JSON.stringify(s.saved)}.`)),
    solve: [
      { intent: 'Correct the day', do: 'fill', role: 'textbox', name: 'Message', text: want.text },
      { intent: 'Empty the subject', do: 'fill', role: 'textbox', name: 'Subject', text: '' },
      { intent: 'Keep the draft', do: 'press', role: 'button', name: 'Keep draft' },
    ],
    nearMiss: [
      { intent: 'Correct the day', do: 'fill', role: 'textbox', name: 'Message', text: want.text },
      { intent: 'Keep the draft', do: 'press', role: 'button', name: 'Keep draft' },
    ],
  });
});

const multi = template('multi-select', 'web multiple-selection count', 14, 120, (d) => {
  const kinds = ['invoice', 'photo', 'letter'];
  const rows = d.shuffle(Array.from({ length: 9 }, (_, i) => ({ n: `${cap(kinds[i % 3]!)} ${d.int(100, 999)}`, k: kinds[i % 3]! })));
  const k = d.pick(kinds);
  const want = rows.filter((r) => r.k === k).map((r) => r.n).sort();
  const initial = { moved: null as string[] | null };
  return scene({
    title: 'Inbox tray',
    html: page(d, { title: 'Inbox tray', initial, css: '[aria-selected=true]{outline:3px solid}', body: `<h1>Inbox tray</h1><p>Click to select one. Hold Command to select more.</p><div role="listbox" aria-multiselectable="true" aria-label="Papers">${rows.map((r) => `<div class="card" role="option" aria-selected="false" tabindex="0">${r.n}</div>`).join('')}</div><button id="a" class="main">File selected</button><p id="m">0 selected</p>`, js: `const O=$$('[role=option]');O.forEach(o=>o.onclick=e=>{const on=o.getAttribute('aria-selected')==='true';if(!e.metaKey)O.forEach(x=>x.setAttribute('aria-selected',false));o.setAttribute('aria-selected',e.metaKey?!on:true);$('#m').textContent=$$('[aria-selected=true]').length+' selected'});$('#a').onclick=()=>{const p=$$('[aria-selected=true]');S.moved=[...(S.moved||[]),...p.map(x=>x.textContent)].sort();p.forEach(x=>x.remove());$('#m').textContent=p.length+' filed';save('file')};` }),
    wordings: [`File every ${k} in the tray.`, `file all ${k}s`, `Would you pick out all the ${k}s and file them? Leave the rest where they are.`],
    initial,
    judge: ({ state: s }) => (same(s.moved, want) ? pass(`All ${want.length} were filed.`) : fail(`Filed: ${s.moved?.join(', ') ?? 'nothing'}.`)),
    solve: want.flatMap((n) => [
      { intent: `Select ${n}`, do: 'press' as const, role: 'option', name: n },
      { intent: 'File it', do: 'press' as const, role: 'button', name: 'File selected' },
    ]),
    nearMiss: [
      { intent: `Select ${want[0]}`, do: 'press', role: 'option', name: want[0]! },
      { intent: 'File it', do: 'press', role: 'button', name: 'File selected' },
    ],
  });
});

const tiny = template('tiny-close', 'web tiny-target icon-no-name same-name', 10, 90, (d) => {
  const tabs = d.some(['Rivers', 'Bridges', 'Harbours', 'Tunnels', 'Canals', 'Dams'], 5);
  const goal = tabs[d.int(1, 4)]!;
  const initial = { open: tabs };
  return scene({
    title: 'Atlas',
    html: page(d, { title: 'Atlas', initial, css: '.t{display:inline-flex;gap:14px;border:1px solid;padding:4px 6px}.x{width:9px;height:9px;padding:0;border:0;border-radius:0;background:currentColor;clip-path:polygon(20% 0,50% 30%,80% 0,100% 20%,70% 50%,100% 80%,80% 100%,50% 70%,20% 100%,0 80%,30% 50%,0 20%)}', body: `<h1>Atlas</h1><div id="b"></div><p>Close the pages you no longer need.</p>`, js: `const draw=()=>{$('#b').innerHTML=S.open.map(t=>'<span class="t"><span>'+t+'</span><button class="x" data-t="'+t+'"></button></span>').join('');$$('.x').forEach(x=>x.onclick=()=>{S.open=S.open.filter(t=>t!==x.dataset.t);draw();save('close')})};draw();` }),
    wordings: [`Close the ${goal} page in the atlas.`, `close ${goal.toLowerCase()}`, `I'm finished with ${goal}, so close that one and leave the others open.`],
    initial,
    judge: ({ state: s }) => (same(s.open, tabs.filter((t) => t !== goal)) ? pass(`Only ${goal} is closed.`) : fail(`Open: ${s.open.join(', ')}.`)),
    solve: [{ intent: `Close ${goal}`, do: 'press', role: 'button', name: '', nth: tabs.indexOf(goal) }],
    nearMiss: [{ intent: 'Close the first', do: 'press', role: 'button', name: '', nth: 0 }],
  });
});

export const WEB_2 = [stubborn, richText, datePick, sliders, dragOrder, contextMenu, rename, keyGrid, editText, multi, tiny];
