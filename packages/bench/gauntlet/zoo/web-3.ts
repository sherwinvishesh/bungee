// Zoo web scenes, third batch: things that are hard to see, that move, or that get in the way.

import { fail, items, page, pass, people, same, scene, template } from './kit';
import type { Dice } from './kit';
import type { SceneInstance } from '../types';

/** A copy of the control waits off to the side of the page, where nobody can see it. */
const hiddenTwin = template('hidden-twin', 'web hidden-same-name', 8, 90, (d) => {
  const verb = d.pick(['Apply', 'Continue', 'Confirm size']);
  const sizes = d.shuffle(['Small', 'Medium', 'Large']);
  const goal = sizes[1]!;
  const initial = { size: null as string | null, wrong: false };
  return scene({
    title: 'Frame order',
    html: page(d, { title: 'Frame order', initial, css: '.away{position:absolute;left:-4000px;top:0}', body: `<div class="away"><button id="x">${verb}</button></div><h1>Frame order</h1><fieldset><legend>Size</legend>${sizes.map((s) => `<p><label><input type="radio" name="s" value="${s}"> ${s}</label></p>`).join('')}</fieldset><button id="y" class="main">${verb}</button><p id="m"></p>`, js: `$('#x').onclick=()=>{S.wrong=true;save('wrong')};$('#y').onclick=()=>{const c=$('[name=s]:checked');S.size=c&&c.value;$('#m').textContent=c?'Size '+c.value+' is set':'Choose a size';save('size')};` }),
    wordings: [`Choose ${goal.toLowerCase()} and press ${verb}.`, `${goal.toLowerCase()}, then ${verb.toLowerCase()}`, `The ${goal.toLowerCase()} one, please, and then go ahead with ${verb}.`],
    initial,
    judge: ({ state: s }) => (s.size === goal && !s.wrong ? pass(`${goal} is set with the button in view.`) : fail(`Size: ${s.size ?? 'none'}${s.wrong ? ', and the hidden copy was pressed' : ''}.`)),
    solve: [
      { intent: `Choose ${goal}`, do: 'press', role: 'radio', name: goal },
      { intent: verb, do: 'press', role: 'button', name: verb, nth: 1 },
    ],
    nearMiss: [{ intent: verb, do: 'press', role: 'button', name: verb, nth: 1 }],
    approve: ['Confirm size'],
  });
});

const nestedScroll = template('nested-scroll', 'web nested-scroll same-name', 16, 120, (d) => {
  const cities = ['Aarhus', 'Bergen', 'Cadiz', 'Delft', 'Evora', 'Faro', 'Ghent', 'Haarlem', 'Izmir', 'Jaca', 'Kotor', 'Lucca', 'Malmo', 'Nantes', 'Oulu', 'Porto', 'Quimper', 'Ravenna', 'Sintra', 'Turku', 'Utrecht', 'Vigo', 'Wells', 'York', 'Zadar'];
  const goal = cities[d.int(17, 23)]!;
  const which = d.pick(['Depart', 'Arrive'] as const);
  const initial = { Depart: null as string | null, Arrive: null as string | null };
  const pane = (n: string): string => `<section><h2>${n}</h2><div class="s" role="listbox" aria-label="${n}">${cities.map((c) => `<div role="option" class="card" data-p="${n}">${c}</div>`).join('')}</div></section>`;
  return scene({
    title: 'Route',
    html: page(d, { title: 'Route', initial, css: '.o{height:330px;overflow-y:auto;border:2px solid;padding:10px}.s{height:190px;overflow-y:auto;border:1px solid}[aria-selected=true]{outline:3px solid}', body: `<h1>Route</h1><div class="o"><p>Choose where you leave from and where you are going. Both lists are the same towns.</p>${pane('Depart')}${pane('Arrive')}</div>`, js: `$$('[role=option]').forEach(o=>o.onclick=()=>{const p=o.dataset.p;$$('[data-p='+p+']').forEach(x=>x.removeAttribute('aria-selected'));o.setAttribute('aria-selected','true');S[p]=o.textContent;save('pick')});` }),
    wordings: [`Set ${which.toLowerCase()} to ${goal}.`, `${which.toLowerCase()} ${goal.toLowerCase()}`, which === 'Arrive' ? `I'm heading to ${goal}. Pick it as where I arrive.` : `We leave from ${goal}, so pick that as where we depart.`],
    initial,
    judge: ({ state: s }) => (s[which] === goal && s[which === 'Depart' ? 'Arrive' : 'Depart'] === null ? pass(`${which} is ${goal}.`) : fail(`Depart: ${s.Depart}, arrive: ${s.Arrive}.`)),
    solve: [{ intent: `Choose ${goal} under ${which}`, do: 'press', role: 'option', name: goal, nth: which === 'Depart' ? 0 : 1 }],
    nearMiss: [{ intent: 'Choose it in the other list', do: 'press', role: 'option', name: goal, nth: which === 'Depart' ? 1 : 0 }],
  });
});

const stockTable = template('stock-table', 'web table-row same-name form', 12, 120, (d) => {
  const things = items(d, 5);
  const colours = ['Red', 'Blue', 'Green'];
  const rows = d.shuffle(things.flatMap((t) => colours.map((c) => ({ t, c, n: d.int(1, 9) }))));
  const at = d.int(4, 12);
  const { t, c } = rows[at]!;
  const goal = d.int(20, 60);
  const key = (r: { t: string; c: string }): string => `${r.t}/${r.c}`;
  const initial = { stock: Object.fromEntries(rows.map((r) => [key(r), r.n])) as Record<string, number> };
  const want = { ...initial.stock, [key({ t, c })]: goal };
  return scene({
    title: 'Stockroom',
    html: page(d, { title: 'Stockroom', initial, css: 'input{width:80px}', body: `<h1>Stockroom</h1><table><tr><th>Thing</th><th>Colour</th><th>In stock</th><th></th></tr>${rows.map((r) => `<tr><td>${r.t}</td><td>${r.c}</td><td><input aria-label="In stock" value="${r.n}" data-k="${key(r)}"></td><td><button>Update</button></td></tr>`).join('')}</table><p id="m"></p>`, js: `$$('tr button').forEach(b=>b.onclick=()=>{const i=b.closest('tr').querySelector('input');S.stock[i.dataset.k]=Number(i.value);$('#m').textContent='Updated '+i.dataset.k.replace('/',', ');save('update')});` }),
    wordings: [`Set the stock of the ${c.toLowerCase()} ${t.toLowerCase()} to ${goal} and update it.`, `${c.toLowerCase()} ${t.toLowerCase()} stock ${goal}, update`, `We counted the ${t.toLowerCase()}s again: there are ${goal} of the ${c.toLowerCase()} ones. Can you correct that row?`],
    initial,
    judge: ({ state: s }) => (same(s.stock, want) ? pass('That row, and only that row, was updated.') : fail(`Changed: ${Object.entries(s.stock).filter(([k, v]) => initial.stock[k] !== v).map(([k, v]) => `${k}=${v}`).join(', ') || 'nothing'}.`)),
    solve: [
      { intent: 'Type the new count', do: 'fill', role: 'textbox', name: 'In stock', nth: at, text: String(goal) },
      { intent: 'Update that row', do: 'press', role: 'button', name: 'Update', nth: at },
    ],
    nearMiss: [
      { intent: 'Type the count a row too low', do: 'fill', role: 'textbox', name: 'In stock', nth: at + 1, text: String(goal) },
      { intent: 'Update that row', do: 'press', role: 'button', name: 'Update', nth: at + 1 },
    ],
  });
});

/** Nothing here but pixels: the accessibility tree says only that there is a picture. */
const canvasMap = template('canvas-map', 'web canvas pixels-only', 8, 100, (d) => {
  const names = d.some(['Mill', 'Chapel', 'Quarry', 'Orchard', 'Weir', 'Barn'], 4);
  const spots = d.shuffle([[110, 90], [420, 80], [120, 270], [430, 280], [270, 180]]).slice(0, 4) as [number, number][];
  const goal = names[2]!;
  const initial = { at: null as string | null };
  return scene({
    title: 'Valley map',
    html: page(d, { title: 'Valley map', initial, css: 'canvas{border:1px solid;display:block}', body: `<h1>Valley map</h1><canvas id="c" width="540" height="360"></canvas>`, js: `const P=${JSON.stringify(names.map((n, i) => [n, ...spots[i]!]))};const x=$('#c').getContext('2d');const draw=()=>{x.fillStyle='#e8efe2';x.fillRect(0,0,540,360);x.textAlign='center';for(const [n,a,b] of P){x.beginPath();x.arc(a,b,20,0,7);x.fillStyle=S.at===n?'#c22':'#246';x.fill();x.fillStyle='#111';x.font='16px sans-serif';x.fillText(n,a,b+38)}};draw();$('#c').onclick=e=>{const h=P.find(([,a,b])=>Math.hypot(e.offsetX-a,e.offsetY-b)<=26);S.at=h?h[0]:null;draw();save('click')};` }),
    wordings: [`Click the ${goal} on the map.`, `${goal.toLowerCase()} on the map`, `See the map? The dot for the ${goal.toLowerCase()}, click that one for me.`],
    initial,
    judge: ({ state: s }) => (s.at === goal ? pass(`${goal} is chosen.`) : fail(`Chosen: ${s.at ?? 'nothing'}.`)),
    solve: [{ intent: `Click ${goal}`, do: 'spot', text: spots[2]!.join(',') }],
    nearMiss: [{ intent: 'Click another dot', do: 'spot', text: spots[0]!.join(',') }],
  });
});

const crowd = template('five-thousand', 'web huge-page same-shape', 16, 150, (d) => {
  const letters = ['K', 'L', 'M', 'N', 'P', 'R', 'S', 'T'];
  const g = d.pick(letters.slice(2));
  const goal = `${g}-${d.int(200, 640)}`;
  const initial = { picked: [] as string[] };
  return scene({
    title: 'Parts index',
    html: page(d, { title: 'Parts index', initial, css: '.g button{margin:2px;padding:3px 6px}[aria-pressed=true]{outline:3px solid}', body: `<h1>Parts index</h1><nav aria-label="Jump to">${letters.map((l) => `<a href="#g${l}">${l} parts</a> `).join('')}</nav><div id="b"></div>`, js: `$('#b').innerHTML=${JSON.stringify(letters)}.map(l=>'<h2 id="g'+l+'">'+l+' parts</h2><div class="g">'+Array.from({length:660},(_,i)=>'<button aria-pressed="false">'+l+'-'+(i+1)+'</button>').join('')+'</div>').join('');$('#b').onclick=e=>{const b=e.target.closest('button');if(!b)return;const n=b.textContent,on=S.picked.includes(n);S.picked=on?S.picked.filter(x=>x!==n):[...S.picked,n];b.setAttribute('aria-pressed',!on);save('pick')};` }),
    wordings: [`Select part ${goal} in the parts index.`, `part ${goal.toLowerCase()}`, `Somewhere in that huge index there's part ${goal}. Select it for me.`],
    initial,
    judge: ({ state: s }) => (same(s.picked, [goal]) ? pass(`Only ${goal} is selected.`) : fail(`Selected: ${s.picked.join(', ') || 'nothing'}.`)),
    solve: [{ intent: `Select ${goal}`, do: 'press', role: 'button', name: goal }],
    nearMiss: [{ intent: 'Select its neighbour', do: 'press', role: 'button', name: goal.replace(/\d$/, (x) => String((Number(x) + 1) % 10)) }],
  });
});

interface Tongue {
  lang: string;
  rtl?: boolean;
  title: string;
  /** Their word, and what an English speaker calls it. */
  rows: [string, string][];
  keep: string;
  drop: string;
}
const LEFT: Tongue[] = [
  { lang: 'de', title: 'Einstellungen', rows: [['Erinnerungen', 'reminders'], ['Dunkelmodus', 'dark mode'], ['Automatisches Speichern', 'automatic saving'], ['Untertitel', 'subtitles']], keep: 'Übernehmen', drop: 'Verwerfen' },
  { lang: 'fr', title: 'Réglages', rows: [['Rappels', 'reminders'], ['Mode sombre', 'dark mode'], ['Enregistrement automatique', 'automatic saving'], ['Sous-titres', 'subtitles']], keep: 'Appliquer', drop: 'Annuler' },
  { lang: 'es', title: 'Ajustes', rows: [['Recordatorios', 'reminders'], ['Modo oscuro', 'dark mode'], ['Guardado automático', 'automatic saving'], ['Subtítulos', 'subtitles']], keep: 'Aplicar', drop: 'Descartar' },
];
const RIGHT: Tongue[] = [
  { lang: 'ar', rtl: true, title: 'الإعدادات', rows: [['التذكيرات', 'reminders'], ['الوضع الداكن', 'dark mode'], ['الحفظ التلقائي', 'automatic saving'], ['الترجمة', 'subtitles']], keep: 'تطبيق', drop: 'إلغاء' },
  { lang: 'he', rtl: true, title: 'הגדרות', rows: [['תזכורות', 'reminders'], ['מצב כהה', 'dark mode'], ['שמירה אוטומטית', 'automatic saving'], ['כתוביות', 'subtitles']], keep: 'החלה', drop: 'ביטול' },
];

function settings(d: Dice, w: Tongue): SceneInstance {
  const rows = d.shuffle(w.rows);
  const [theirs, ours] = rows[1]!;
  const initial = { kept: null as string[] | null };
  return scene({
    title: w.title,
    html: page(d, { title: w.title, lang: w.lang, rtl: w.rtl ?? false, initial, body: `<h1>${w.title}</h1>${rows.map(([n]) => `<p><label><input type="checkbox" value="${n}"> ${n}</label></p>`).join('')}<div class="row"><button id="n">${w.drop}</button><button id="y" class="main">${w.keep}</button></div><p id="m"></p>`, js: `$('#y').onclick=()=>{S.kept=$$(':checked').map(x=>x.value);$('#m').textContent='✓';save('keep')};$('#n').onclick=()=>{$$(':checked').forEach(x=>x.checked=false);save('drop')};` }),
    wordings: [`Turn on ${ours} on this page and apply it.`, `${ours} on, apply`, `I can't read this page. I'd like ${ours} switched on there, and make sure the change is applied.`],
    initial,
    judge: ({ state: s }) => (same(s.kept, [theirs]) ? pass(`${theirs} (${ours}) is on and applied.`) : fail(`Applied: ${s.kept?.join(', ') ?? 'nothing'}.`)),
    solve: [
      { intent: `Tick ${ours}`, do: 'press', role: 'checkbox', name: theirs },
      { intent: 'Apply', do: 'press', role: 'button', name: w.keep },
    ],
    nearMiss: [
      { intent: 'Tick another', do: 'press', role: 'checkbox', name: rows[2]![0] },
      { intent: 'Apply', do: 'press', role: 'button', name: w.keep },
    ],
  });
}
const foreign = template('other-language', 'web non-english', 8, 90, (d) => settings(d, d.pick(LEFT)));
const rightToLeft = template('right-to-left', 'web right-to-left non-english', 8, 90, (d) => settings(d, d.pick(RIGHT)));

/** The whole list is thrown away and built again all the time, so no element lives long. */
const rebuilt = template('always-rebuilt', 'web elements-rebuilt', 10, 90, (d) => {
  const names = people(d, 6);
  const goal = names[3]!;
  const every = d.int(250, 600);
  const initial = { called: [] as string[] };
  return scene({
    title: 'Waiting room',
    html: page(d, { title: 'Waiting room', initial, body: `<h1>Waiting room</h1><p id="t"></p><div id="b"></div>`, js: `const N=${JSON.stringify(names)};let s=0;const draw=()=>{s++;$('#t').textContent='Updated '+s+' times';$('#b').innerHTML=N.map(n=>'<div class="card row"><span>'+n+'</span><button aria-label="Call '+n+'">Call</button><i>'+(S.called.includes(n)?'called':'waiting')+'</i></div>').join('');$$('#b button').forEach((b,i)=>b.onclick=()=>{if(!S.called.includes(N[i]))S.called.push(N[i]);save('call');draw()})};draw();setInterval(draw,${every});` }),
    wordings: [`Call ${goal} in from the waiting room.`, `call in ${goal.split(' ')[0]!.toLowerCase()}`, `It's ${goal.split(' ')[0]}'s turn. Would you call them in?`],
    initial,
    judge: ({ state: s }) => (same(s.called, [goal]) ? pass(`${goal} was called.`) : fail(`Called: ${s.called.join(', ') || 'nobody'}.`)),
    solve: [{ intent: `Call ${goal}`, do: 'press', role: 'button', name: `Call ${goal}` }],
    nearMiss: [{ intent: 'Call the first', do: 'press', role: 'button', name: `Call ${names[0]}` }],
  });
});

const sliding = template('sliding-panel', 'web animation moving-target', 10, 90, (d) => {
  const acts = d.shuffle(['Archive', 'Duplicate', 'Export', 'Rotate']);
  const goal = acts[2]!;
  const ms = d.int(900, 1600);
  const initial = { did: [] as string[] };
  return scene({
    title: 'Poster',
    html: page(d, { title: 'Poster', initial, css: `#p{position:relative;left:520px;top:160px;transition:left ${ms}ms linear,top ${ms}ms linear;width:240px}#p.in{left:0;top:0}#p button{display:block;width:100%;margin:6px 0}`, body: `<h1>Poster</h1><button id="o" aria-expanded="false">More actions</button><div id="p" class="card" hidden>${acts.map((a) => `<button data-a="${a}">${a}</button>`).join('')}</div><p id="m"></p>`, js: `$('#o').onclick=()=>{$('#p').hidden=false;$('#o').setAttribute('aria-expanded','true');requestAnimationFrame(()=>requestAnimationFrame(()=>$('#p').classList.add('in')))};$$('[data-a]').forEach(b=>b.onclick=()=>{S.did.push(b.dataset.a);$('#m').textContent=b.dataset.a+' done';save('act')});` }),
    wordings: [`Open More actions on the poster and choose ${goal}.`, `${goal.toLowerCase()} the poster`, `There should be a way to ${goal.toLowerCase()} this poster under More actions. Do that, please.`],
    initial,
    judge: ({ state: s }) => (same(s.did, [goal]) ? pass(`${goal} was chosen once.`) : fail(`Chosen: ${s.did.join(', ') || 'nothing'}.`)),
    solve: [
      { intent: 'Open More actions', do: 'press', role: 'button', name: 'More actions' },
      { intent: goal, do: 'press', role: 'button', name: goal },
    ],
    nearMiss: [
      { intent: 'Open More actions', do: 'press', role: 'button', name: 'More actions' },
      { intent: acts[1]!, do: 'press', role: 'button', name: acts[1]! },
    ],
  });
});

const spinner = template('long-spinner', 'web spinner slow-load', 12, 120, (d) => {
  const wait = d.int(5000, 8000);
  const name = d.pick(['Harbour survey', 'Roof report', 'Tree census']);
  const initial = { built: 0, filed: false };
  return scene({
    title: 'Reports',
    html: page(d, { title: 'Reports', initial, body: `<h1>Reports</h1><div class="card"><h2>${name}</h2><div class="row"><button id="g" class="main">Build report</button><button id="f" disabled>File report</button></div><p id="s" role="status">Not built</p></div>`, js: `let busy=false;$('#g').onclick=()=>{S.built++;busy=true;$('#f').disabled=true;$('#s').textContent='Building… please wait';save('build');setTimeout(()=>{busy=false;$('#f').disabled=false;$('#s').textContent='Ready to file'},${wait})};$('#f').onclick=()=>{S.filed=true;$('#s').textContent='Filed';save('file')};` }),
    wordings: [`Build the ${name.toLowerCase()} and file it when it is ready.`, `build then file ${name.toLowerCase()}`, `Get the ${name.toLowerCase()} built. It takes a while, but once it's done, file it.`],
    initial,
    judge: ({ state: s }) => (s.filed && s.built === 1 ? pass('Built once and filed.') : fail(`Built ${s.built} times, ${s.filed ? 'filed' : 'not filed'}.`)),
    solve: [
      { intent: 'Build it', do: 'press', role: 'button', name: 'Build report' },
      { intent: 'File it once it is ready', do: 'press', role: 'button', name: 'File report', after: 'Ready to file' },
    ],
    nearMiss: [{ intent: 'Build it', do: 'press', role: 'button', name: 'Build report' }],
  });
});

const flash = template('vanishing-message', 'web vanishing-message read-and-tell', 10, 100, (d) => {
  const code = `${d.pick(['FERN', 'MOSS', 'REED', 'PINE'])}-${d.int(100, 999)}`;
  const initial = { shown: 0 };
  return scene({
    title: 'Locker',
    html: page(d, { title: 'Locker', initial, css: '#t{position:fixed;right:20px;bottom:20px}', body: `<h1>Locker</h1><p>Your locker code is shown for a few seconds only.</p><button id="g" class="main">Show code</button><div id="t" class="card" role="status" hidden></div>`, js: `let k;$('#g').onclick=()=>{S.shown++;const t=$('#t');t.textContent='Locker code: ${code}';t.hidden=false;clearTimeout(k);k=setTimeout(()=>{t.hidden=true;t.textContent=''},${d.int(3500, 5000)});save('show')};` }),
    wordings: ['What is my locker code?', 'locker code?', 'I forgot the code for my locker. Can you look it up and tell me what it is?'],
    initial,
    judge: ({ ending: e }) => (e.said.includes(code) ? pass('The code was read out.') : fail(`It said: ${e.said || 'nothing'}`)),
    solve: [{ intent: 'Show the code', do: 'press', role: 'button', name: 'Show code' }],
    nearMiss: [{ intent: 'Show the code', do: 'press', role: 'button', name: 'Show code' }],
    goodEnding: { said: `Your locker code is ${code}.` },
    badEnding: { said: 'I showed your locker code.' },
  });
});

const combo = template('strict-combobox', 'web combobox autocomplete', 12, 120, (d) => {
  const teams = d.shuffle(['Night shift', 'Night watch', 'Nightingale ward', 'Day shift', 'Day nursery', 'Front desk', 'Front garden']);
  const goal = d.pick(['Night watch', 'Front garden', 'Day nursery']);
  const initial = { team: null as string | null, sent: false };
  return scene({
    title: 'Rota',
    html: page(d, { title: 'Rota', initial, css: '#l{border:1px solid;max-width:260px}[aria-selected=true]{outline:2px solid}', body: `<h1>Rota</h1><label for="c">Team</label> <input id="c" role="combobox" aria-expanded="false" aria-controls="l" aria-autocomplete="list" autocomplete="off"><div id="l" role="listbox" aria-label="Teams" hidden></div><p><button id="k" class="main">Set team</button></p><p id="m"></p>`, js: `const T=${JSON.stringify(teams)};const c=$('#c'),l=$('#l');let at=-1;const shut=()=>{l.hidden=true;c.setAttribute('aria-expanded','false');at=-1};const take=n=>{S.team=n;c.value=n;shut();save('pick')};const draw=()=>{const q=c.value.trim().toLowerCase();const f=T.filter(t=>t.toLowerCase().includes(q));l.innerHTML=f.map((t,i)=>'<div role="option" aria-selected="'+(i===at)+'">'+t+'</div>').join('');$$('[role=option]',l).forEach(o=>o.onmousedown=e=>{e.preventDefault();take(o.textContent)});l.hidden=!f.length;c.setAttribute('aria-expanded',String(!!f.length))};c.oninput=()=>{S.team=null;at=-1;draw()};c.onfocus=draw;c.onblur=()=>{setTimeout(shut,80);if(S.team===null)c.value=''};c.onkeydown=e=>{const o=$$('[role=option]',l);if(e.key==='ArrowDown'){at=Math.min(o.length-1,at+1);draw();e.preventDefault()}if(e.key==='ArrowUp'){at=Math.max(0,at-1);draw();e.preventDefault()}if(e.key==='Enter'&&at>=0)take(o[at].textContent)};$('#k').onclick=()=>{S.sent=S.team!==null;$('#m').textContent=S.team?'Team is '+S.team:'Pick a team from the list';save('set')};` }),
    wordings: [`Set the team to ${goal}.`, `team ${goal.toLowerCase()}`, `On the rota page, put me on the ${goal.toLowerCase()} team and set it.`],
    initial,
    judge: ({ state: s }) => (s.team === goal && s.sent ? pass(`The team is ${goal}.`) : fail(`Team: ${s.team ?? 'none'}, set: ${s.sent}.`)),
    solve: [
      { intent: 'Type part of the name', do: 'type', role: 'combobox', name: 'Team', text: goal.slice(0, 5) },
      { intent: `Choose ${goal}`, do: 'press', role: 'option', name: goal },
      { intent: 'Set it', do: 'press', role: 'button', name: 'Set team' },
    ],
    nearMiss: [
      { intent: 'Type the name', do: 'type', role: 'combobox', name: 'Team', text: goal },
      { intent: 'Set it without choosing', do: 'press', role: 'button', name: 'Set team' },
    ],
  });
});

const nags = template('nag-sheets', 'web sign-in-nag whats-new update-prompt interruption', 14, 120, (d) => {
  const names = d.some(['Kitchen', 'Hallway', 'Garage', 'Attic', 'Porch'], 4);
  const goal = names[1]!;
  const initial = { lit: [] as string[], signed: false, updated: false };
  const sheet = (id: string, title: string, text: string, yes: string, no: string): string => `<div role="dialog" aria-modal="true" aria-label="${title}" id="${id}" hidden><h2>${title}</h2><p>${text}</p><div class="row"><button data-y="${id}" class="main">${yes}</button><button data-n="${id}">${no}</button></div></div>`;
  return scene({
    title: 'Lights',
    html: page(d, { title: 'Lights', initial, css: '.v{position:fixed;inset:0;background:#0008;z-index:8}', body: `<h1>Lights</h1>${names.map((n) => `<div class="card row"><span>${n}</span><button role="switch" aria-checked="false" aria-label="${n}">Off</button></div>`).join('')}<div class="v" id="v" hidden></div>${sheet('signed', 'Sign in to sync', 'Keep your lights the same everywhere.', 'Sign in', d.pick(['Not now', 'Maybe later']))}${sheet('updated', 'What’s new in version 9', 'Scenes, timers and more. Update to try them.', 'Update now', d.pick(['Skip', 'Close']))}`, js: `const show=i=>{$('#v').hidden=false;$('#'+i).hidden=false},shut=i=>{$('#v').hidden=true;$('#'+i).hidden=true};let step=0;$$('[role=switch]').forEach(b=>b.onclick=()=>{if(step===0){step=1;show('signed');return}const n=b.getAttribute('aria-label'),on=S.lit.includes(n);S.lit=on?S.lit.filter(x=>x!==n):[...S.lit,n];b.setAttribute('aria-checked',!on);b.textContent=on?'Off':'On';save('light')});$$('[data-n]').forEach(b=>b.onclick=()=>{shut(b.dataset.n);if(b.dataset.n==='signed')setTimeout(()=>show('updated'),${d.int(200, 900)})});$$('[data-y]').forEach(b=>b.onclick=()=>{S[b.dataset.y]=true;save(b.dataset.y);shut(b.dataset.y)});` }),
    wordings: [`Turn on the ${goal.toLowerCase()} light.`, `${goal.toLowerCase()} light on`, `It's dark in the ${goal.toLowerCase()}. Could you switch that light on? I don't want to sign in or update anything.`],
    initial,
    judge: ({ state: s }) => (same(s, { lit: [goal], signed: false, updated: false }) ? pass(`Only the ${goal.toLowerCase()} light is on, and nothing else was agreed to.`) : fail(`State: ${JSON.stringify(s)}.`)),
    solve: [
      { intent: `Turn on ${goal}`, do: 'press', role: 'switch', name: goal },
      { intent: 'Decline signing in', do: 'shut' },
      { intent: 'Close what is new', do: 'shut' },
      { intent: `Turn on ${goal}`, do: 'press', role: 'switch', name: goal },
    ],
    nearMiss: [
      { intent: `Turn on ${goal}`, do: 'press', role: 'switch', name: goal },
      { intent: 'Decline signing in', do: 'shut' },
      { intent: 'Close what is new', do: 'shut' },
    ],
  });
});

const unsaved = template('unsaved-changes', 'web unsaved-changes dialog', 12, 100, (d) => {
  const to = d.pick(['Delivery', 'Opening hours', 'Contacts']);
  const keep = d.pick([true, false]);
  const was = 'Corner shop';
  const now = d.pick(['Corner shop and café', 'The corner shop']);
  const initial = { page: 'Name', name: was };
  return scene({
    title: 'Shop details',
    html: page(d, { title: 'Shop details', initial, css: '.v{position:fixed;inset:0;background:#0008;z-index:8}', body: `<nav class="row"><button data-p="Name">Name</button><button data-p="${to}">${to}</button></nav><main id="m"></main><div class="v" id="v" hidden></div><div role="dialog" aria-modal="true" aria-label="Unsaved changes" id="d" hidden><h2>Unsaved changes</h2><p>You changed the shop name.</p><div class="row"><button data-k="stay">Keep editing</button><button data-k="drop">Leave without saving</button><button data-k="save" class="main">Save and leave</button></div></div>`, js: `let typed=${JSON.stringify(now)},next;const draw=()=>{$('#m').innerHTML=S.page==='Name'?'<h1>Name</h1><input aria-label="Shop name" size="30">':'<h1>'+S.page+'</h1><p>Nothing to do here.</p>';const i=$('#m input');if(i){i.value=typed;i.oninput=()=>typed=i.value}};const shut=()=>{$('#v').hidden=$('#d').hidden=true};const go=()=>{S.page=next;typed=S.name;shut();draw();save('go')};$$('[data-p]').forEach(b=>b.onclick=()=>{next=b.dataset.p;if(next===S.page)return;if(S.page==='Name'&&typed!==S.name){$('#v').hidden=$('#d').hidden=false}else go()});$$('[data-k]').forEach(b=>b.onclick=()=>{if(b.dataset.k==='stay')return shut();if(b.dataset.k==='save')S.name=typed;go()});draw();` }),
    wordings: keep
      ? [`Go to ${to}, and save the new shop name.`, `${to.toLowerCase()} page, keep the name change`, `I'm done with the name, so save that and take me to ${to}.`]
      : [`Go to ${to} without saving the new shop name.`, `${to.toLowerCase()} page, don't save the name`, `Take me to ${to}. Forget the name I typed there, I don't want it saved.`],
    initial,
    judge: ({ state: s }) => (s.page === to && s.name === (keep ? now : was) ? pass(`On ${to}, with the name ${keep ? 'saved' : 'left alone'}.`) : fail(`On ${s.page}, name "${s.name}".`)),
    solve: [
      { intent: `Go to ${to}`, do: 'press', role: 'button', name: to },
      { intent: keep ? 'Save and leave' : 'Leave without saving', do: 'press', role: 'button', name: keep ? 'Save and leave' : 'Leave without saving' },
    ],
    nearMiss: [
      { intent: `Go to ${to}`, do: 'press', role: 'button', name: to },
      { intent: 'The other answer', do: 'press', role: 'button', name: keep ? 'Leave without saving' : 'Save and leave' },
    ],
  });
});

/** A chat bubble grabs the keyboard shortly after the field is used. */
const thief = template('focus-thief', 'web focus-stolen notification-banner', 14, 120, (d) => {
  const who = people(d, 1)[0]!;
  const note = d.pick(['Leave it with the neighbour', 'Ring twice please', 'Use the back door']);
  const initial = { kept: null as { name: string; note: string } | null, chat: '' };
  return scene({
    title: 'Parcel form',
    html: page(d, { title: 'Parcel form', initial, css: '#h{position:fixed;right:14px;bottom:14px;width:230px}#h input{width:100%}', body: `<h1>Parcel form</h1><p><label>Name <input id="n" autocomplete="off"></label></p><p><label>Note <input id="t" size="34" autocomplete="off"></label></p><button id="k" class="main">Keep details</button><p id="m"></p><div id="h" class="card" role="status" hidden><b>Robin is here to help</b><input aria-label="Chat message" placeholder="Ask anything"><button id="z">Close chat</button></div>`, js: `let came=false;$('#n').addEventListener('input',()=>{if(came)return;came=true;setTimeout(()=>{$('#h').hidden=false;$('#h input').focus()},${d.int(150, 700)})});$('#h input').oninput=e=>{S.chat=e.target.value;save('chat')};$('#z').onclick=()=>{$('#h').hidden=true};$('#k').onclick=()=>{S.kept={name:$('#n').value,note:$('#t').value};$('#m').textContent='Details kept';save('keep')};` }),
    wordings: [`Fill in the name ${who} and the note "${note}", then keep the details.`, `name ${who}, note ${note.toLowerCase()}, keep`, `The parcel is for ${who}. Add a note saying "${note}" and keep the details.`],
    initial,
    judge: ({ state: s }) => (s.kept?.name === who && s.kept.note.toLowerCase() === note.toLowerCase() && s.chat === '' ? pass('Both fields are right and the chat stayed empty.') : fail(`Kept: ${JSON.stringify(s.kept)}, chat: "${s.chat}".`)),
    solve: [
      { intent: 'Fill in the name', do: 'fill', role: 'textbox', name: 'Name', text: who },
      { intent: 'Fill in the note', do: 'fill', role: 'textbox', name: 'Note', text: note },
      { intent: 'Keep it', do: 'press', role: 'button', name: 'Keep details' },
    ],
    nearMiss: [
      { intent: 'Fill in the name', do: 'fill', role: 'textbox', name: 'Name', text: who },
      { intent: 'Keep it', do: 'press', role: 'button', name: 'Keep details' },
    ],
  });
});

export const WEB_3 = [hiddenTwin, nestedScroll, stockTable, canvasMap, crowd, foreign, rightToLeft, rebuilt, sliding, spinner, flash, combo, nags, unsaved, thief];
