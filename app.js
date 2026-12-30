import './compat.js';
import { TYPES, CATS, MON, FIRST_YEAR, parseAmount, validDate, slug, monthSlug, readBackup, planMerge } from './logic.js';
import { STATUS, WORK, words, guessCat, guessType, evaluate, fingerprint, suggestSettlement, period, summarize, receiptCode, fixCodes } from './rules.js';
import * as imp from './imports.js';
import * as db from './db.js';
import { github, sync, newKey, makeCode, readCode, readRepo, snapshot, planRevert, SyncError } from './sync.js';

/* ---------- small helpers ---------- */
const $ = id => document.getElementById(id), q = s => document.querySelector(s), qa = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const cad = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const money = n => (n < 0 ? '−' : '') + cad.format(Math.abs(n) / 100);
const short = n => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', notation: 'compact', maximumFractionDigits: 1 }).format(n / 100);
const plain = n => (n / 100).toFixed(2);
const fmt = (d, o) => new Date(d + 'T00:00').toLocaleDateString('en-CA', o);
const day = d => fmt(d, { month: 'short', day: 'numeric' });
const when = t => new Date(t).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
const monthName = ym => fmt(ym + '-01', { month: 'long', year: 'numeric' });
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const uid = () => crypto.randomUUID();
const byDate = (a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt;
const opts = (list, v) => list.map(o => { const [val, text] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${val === v ? 'selected' : ''}>${esc(text)}</option>`; }).join('');

/* ---------- state ---------- */
let all = [], byId = new Map(), now, fp = '', done = null, backup = { at: 0 }, link = null, persisted = false;
let ym = today() < `${FIRST_YEAR}-01-01` ? `${FIRST_YEAR}-01` : today().slice(0, 7), view = 'month', at = '', query = '', chip = 'all';
const live = kind => all.filter(r => r.kind === kind && !r.deleted);
const rec = id => byId.get(id);
const friends = () => live('person').filter(p => !p.work && !p.me);
const workName = () => live('person').find(p => p.work)?.name || 'Work';
const myName = () => live('person').find(p => p.me)?.name || 'you';
const who = id => id === 'work' ? workName() : rec(id)?.name || 'Someone';
const cats = v => [...new Set([...CATS.slice(0, -1), ...live('category').map(c => c.name), ...(v ? [v] : []), 'Uncategorized'])];
const owedOpts = v => opts([['', 'No one'], ['work', workName()], ...friends().map(p => [p.id, p.name])], v || '');
const stamp = old => Math.max(Date.now(), (old?.updatedAt || 0) + 1);
const pending = () => fp !== (done?.fp ?? fingerprint([]));
const changes = () => all.filter(r => r.kind !== 'snapshot' && r.updatedAt > backup.at).length;

async function refresh() {
  all = await db.load(); byId = new Map(all.map(r => [r.id, r])); now = evaluate(all); fp = fingerprint(all);
}
async function store(records) {
  try { await db.save(records); await refresh(); render(); if (link) soon(); return true; }
  catch (e) { console.error(e); toast('Not saved. This device could not store the change. Save a backup, then try again.'); return false; }
}
const put = (r, patch = {}) => store([{ ...r, ...patch, updatedAt: stamp(rec(r.id)) }]);
const make = (kind, o) => ({ id: uid(), kind, deleted: false, ...o });
async function remove(records, text) {
  const old = records.map(r => ({ ...r }));
  if (await store(records.map(r => ({ ...r, deleted: true, updatedAt: stamp(r) })))) toast(text, 'Undo', () => store(old.map(r => ({ ...r, updatedAt: stamp(rec(r.id)) }))));
}

/* ---------- Evaluate: the same function on every tab ---------- */
async function evaluateState() {
  await refresh();
  const renumber = fixCodes(live('receipt')).map(r => ({ ...r, updatedAt: stamp(r) }));
  if (renumber.length) { await db.save(renumber); await refresh(); }
  const t = Date.now(), s = summarize(now.lines, { from: '0000', to: '9999' });
  const balances = Object.fromEntries(friends().map(p => [p.name, now.balances[p.id]])); balances[workName()] = -now.work.owed;
  const snap = make('snapshot', { date: today(), at: t, counts: now.counts, balances, spent: s.spent, income: s.income, updatedAt: t });
  await db.save([snap]); done = { fp, at: t, id: snap.id, lines: now.lines, warnings: now.warnings }; await db.setMeta({ evaluated: done });
  await refresh(); render(); if (link) soon();
  const hidden = now.counts.rows - (now.counts.active || 0);
  toast(`Evaluated. ${plural(hidden, 'bank row')} hidden to avoid double-counting${now.warnings.length ? `, ${now.warnings.length} to check` : ''}.`);
}

/* ---------- shared pieces ---------- */
const months = count => {
  const y = +ym.slice(0, 4);
  return `<div class="months"><select data-year aria-label="Year">${opts(Array.from({ length: 11 }, (_, i) => String(FIRST_YEAR - 1 + i)), String(y))}</select><div class="strip">${MON.map((m, i) => { const v = `${y}-${pad(i + 1)}`, n = count(v); return `<button data-month="${v}" ${v === ym ? 'aria-current="true"' : ''}>${m[0].toUpperCase() + m.slice(1)}${n ? `<small>${n}</small>` : ''}</button>`; }).join('')}</div></div>`;
};
const tally = (list, f = r => r.date.slice(0, 7)) => { const n = {}; for (const r of list) n[f(r)] = (n[f(r)] || 0) + 1; return v => n[v] || 0; };
const typeSel = r => `<label>Type<select data-set="type" data-id="${esc(r.id)}">${opts(TYPES, r.type)}</select></label>`;
const catSel = r => `<label>Category<select data-set="cat" data-id="${esc(r.id)}">${opts(cats(r.cat), r.cat)}</select></label>`;
const owedSel = r => `<label>Owed by<select data-set="owedBy" data-id="${esc(r.id)}">${owedOpts(r.owedBy)}</select></label>`;
const signed = r => { const n = r.total ?? r.amount, inn = r.flow === 'in' || (!r.flow && ['Income', 'Credit/Refund', 'Reimbursement'].includes(r.type)); return `<em class="${inn ? 'in' : ''}">${inn ? '+' : ''}${money(n)}</em>`; };
const empty = (text, act, label) => `<div class="empty"><p>${text}</p>${act ? `<button class="primary" data-act="${act}">${label}</button>` : ''}</div>`;
const warningList = list => list.length ? `<section class="card check"><h2>${plural(list.length, 'thing')} to check</h2><ul>${list.slice(0, 20).map(w => `<li><span>${esc(w.text)}</span><span class="acts">${w.twin ? `<button data-act="same" data-id="${esc(w.id)}" data-twin="${esc(w.twin)}">Same purchase</button>` : ''}<button data-act="goto" data-tab="${w.tab}" data-date="${w.date}" data-stmt="${esc(w.stmt || '')}">Open</button></span></li>`).join('')}</ul></section>` : '';

/* ---------- tabs ---------- */
const views = {
  receipts() {
    const list = live('receipt').filter(r => r.date.startsWith(ym)).sort(byDate);
    return months(tally(live('receipt'))) + `<div class="bar"><h2>${monthName(ym)}</h2><button class="primary" data-act="receipt">Add receipt</button></div>` + (list.length ? list.map(r => {
      const s = now.status.get(r.id), hides = [...now.status].filter(([, x]) => x.by === r.id).length, sum = r.items.reduce((t, i) => t + i.amount, 0);
      return `<details class="card receipt" id="d-${esc(r.id)}"><summary><span><b>${esc(r.merchant)}</b><small>${esc(r.code)}</small></span>${signed(r)}</summary>
        ${s.status === 'work_excluded' ? `<p class="tag">${esc(workName())} expense, not in your spending</p>` : ''}${hides ? `<p class="tag">Hides ${plural(hides, 'matching row')}</p>` : ''}${Math.abs(sum - r.total) > 5 && r.items.length ? `<p class="warn">Items add up to ${money(sum)}, but the total is ${money(r.total)}.</p>` : ''}
        <ul class="items">${r.items.map(i => `<li><span>${esc(i.name)}</span><em>${money(i.amount)}</em><select data-set="item" data-item="${esc(i.id)}" data-id="${esc(r.id)}" aria-label="Category for ${esc(i.name)}">${opts(cats(i.cat), i.cat)}</select></li>`).join('') || '<li class="muted">No items yet.</li>'}</ul>
        ${r.note ? `<p class="muted">${esc(r.note)}</p>` : ''}<div class="ctl">${typeSel(r)}${owedSel(r)}</div><div class="acts">${r.photo ? `<button data-act="photo" data-id="${esc(r.id)}">Show photo</button>` : ''}<button data-act="receipt" data-id="${esc(r.id)}">Edit</button><button class="danger" data-act="delete" data-id="${esc(r.id)}">Delete</button></div></details>`;
    }).join('') : empty('No receipts this month.'));
  },
  cash() {
    const W = workName(), people = friends().map(p => [p, now.balances[p.id]]), s = query.trim().toLowerCase();
    const batches = live('batch').filter(b => b.date.startsWith(ym)), pays = live('settle').filter(b => b.date.startsWith(ym));
    const text = c => `${c.note} ${c.cat} ${c.person ? who(c.person) : ''} ${plain(c.amount)} ${c.splits.map(x => x.name + ' ' + x.cat).join(' ')}`.toLowerCase();
    const list = live('cash').filter(c => s ? text(c).includes(s) : c.date.startsWith(ym)).sort(byDate), tagged = now.work.items.filter(i => !i.batch && i.month === ym);
    return `<section class="card owes"><h2>Who owes whom</h2><ul>${people.map(([p, n]) => `<li><span>${n > 0 ? `You owe ${esc(p.name)}` : n < 0 ? `${esc(p.name)} owes you` : `${esc(p.name)}, all square`}</span><strong>${money(Math.abs(n))}</strong></li>`).join('')}<li><span>${esc(W)} owes ${esc(myName())}</span><strong>${money(now.work.owed)}</strong></li></ul><div class="acts"><button data-act="settle" ${now.work.owed > 0 ? '' : 'disabled'}>Record ${esc(W)} payout</button></div></section>
      ${months(tally([...live('cash'), ...live('batch')]))}<div class="bar"><h2>${s ? 'All years' : monthName(ym)}</h2><button class="primary" data-act="cash">Add entry</button></div>
      <input type="search" id="search" placeholder="Search notes across all years" aria-label="Search notes across all years" value="${esc(query)}">
      <div id="results">${list.map(c => {
        const st = now.status.get(c.id), loan = c.sub === 'loan', title = loan ? { borrowed_from: 'Borrowed from', lent_to: 'Lent to', repaid_to: 'Paid back', repaid_by: 'Repaid by' }[c.direction] + ' ' + who(c.person) : { atm: 'Cash withdrawal', cash: 'Cash', etransfer: 'Interac e-Transfer' }[c.sub];
        return `<article class="card tx"><div class="line"><time>${s ? fmt(c.date, { dateStyle: 'medium' }) : day(c.date)}</time><b>${esc(title)}</b>${signed(c)}</div>${c.note ? `<p>${esc(c.note)}</p>` : ''}${st.status === 'matched_receipt' ? '<p class="tag">Counted by its receipt</p>' : ''}${c.splits.length ? `<ul class="items">${c.splits.map(i => `<li><span>${esc(i.name)}</span><em>${money(i.amount)}</em><select data-set="split" data-item="${esc(i.id)}" data-id="${esc(c.id)}" aria-label="Category for ${esc(i.name)}">${opts(cats(i.cat), i.cat)}</select></li>`).join('')}</ul>` : ''}
          <div class="ctl">${loan ? '' : typeSel(c) + catSel(c)}<div class="acts"><button data-act="cash" data-id="${esc(c.id)}">Edit</button><button class="danger" data-act="delete" data-id="${esc(c.id)}">Delete</button></div></div></article>`;
      }).join('') || empty(s ? 'No notes match.' : 'No cash or transfers this month.')}</div>
      ${s ? '' : `<div class="bar"><h2>${esc(W)} expense reports</h2><button data-act="batch">Add report</button></div>
      ${batches.map(b => { const items = now.work.items.filter(i => i.batch === b.id), states = [...new Set(items.map(i => i.state))]; return `<details class="card" id="d-${esc(b.id)}"><summary><span><b>${esc(b.name)}</b><small>${states.length === 1 ? states[0] : 'Partly paid back'}</small></span><em>${money(items.reduce((t, i) => t + i.amount, 0))}</em></summary>
        <ul class="items two">${b.items.map(i => { const st = items.find(x => x.key === `${b.id}/${i.id}`).state, settled = st === 'Paid Back' && i.status !== 'Paid Back'; return `<li><span>${esc(i.name)}<small>${day(i.date)}</small></span><em>${money(i.amount)}</em>${settled ? '<small class="tag">Paid Back</small>' : `<select data-set="state" data-item="${esc(i.id)}" data-id="${esc(b.id)}" aria-label="Status of ${esc(i.name)}">${opts(['Unfiled', 'Submitted', 'Paid Back'], st)}</select>`}</li>`; }).join('')}</ul><div class="acts">${items.some(i => i.state === 'Unfiled') ? `<button data-act="submitted" data-id="${esc(b.id)}">Mark all submitted</button>` : ''}<button class="danger" data-act="delete" data-id="${esc(b.id)}">Delete</button></div></details>`; }).join('')}
      ${tagged.length ? `<details class="card" id="d-tagged"><summary><span><b>Tagged, not in a report</b><small>${plural(tagged.length, 'expense')}</small></span><em>${money(tagged.reduce((t, i) => t + i.amount, 0))}</em></summary><ul class="items two">${tagged.map(i => `<li><span>${esc(i.name)}<small>${day(i.date)}</small></span><em>${money(i.amount)}</em><small class="tag">${i.state}</small></li>`).join('')}</ul></details>` : ''}
      ${pays.map(p => `<article class="card tx"><div class="line"><time>${day(p.date)}</time><b>${esc(W)} payout</b><em class="in">+${money(p.amount)}</em></div><p class="muted">Settled ${plural(p.keys.length, 'item')}.</p><div class="acts"><button data-act="delete" data-id="${esc(p.id)}">Undo settlement</button></div></article>`).join('')}
      ${batches.length || tagged.length || pays.length ? '' : '<p class="muted">No reports this month.</p>'}<p class="muted">Planned for later: ask questions about these notes in plain language.</p>`}`;
  },
  statements(id) {
    const st = id && rec(id); if (st && !st.deleted) return statement(st);
    const list = live('statement').filter(s => s.month === ym), W = tally(live('row'), r => r.stmt);
    return months(tally(live('statement'), s => s.month)) + `<div class="bar"><h2>${monthName(ym)}</h2><button class="primary" data-act="upload">Upload statement</button></div>` + (list.length ? ['debit', 'credit'].map(t => {
      const g = list.filter(s => (rec(s.card)?.type || 'credit') === t); return g.length ? `<h3>${t === 'debit' ? 'Debit card' : 'Credit cards'}</h3><ul class="list">${g.map(s => `<li><a href="#statements/${encodeURIComponent(s.id)}"><b>${esc(s.label)}</b><small>${plural(W(s.id), 'row')}</small></a></li>`).join('')}</ul>` : '';
    }).join('') : empty('No statements this month.'));
  },
  analysis() {
    const v = `<div class="seg">${[['week', 'Weekly'], ['month', 'Monthly'], ['year', 'Yearly']].map(([k, t]) => `<button data-act="view" data-v="${k}" aria-pressed="${view === k}">${t}</button>`).join('')}</div>`;
    if (!done) return v + empty('Press Evaluate to combine your receipts, cash and statements.');
    const date = at || (today() < ym + '-01' || !today().startsWith(ym) ? ym + '-01' : today()), p = period(view, date), s = summarize(done.lines, p);
    const label = view === 'year' ? p.from.slice(0, 4) : view === 'month' ? monthName(p.from.slice(0, 7)) : `${day(p.from)} – ${fmt(p.to, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    const six = [-5, -4, -3, -2, -1, 0].map(n => period(view, date, n)).filter(x => x.to >= `${FIRST_YEAR}-01-01`).map(x => [x, Math.max(0, summarize(done.lines, x).spent)]), max = Math.max(...six.map(x => x[1]));
    const groups = (g, none) => { const e = Object.entries(g).sort((a, b) => b[1].total - a[1].total), top = Math.max(1, ...e.map(x => x[1].total)); return e.length ? e.map(([k, x]) => `<details class="group" id="g-${esc(k)}"><summary><span>${esc(k)}</span><b>${money(x.total)}</b><div><i data-w="${Math.max(0, x.total) / top * 100}"></i></div></summary><ul>${x.lines.sort(byDate).map(l => `<li><time>${day(l.date)}</time><span>${esc(l.name)}</span><em>${l.type === 'Credit/Refund' ? '−' : ''}${money(l.amount)}</em></li>`).join('')}</ul></details>`).join('') : `<p class="muted">${none}</p>`; };
    const snaps = live('snapshot').sort((a, b) => b.at - a.at);
    return `${v}${pending() ? '<p class="notice">Something changed since the last evaluation. Press Evaluate to update these numbers.</p>' : ''}
      <div class="stepper"><button data-act="step" data-n="-1" aria-label="Previous">‹</button><h2>${label}</h2><button data-act="step" data-n="1" aria-label="Next">›</button></div>
      <section class="hero"><p>Spent</p><strong>${money(s.spent)}</strong><dl><div><dt>Income</dt><dd>${money(s.income)}</dd></div><div><dt>Left over</dt><dd>${money(s.income - s.spent)}</dd></div></dl></section>
      ${warningList(done.warnings)}
      <div class="pair"><section class="card"><h2>Recurring bills <em>${money(s.bills)}</em></h2>${groups(s.billGroups, 'No bills in this period.')}</section><section class="card"><h2>Variable spending <em>${money(s.variable)}</em></h2>${groups(s.catGroups, 'No other spending in this period.')}</section></div>
      <section class="card"><h2>Spending over time</h2>${max ? `<div class="cols">${six.map(([x, n]) => `<button data-act="jump" data-at="${x.from}" class="${x.from === p.from ? 'on' : ''}" aria-label="${x.from}: ${money(n)}"><b>${short(n)}</b><span><i data-h="${n / max * 100}"></i></span><small>${view === 'year' ? x.from.slice(0, 4) : view === 'month' ? fmt(x.from, { month: 'short' }) : day(x.from)}</small></button>`).join('')}</div>` : '<p class="muted">No spending yet.</p>'}</section>
      <details class="card" id="d-snaps"><summary><span><b>Last evaluated ${when(done.at)}</b><small>${plural(snaps.length, 'saved snapshot')}</small></span></summary><ul class="snaps">${snaps.slice(0, 100).map(n => `<li><b>${when(n.at)}</b><small>${esc(n.id.slice(0, 8))}: ${plural(n.counts.receipts, 'receipt')}, ${plural(n.counts.cash, 'cash entry').replace('entrys', 'entries')}, ${plural(n.counts.rows, 'bank row')} (${n.counts.active || 0} counted)</small><small>${Object.entries(n.balances).map(([k, b]) => b ? `${esc(k)} ${b < 0 ? 'owes you' : 'is owed'} ${money(Math.abs(b))}` : `${esc(k)} settled`).join(', ')}</small></li>`).join('')}</ul></details>`;
  },
  settings() {
    const n = changes(), listOf = (kind, title, hint, rows, fields) => `<section class="card"><h2>${title}</h2><p class="muted">${hint}</p>${rows.length ? `<ul class="items two">${rows.map(r => `<li><span>${esc(r.name)}${r.type ? `<small>${r.type === 'debit' ? 'Debit' : 'Credit'}</small>` : r.match && r.match !== r.name ? `<small>Matches “${esc(r.match)}”</small>` : ''}</span><button data-act="delete" data-id="${esc(r.id)}">Remove</button></li>`).join('')}</ul>` : ''}<div class="add" data-kind="${kind}"><input placeholder="Name" aria-label="Name" maxlength="40">${fields || ''}<button data-act="addTo">Add</button></div></section>`;
    return `${syncCard()}<section class="card"><h2>${n ? `${plural(n, 'change')} not backed up` : all.length ? 'Everything is backed up' : 'Nothing to back up yet'}</h2><p class="muted">${backup.at ? `Last backup file made ${when(backup.at)}.` : 'No backup made on this device.'} Keep the file somewhere other than this device. Anyone who opens it can read it. It includes receipt photos; sync does not.</p><div class="acts"><button class="primary" data-act="export" ${all.length ? '' : 'disabled'}>Export backup</button><button data-act="import">Import backup</button></div><p class="muted">Importing combines the file with what is here. The latest edit of each entry is kept.</p></section>
      <div class="pair"><section class="card"><h2>Names</h2><label class="field">Your name<input data-name="me" value="${esc(live('person').find(p => p.me)?.name || '')}"></label><label class="field">Who reimburses work expenses<input data-name="work" value="${esc(live('person').find(p => p.work)?.name || '')}" placeholder="Work"></label></section>
      ${listOf('person', 'Friends', 'People you lend to or borrow from.', friends())}
      ${listOf('card', 'Cards and accounts', 'Used to name each statement.', live('card'), '<select aria-label="Kind"><option value="credit">Credit</option><option value="debit">Debit</option></select>')}
      ${listOf('bill', 'Recurring bills', 'Bank rows with this name count as bills. Mortgage, condo fees and property tax always do.', live('bill'))}
      ${listOf('category', 'Extra categories', 'Added to every category list.', live('category'))}</div>
      <p class="muted">${persisted ? 'This browser has agreed not to clear Ledger data automatically.' : 'This browser may clear Ledger data if storage runs low. Installing the app and saving backups lowers the risk.'}</p>`;
  },
};
function statement(st) {
  const rows = live('row').filter(r => r.stmt === st.id).sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1)), S = r => now.status.get(r.id), W = workName();
  const shown = rows.filter(r => S(r).status === 'active'), inReport = r => now.work.items.some(i => i.batch && i.state !== 'Paid Back' && Math.abs(i.amount - r.amount) <= 5 && Math.abs(Date.parse(i.date) - Date.parse(r.date)) <= 7 * 864e5);
  const filters = { all: ['All', () => true], work: ['Work candidates', r => r.flow === 'out' && r.type === 'Expense' && !r.owedBy && (WORK.test(r.merchant) || r.cat === 'Takeout & Dining' || inReport(r))], none: ['Uncategorized', r => r.cat === 'Uncategorized' && ['Expense', 'Income', 'Credit/Refund'].includes(r.type)] };
  const list = shown.filter((filters[chip] || filters.all)[1]), settled = new Set(live('settle').map(s => s.row)), held = rows.filter(r => S(r).status !== 'active');
  let run = 0; const sums = new Set(now.work.items.filter(i => i.state !== 'Paid Back').map(i => run += i.amount));
  return `<a class="back" href="#statements">‹ ${monthName(st.month)}</a><div class="bar"><h2 class="code">${esc(st.label)}</h2><button class="danger" data-act="deleteStatement" data-id="${esc(st.id)}">Delete statement</button></div>
    <div class="chips">${Object.entries(filters).map(([k, [t, f]]) => `<button data-act="chip" data-v="${k}" aria-pressed="${chip === k}">${t} ${shown.filter(f).length}</button>`).join('')}</div>
    ${rows.some(r => r.date < `${FIRST_YEAR}-01-01`) ? `<p class="notice">Rows dated before January ${FIRST_YEAR} are kept here but not counted in Analysis.</p>` : ''}
    <ul class="rows">${list.map(r => `<li class="tx"><div class="line"><time>${day(r.date)}</time><b>${esc(r.merchant)}</b>${signed(r)}</div>${r.posting_date !== r.date ? `<small>Posted ${day(r.posting_date)}</small>` : ''}${settled.has(r.id) ? `<p class="tag">Settles ${esc(W)} expenses</p>` : r.flow === 'in' && now.work.owed > 0 && (r.type === 'Reimbursement' || sums.has(r.amount)) ? `<button class="hint" data-act="settle" data-id="${esc(r.id)}">Match to ${esc(W)} expenses</button>` : ''}
      <div class="ctl">${typeSel(r)}${catSel(r)}${owedSel(r)}<button data-act="exclude" data-id="${esc(r.id)}">Exclude</button></div></li>`).join('') || '<li class="muted">No rows here.</li>'}</ul>
    <details class="card" id="d-audit"><summary><span><b>Audit drawer</b><small>Rows not counted from this statement</small></span><em>${held.length}</em></summary>${Object.keys(STATUS).filter(k => k !== 'active').map(k => { const g = held.filter(r => S(r).status === k); return g.length ? `<h3>${k === 'auto_dropped_transit' ? 'Held / auto-dropped' : STATUS[k]} (${g.length})</h3><ul class="items two">${g.map(r => { const by = rec(S(r).by); return `<li><span>${esc(r.merchant)}<small>${day(r.date)}${by ? ', ' + esc(by.code || by.note || 'cash entry') : ''}</small></span><em>${money(r.amount)}</em><button data-act="restore" data-id="${esc(r.id)}">Restore</button></li>`; }).join('')}</ul>` : ''; }).join('') || '<p class="muted">Every row is counted.</p>'}</details>`;
}

/* ---------- drawing ---------- */
const TITLES = { receipts: 'Receipts', cash: 'Cash & Transfers', statements: 'Bank Statements', analysis: 'Analysis', settings: 'Settings' };
const route = () => { const [r, id] = location.hash.slice(1).split('/'); return [Object.hasOwn(views, r) ? r : 'receipts', id && decodeURIComponent(id)]; };
function render() {
  const [r, id] = route(), v = $('view'), key = r + (id || ''), same = v.dataset.key === key, f = document.activeElement;
  const open = same ? qa('#view details[open]').map(d => d.id) : [], back = same && v.contains(f) && f.dataset ? [f.id, f.dataset.set, f.dataset.id, f.dataset.item] : null, strip = same && q('.strip')?.scrollLeft;
  v.innerHTML = views[r](id); v.dataset.key = key; $('title').textContent = TITLES[r];
  for (const d of open) { const e = $(d); if (e) e.open = true; }
  qa('nav a, .gear').forEach(a => a.hash === '#' + r ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  qa('[data-w]').forEach(e => e.style.width = e.dataset.w + '%'); qa('[data-h]').forEach(e => e.style.height = e.dataset.h + '%');
  const p = pending(); qa('.dot').forEach(d => d.hidden = !p); $('evaluate').setAttribute('aria-label', p ? 'Evaluate, changes pending' : 'Evaluate'); $('evaluate').title = p ? 'Changes pending evaluation' : '';
  drawSync();
  if (typeof strip === 'number') q('.strip').scrollLeft = strip; else { const c = q('.strip [aria-current]'); if (c) c.parentNode.scrollLeft = c.offsetLeft - c.parentNode.offsetLeft - 60; }
  if (back) qa('#view [data-set], #view input').find(e => e.id === back[0] && e.dataset.set === back[1] && e.dataset.id === back[2] && e.dataset.item === back[3])?.focus({ preventScroll: true });
}
let timer;
function toast(text, label, action) {
  clearTimeout(timer); const t = $('toast'); t.textContent = text;
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.className = ''; action(); }; t.append(b); }
  t.className = 'show'; timer = setTimeout(() => t.className = '', label ? 8000 : 5000);
}
function ask(title, text, yes) {
  $('confirmTitle').textContent = title; $('confirmText').textContent = text; $('confirmYes').textContent = yes;
  const d = $('confirm'); d.returnValue = ''; d.showModal(); $('confirmYes').onclick = () => d.close('yes'); $('confirmNo').onclick = () => d.close('');
  return new Promise(ok => d.onclose = () => ok(d.returnValue === 'yes'));
}

/* ---------- sheets ---------- */
let submit = null, busy = false;
function sheet(title, body, action, onSave) {
  submit = onSave || null;
  $('form').innerHTML = `<header><button type="button" class="text" data-act="close">${action ? 'Cancel' : 'Close'}</button><h2 id="sheetTitle">${title}</h2><button class="text strong" type="submit" ${action ? '' : 'disabled'}>${action || ''}</button></header><p id="error" class="error" role="alert"></p>${body}`;
  if (!$('sheet').open) $('sheet').showModal(); $('form').scrollTop = 0; $('sheet').scrollTop = 0;
}
$('form').onsubmit = async ev => {
  ev.preventDefault(); if (busy || !submit) return; const b = $('form').querySelector('[type=submit]'); busy = true; b.disabled = true; $('error').textContent = '';
  try { if (await submit() !== false) { $('sheet').close(); keep(); } }
  catch (e) { if (!e.friendly && !(e instanceof SyncError) && e.constructor !== Error) console.error(e); const x = $('error'); if (x) { x.textContent = e.code === 'offline' ? 'Could not reach GitHub. Check your internet connection.' : e.message; x.scrollIntoView({ block: 'nearest' }); } }
  finally { busy = false; b.disabled = false; }
};
const fail = m => { throw new Error(m); };
const need = (id, what) => parseAmount($(id).value) ?? fail(`Enter ${what}, such as 250 or 99.50.`);
const field = (label, html) => `<label class="field">${label}${html}</label>`;
const inDate = v => `<input id="fDate" type="date" value="${v}">`;
const newDate = () => today().startsWith(ym) ? today() : ym + '-01';
const readDate = () => validDate($('fDate').value) ? $('fDate').value : fail('Choose a date.');
const itemRow = (i = {}) => `<div class="item" data-item="${esc(i.id || uid())}"><input class="n" value="${esc(i.name)}" placeholder="Item" aria-label="Item" maxlength="120"><input class="a" inputmode="decimal" value="${i.amount ? plain(i.amount) : ''}" placeholder="0.00" aria-label="Amount"><select aria-label="Category">${opts(cats(i.cat), i.cat || 'Uncategorized')}</select><button type="button" data-act="dropItem" aria-label="Remove item">✕</button></div>`;
const itemsBox = (title, items) => `<fieldset><legend>${title}</legend><div id="items">${items.map(itemRow).join('')}</div><button type="button" data-act="addItem">Add line</button><p id="sum" class="muted"></p></fieldset>`;
const signedCents = s => /^-/.test(s.trim()) ? -(parseAmount(s.trim().slice(1)) ?? NaN) : parseAmount(s);
const readItems = () => qa('#items .item').map(d => ({ id: d.dataset.item, name: d.querySelector('.n').value.trim(), raw: d.querySelector('.a').value.trim(), cat: d.querySelector('select').value })).filter(i => i.name || i.raw).map(({ raw, ...i }) => { const amount = signedCents(raw); if (!amount) fail(`Enter an amount for “${i.name || 'the unnamed item'}”.`); return { ...i, name: i.name || 'Item', amount }; });
function showSum() { const s = $('sum'); if (!s) return; try { const t = readItems().reduce((n, i) => n + i.amount, 0), total = parseAmount($('fTotal').value); s.textContent = t ? `Lines add up to ${money(t)}${total && Math.abs(total - t) > 5 ? `, which is ${money(Math.abs(total - t))} ${t < total ? 'less' : 'more'} than the total` : ''}.` : ''; s.className = total && t && Math.abs(total - t) > 5 ? 'warn' : 'muted'; } catch { s.textContent = ''; } }

let photo; // undefined: unchanged
function receiptSheet(r) {
  photo = undefined; const draws = live('cash').filter(c => c.sub === 'atm').sort(byDate).slice(0, 60);
  sheet(r ? 'Edit receipt' : 'Add receipt', `${field('Photo', '<input id="fPhoto" type="file" accept="image/*">')}<details class="card" id="pasteBox"><summary><span><b>Fill in from text</b><small>On iPhone, open the photo, select its text, copy, and paste it here</small></span></summary><textarea id="fText" aria-label="Receipt text"></textarea><button type="button" data-act="readText">Read items</button></details>
    ${field('Merchant', `<input id="fName" value="${esc(r?.merchant)}" maxlength="80">`)}<div class="cols2">${field('Date', inDate(r?.date || newDate()))}${field('Total', `<input id="fTotal" inputmode="decimal" value="${r ? plain(r.total) : ''}" placeholder="0.00">`)}</div>
    ${itemsBox('Items', r?.items || [])}<div class="cols2">${field('Type', `<select id="fType">${opts(TYPES, r?.type || 'Expense')}</select>`)}${field('Owed by', `<select id="fOwed">${owedOpts(r?.owedBy)}</select>`)}</div>${field('Paid with', `<select id="fCash">${opts([['', 'Card or bank'], ...draws.map(c => [c.id, `Cash from ${day(c.date)} withdrawal, ${money(c.amount)}`])], r?.cashId || '')}</select>`)}${field('Note', `<input id="fNote" value="${esc(r?.note)}" maxlength="500">`)}`, 'Save', async () => {
    const merchant = $('fName').value.trim() || fail('Enter the merchant.'), date = readDate(), total = need('fTotal', 'the receipt total'), items = readItems(), n = r || make('receipt', { createdAt: Date.now() });
    const next = { ...n, merchant, date, total, items: items.length ? items : [{ id: uid(), name: merchant, amount: total, cat: guessCat(merchant) }], type: $('fType').value, owedBy: $('fOwed').value, cashId: $('fCash').value, note: $('fNote').value.trim(), photo: photo ? true : n.photo || false, code: r && r.date === date ? r.code : receiptCode(date, all.filter(x => x.kind === 'receipt' && x.id !== n.id)) };
    if (photo) await db.setPhotos({ [n.id]: photo });
    if (!await put(next)) return false; ym = date.slice(0, 7); render(); toast(`Saved as ${next.code}`);
  }); showSum();
}
async function shrink(file) {
  const img = await createImageBitmap(file).catch(() => fail('That photo could not be read. Try a JPEG or PNG.')), k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
  c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', .72);
}
function cashSheet(c, sub = c?.sub || 'atm') {
  const loan = sub === 'loan', people = friends();
  sheet(c ? 'Edit entry' : 'Add entry', `<div class="seg four">${[['atm', 'ATM'], ['etransfer', 'e-Transfer'], ['loan', 'Loan'], ['cash', 'Cash']].map(([k, t]) => `<button type="button" data-act="sub" data-v="${k}" data-id="${esc(c?.id || '')}" aria-pressed="${k === sub}">${t}</button>`).join('')}</div>
    ${loan ? (people.length ? `${field('What happened', `<select id="fDir">${opts([['borrowed_from', 'I borrowed from'], ['repaid_to', 'I paid back'], ['lent_to', 'I lent to'], ['repaid_by', 'I was repaid by']], c?.direction || 'borrowed_from')}</select>`)}${field('Person', `<select id="fPerson">${opts(people.map(p => [p.id, p.name]), c?.person)}</select>`)}${field('Paid by', `<select id="fVia">${opts([['etransfer', 'Interac e-Transfer'], ['cash', 'Cash']], c?.via || 'etransfer')}</select>`)}` : '<p class="warn">Add a friend in Settings first.</p>') : ''}
    <div class="cols2">${field('Amount', `<input id="fTotal" inputmode="decimal" value="${c ? plain(c.amount) : ''}" placeholder="0.00">`)}${field('Date', inDate(c?.date || newDate()))}</div>
    ${field(sub === 'atm' ? 'Why did you take out this cash?' : 'Note', `<textarea id="fNote" maxlength="2000">${esc(c?.note)}</textarea>`)}
    ${loan ? '' : `<div class="cols2">${field('Type', `<select id="fType">${opts(TYPES, c && c.sub !== 'loan' ? c.type : 'Expense')}</select>`)}${field('Category', `<select id="fCat">${opts(cats(c?.cat), c?.cat || 'Uncategorized')}</select>`)}</div>${itemsBox(sub === 'atm' ? 'Split this withdrawal (optional)' : 'Split (optional)', c?.splits || [])}`}`, 'Save', async () => {
    const amount = need('fTotal', 'an amount'), date = readDate(), note = $('fNote').value.trim(), base = { ...(c || make('cash', {})), sub, amount, date, note };
    if (loan && !people.length) fail('Add a friend in Settings first.');
    if (sub === 'atm' && !note) fail('Say what the cash was for. This is what you will search for later.');
    const splits = loan ? [] : readItems(); if (splits.some(i => i.amount < 0) || splits.reduce((t, i) => t + i.amount, 0) > amount) fail('The splits add up to more than the amount.');
    const next = loan ? { ...base, type: 'Transfer (Internal)', cat: 'Other', splits, person: $('fPerson').value, direction: $('fDir').value, via: $('fVia').value } : { ...base, type: $('fType').value, cat: $('fCat').value, person: '', splits: splits.map(i => ({ ...i, cash_withdrawal_id: base.id })) };
    if (!await put(next)) return false; ym = date.slice(0, 7); render(); toast('Saved');
  }); showSum();
}
const monthSel = () => `<select id="fMonth">${opts(Array.from({ length: 12 }, (_, i) => { const v = `${ym.slice(0, 4)}-${pad(i + 1)}`; return [v, monthName(v)]; }), ym)}</select>`;
async function readTable(file) { return /\.xlsx$/i.test(file.name) ? imp.readXlsx(await file.arrayBuffer()) : /\.xls$/i.test(file.name) ? fail('Old .xls files cannot be read. Save it as .xlsx or .csv first.') : imp.readCsv(await file.text()); }
function batchSheet() {
  sheet('Add expense report', `${field('Month', monthSel())}${field('Report file (.xlsx or .csv)', '<input id="fFile" type="file" accept=".xlsx,.csv">')}<p class="muted">No file? Enter only the total.</p>${field('Total', '<input id="fTotal" inputmode="decimal" placeholder="0.00">')}${field('Status', `<select id="fState">${opts(['Unfiled', 'Submitted'], 'Submitted')}</select>`)}`, 'Add', async () => {
    const m = $('fMonth').value, file = $('fFile').files[0], status = $('fState').value;
    const found = file ? imp.tableReport(await readTable(file), m) : [{ date: m + '-01', name: 'Report total', amount: need('fTotal', 'the total, or choose a file'), lump: true }];
    const sum = found.reduce((t, i) => t + i.amount, 0), dup = live('batch').some(b => b.date.startsWith(m));
    if ((file || dup) && !await ask(`Add ${money(sum)} for ${monthName(m)}?`, `${plural(found.length, 'expense')} found.${dup ? ' This month already has a report, so check this is not the same one.' : ''}`, 'Add report')) return false;
    if (!await put(make('batch', { date: m + '-01', name: `${workName()} ${monthSlug(m)}`, items: found.map(i => ({ id: uid(), status, ...i })) }))) return false; ym = m; render(); toast(`${money(sum)} added`);
  });
}
function settleSheet(row) {
  const open = now.work.items.filter(i => i.state !== 'Paid Back'), draw = amount => { const s = new Set(suggestSettlement(open, amount || 0).keys); $('owedList').innerHTML = open.map(i => `<label class="tick"><input type="checkbox" value="${esc(i.key)}" ${s.has(i.key) ? 'checked' : ''}><span>${esc(i.name)}<small>${monthName(i.month)}${i.batch ? '' : ', not in a report'}</small></span><em>${money(i.amount)}</em></label>`).join(''); tallySettle(); };
  sheet('Confirm settlement', `${row ? `<p>${esc(row.merchant)}, ${day(row.date)}: <b>${money(row.amount)}</b></p>` : `<div class="cols2">${field('Amount received', '<input id="fTotal" inputmode="decimal" placeholder="0.00">')}${field('Date', inDate(newDate()))}</div>`}<p class="muted">The oldest unpaid expenses are ticked first. Change any that this payment did not cover.</p><div id="owedList"></div><p id="settleSum" role="status"></p>`, 'Confirm', async () => {
    const amount = row ? row.amount : need('fTotal', 'the amount received'), date = row ? row.date : readDate(), keys = picked(), sum = open.filter(i => keys.includes(i.key)).reduce((t, i) => t + i.amount, 0);
    if (!keys.length) fail('Tick at least one expense.');
    if (sum - amount > 5) fail(`The ticked expenses come to ${money(sum)}, more than the ${money(amount)} received.`);
    if (amount - sum > 5 && !await ask('Leave some unmatched?', `${money(amount - sum)} of this payment is not matched to any expense.`, 'Confirm anyway')) return false;
    const s = make('settle', { date, amount, row: row?.id || '', keys, updatedAt: Date.now() });
    if (!await store([s, ...(row ? [{ ...rec(row.id), type: 'Reimbursement', updatedAt: stamp(row) }] : [])])) return false; toast(`${plural(keys.length, 'expense')} paid back`);
  });
  const picked = () => qa('#owedList input:checked').map(i => i.value), received = () => row ? row.amount : parseAmount($('fTotal').value) || 0;
  const tallySettle = () => { const k = picked(), sum = open.filter(i => k.includes(i.key)).reduce((t, i) => t + i.amount, 0), d = received() - sum; $('settleSum').textContent = `${money(sum)} ticked of ${money(received())} received. ${Math.abs(d) <= 5 ? 'It matches.' : d > 0 ? `${money(d)} not matched.` : `${money(-d)} too much.`}`; };
  if (!row) $('fTotal').oninput = () => draw(received()); $('owedList').onchange = tallySettle; draw(received());
}
let pdfjs;
async function readStatement(file, card, month) {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return imp.tableStatement(await readTable(file), { type: card.type, month });
  if (!pdfjs) { pdfjs = await import('./vendor/pdf.min.js'); pdfjs.GlobalWorkerOptions.workerSrc = 'pdf-worker.js'; }
  return imp.parseStatement(await imp.pdfLines(await file.arrayBuffer(), pdfjs), { type: card.type, month });
}
const merchantKey = m => words(m).slice(0, 2).join(' ');
function uploadSheet() {
  const cards = live('card');
  sheet('Upload statement', cards.length ? `${field('Card', `<select id="fCard">${opts(cards.map(c => [c.id, c.name]))}</select>`)}${field('Statement month', monthSel())}${field('File (PDF, CSV or XLSX)', '<input id="fFile" type="file" accept=".pdf,.csv,.xlsx,application/pdf">')}<p class="muted">The file is read on this device and is not uploaded anywhere.</p>` : '<p class="warn">Add your cards in Settings first.</p>', cards.length ? 'Read' : '', async () => {
    const card = rec($('fCard').value), month = $('fMonth').value, file = $('fFile').files[0] || fail('Choose a file.'), got = await readStatement(file, card, month);
    if (!got.rows.length) fail('No transactions were found in this file. If your bank offers a CSV download, try that.');
    preview(card, month, file.name, got); return false;
  });
}
function preview(card, month, fileName, { rows, skipped, balanced }) {
  const stmt = `s:${card.id}:${month}`, label = `${slug(card.name)}_${monthSlug(month)}`, ids = imp.rowIds(rows, card.id), fresh = ids.filter(r => !rec(r.id) || rec(r.id).deleted), sum = f => rows.filter(r => r.flow === f).reduce((t, r) => t + r.amount, 0);
  const dates = rows.map(r => r.date).sort(), off = Math.abs((+dates.at(-1).slice(0, 4) - +month.slice(0, 4)) * 12 + +dates.at(-1).slice(5, 7) - +month.slice(5)) > 1;
  sheet('Check before adding', `<h3 class="code">${esc(label)}</h3><dl class="facts"><div><dt>Rows found</dt><dd>${rows.length}</dd></div><div><dt>Money out</dt><dd>${money(sum('out'))}</dd></div><div><dt>Money in</dt><dd>${money(sum('in'))}</dd></div><div><dt>Dates</dt><dd>${day(dates[0])} – ${day(dates.at(-1))}</dd></div></dl>
    ${balanced === true ? '<p class="good">✓ The rows add up to the closing balance.</p>' : balanced === false ? '<p class="warn">The rows do not add up to the closing balance. Some may be missing or have the wrong direction. Compare them with the PDF.</p>' : '<p class="muted">Compare these totals with your statement.</p>'}${off ? '<p class="warn">These dates do not look like the month you chose.</p>' : ''}${rows.length - fresh.length ? `<p class="muted">${plural(rows.length - fresh.length, 'row')} already here will be kept as they are.</p>` : ''}
    ${skipped.length ? `<details class="card" open><summary><span><b>${plural(skipped.length, 'line')} not understood</b></span></summary><ul class="items two">${skipped.slice(0, 30).map(s => `<li><span>${esc(s)}</span></li>`).join('')}</ul></details>` : ''}<ul class="items two">${rows.map(r => `<li><span>${esc(r.merchant)}<small>${day(r.date)}</small></span><em class="${r.flow === 'in' ? 'in' : ''}">${r.flow === 'in' ? '+' : ''}${money(r.amount)}</em></li>`).join('')}</ul>`, fresh.length ? `Add ${fresh.length}` : '', async () => {
    const people = live('person'), learned = new Map(live('row').filter(r => r.catSet).sort((a, b) => a.updatedAt - b.updatedAt).map(r => [merchantKey(r.merchant), r.cat]));
    const add = fresh.map(r => ({ ...r, kind: 'row', deleted: false, stmt, statement_month: month, type: guessType(r, card.type, people), cat: learned.get(merchantKey(r.merchant)) || guessCat(r.merchant), owedBy: '', override: '', matchTo: '', updatedAt: stamp(rec(r.id)) }));
    if (!await store([{ id: stmt, kind: 'statement', deleted: false, date: month + '-01', month, card: card.id, label, fileName, updatedAt: stamp(rec(stmt)) }, ...add])) return false;
    ym = month; chip = 'all'; location.hash = '#statements/' + encodeURIComponent(stmt); const hid = add.filter(r => now.status.get(r.id).status !== 'active').length; toast(`${plural(add.length, 'row')} added${hid ? `, ${hid} held in the audit drawer` : ''}`);
  });
}

/* ---------- buttons ---------- */
const actions = {
  close: () => $('sheet').close(),
  receipt: b => receiptSheet(rec(b.dataset.id)), cash: b => cashSheet(rec(b.dataset.id)), batch: batchSheet, upload: uploadSheet, settle: b => settleSheet(rec(b.dataset.id)),
  sub: b => { const keepVals = ['fTotal', 'fDate', 'fNote'].map(i => [i, $(i).value]); cashSheet(rec(b.dataset.id), b.dataset.v); for (const [i, v] of keepVals) $(i).value = v; },
  addItem: () => { $('items').insertAdjacentHTML('beforeend', itemRow()); $('items').lastElementChild.querySelector('input').focus(); },
  dropItem: b => { b.closest('.item').remove(); showSum(); },
  readText: () => { const r = imp.receiptText($('fText').value); if (!r.items.length) return void ($('error').textContent = 'No items with prices were found in that text.'); $('items').insertAdjacentHTML('beforeend', r.items.map(i => itemRow({ ...i, cat: guessCat($('fName').value) })).join('')); if (r.total && !$('fTotal').value) $('fTotal').value = plain(r.total); $('pasteBox').open = false; showSum(); },
  async photo(b) { const p = await db.getPhoto(b.dataset.id); sheet('Receipt photo', p ? `<img src="${esc(p)}" alt="Receipt photo">` : '<p>This photo was added on another device. Photos are not synced; import a backup from that device to see it here.</p>'); },
  delete(b) { const r = rec(b.dataset.id); return remove([r], r.kind === 'settle' ? 'Settlement undone' : 'Deleted'); },
  submitted: b => { const r = rec(b.dataset.id); return put(r, { items: r.items.map(i => i.status === 'Unfiled' ? { ...i, status: 'Submitted' } : i) }); },
  exclude: async b => { const r = rec(b.dataset.id); if (live('settle').some(s => s.row === r.id)) return toast('This deposit settles work expenses. Undo the settlement in Cash & Transfers first.'); if (await put(r, { override: 'excluded' })) toast('Moved to the audit drawer', 'Undo', () => put(rec(r.id), { override: r.override })); },
  restore: async b => { const r = rec(b.dataset.id), was = now.status.get(r.id).status; if (await put(r, { override: 'active', matchTo: '', owedBy: was === 'work_excluded' ? '' : r.owedBy })) toast(/^matched/.test(was) ? 'Restored. This purchase may now count twice.' : 'Restored', 'Undo', () => put(rec(r.id), { override: r.override, matchTo: r.matchTo, owedBy: r.owedBy })); },
  async deleteStatement(b) {
    const s = rec(b.dataset.id), rows = live('row').filter(r => r.stmt === s.id), linked = new Set(live('settle').map(x => x.row)), kept = rows.filter(r => linked.has(r.id)), gone = rows.filter(r => !linked.has(r.id));
    if (!await ask(`Delete ${s.label}?`, `${plural(gone.length, 'row')} will be removed, along with the categories you set on them.${kept.length ? ` ${plural(kept.length, 'deposit')} that settled work expenses will stay.` : ''}`, 'Delete')) return;
    if (!kept.length) location.hash = '#statements'; await remove(kept.length ? gone : [s, ...gone], 'Statement deleted');
  },
  same: b => put(rec(b.dataset.id), { matchTo: b.dataset.twin }),
  goto: b => { ym = b.dataset.date.slice(0, 7); chip = 'all'; location.hash = b.dataset.stmt ? '#statements/' + encodeURIComponent(b.dataset.stmt) : '#' + b.dataset.tab; },
  chip: b => { chip = b.dataset.v; render(); }, view: b => { view = b.dataset.v; render(); },
  step: b => { const p = q('.cols .on')?.dataset.at; at = period(view, p || at || ym + '-01', +b.dataset.n).from; if (at < `${FIRST_YEAR}-01-01`) at = `${FIRST_YEAR}-01-01`; if (view !== 'week') ym = at.slice(0, 7); render(); },
  jump: b => { at = b.dataset.at; render(); },
  addTo(b) {
    const box = b.closest('.add'), name = box.querySelector('input').value.trim(), kind = box.dataset.kind; if (!name) return box.querySelector('input').focus();
    const id = `${kind}:${slug(name).toLowerCase() || uid()}`; if (rec(id) && !rec(id).deleted) return toast(`${name} is already there.`);
    return put({ id, kind, deleted: false, name, ...(kind === 'card' && { type: box.querySelector('select').value }), ...(kind === 'bill' && { match: name }) });
  },
  export: () => exportBackup().catch(e => toast(e.message)), import: () => $('file').click(),
  version: b => revert(b.dataset.ref, b.textContent),
};
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.month) { ym = b.dataset.month; at = ''; render(); }
  else if (b.dataset.sync) syncActions[b.dataset.sync]();
  else if (b.dataset.act) Promise.resolve(actions[b.dataset.act](b)).catch(x => { console.error(x); toast(x.message); });
});
$('evaluate').onclick = () => evaluateState().catch(e => { console.error(e); toast('Could not evaluate. Your entries are unchanged.'); });
document.addEventListener('change', async e => {
  const t = e.target, r = rec(t.dataset.id);
  if ('year' in t.dataset) { ym = t.value + ym.slice(4); at = ''; render(); }
  else if (t.dataset.name) { const id = t.dataset.name, name = t.value.trim(); if (name) await put({ id, kind: 'person', deleted: false, name, [id]: true }); }
  else if (t.id === 'fPhoto' && t.files[0]) { try { photo = await shrink(t.files[0]); } catch (x) { $('error').textContent = x.message; } }
  else if (t.dataset.set && r) {
    const swap = (list, k) => list.map(i => i.id === t.dataset.item ? { ...i, [k]: t.value } : i);
    await put(r, { item: () => ({ items: swap(r.items, 'cat') }), split: () => ({ splits: swap(r.splits, 'cat') }), state: () => ({ items: swap(r.items, 'status') }), cat: () => ({ cat: t.value, ...(r.kind === 'row' && { catSet: true }) }) }[t.dataset.set]?.() ?? { [t.dataset.set]: t.value });
  }
});
document.addEventListener('input', e => {
  if (e.target.id === 'search') { query = e.target.value; const p = e.target.selectionStart; render(); const s = $('search'); s.focus(); s.setSelectionRange(p, p); }
  else if (e.target.closest('#items') || e.target.id === 'fTotal') showSum();
});
addEventListener('hashchange', () => { query = ''; if (route()[0] !== 'statements') chip = 'all'; render(); scrollTo(0, 0); });

/* ---------- backup ---------- */
function download(file) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function deliver(file) {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) try { await navigator.share({ files: [file] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
  download(file); return true;
}
async function exportBackup() {
  await refresh(); // include edits made in another tab
  const t = Math.max(Date.now(), ...all.map(e => e.updatedAt)), d = new Date();
  const text = JSON.stringify({ app: 'ledger-2027', version: 1, exportedAt: d.toISOString(), records: all, photos: await db.photos(), statuses: Object.fromEntries([...now.status].map(([k, v]) => [k, v.status])) });
  readBackup(text); // never hand over a file that could not be restored
  if (!await deliver(new File([text], `ledger-backup-${today()}-${pad(d.getHours())}${pad(d.getMinutes())}.json`, { type: 'application/json' }))) return toast('Backup cancelled');
  backup = { at: t }; await db.setMeta({ backup }); render(); toast('Backup file made. Check that it is where you want it.');
}
$('file').onchange = async () => {
  const file = $('file').files[0]; if (!file) return;
  try {
    const got = readBackup(await file.text()), mine = await db.photos(), pics = Object.fromEntries(Object.entries(got.photos).filter(([k]) => !mine[k])), np = Object.keys(pics).length; await refresh(); const p = planMerge(all, got.records);
    if (!p.write.length && !np) return toast('This device already has everything in that file.');
    if (!await ask('Combine this backup?', `${p.added} added, ${p.updated} updated, ${p.removed} deleted${np ? `, ${plural(np, 'photo')} added` : ''}. Everything else on this device stays as it is.`, 'Combine')) return;
    await db.setPhotos(pics); await db.merge(got.records); await refresh(); render(); if (link) soon(); toast('Backup combined'); keep();
  } catch (e) { toast(e.message); } finally { $('file').value = ''; }
};
async function keep() { try { persisted = await navigator.storage.persist(); } catch {} }

/* ---------- sync ---------- */
let status = { text: '' }, syncTimer, mode = '';
const idle = () => !q('dialog[open]') && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
const store4sync = { files: async () => await db.getMeta('files') || {}, setFiles: files => db.setMeta({ files }), merge: db.merge, load: db.load };
const locked = work => navigator.locks ? navigator.locks.request('ledger-sync', work) : work();
function soon() { clearTimeout(syncTimer); syncTimer = setTimeout(runSync, 3000); }
function setStatus(s) {
  const flip = !!s.bad !== !!status.bad; status = s; drawSync();
  const el = $('syncStatus'); if (el) el.textContent = s.text || lastSynced();
  if (flip && idle()) render();
}
// Changes made since the last finished sync. They are already saved on this device.
const waiting = () => all.filter(r => r.updatedAt > (link?.at || 0)).length;
function drawSync() {
  const n = link ? waiting() : 0, bar = $('syncbar'), t = link?.at && new Date(link.at), sameDay = t && t.toDateString() === new Date().toDateString();
  bar.className = status.bad ? 'bad' : n ? 'wait' : '';
  $('syncText').textContent = !link ? 'Saved on this device only' : status.bad ? 'Sync has stopped' : running ? 'Syncing…' : n ? `${plural(n, 'change')} saved here, waiting to sync` : `Synced ${sameDay ? t.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }) : when(link.at)}`;
  $('syncBtn').textContent = !link ? 'Set up sync' : status.bad ? 'Fix' : 'Sync now'; $('syncBtn').disabled = !!running;
}
$('syncBtn').onclick = async () => {
  if (!link || status.bad) return void (location.hash = '#settings');
  await runSync(); if (!status.bad) toast(status.text === 'Waiting for internet.' ? 'No internet right now. Your changes are safe on this device and will sync when you are back online.' : status.text || 'Up to date with your other devices.');
};
let running = null, again = false, retry;
function runSync() {
  clearTimeout(syncTimer); clearTimeout(retry);
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      const began = Date.now(), changed = await locked(async () => {
        link = await db.getMeta('sync') || null; if (!link) { status = { text: '' }; if (idle()) render(); return 0; } // another tab disconnected
        setStatus({ text: 'Syncing…' });
        return sync(link.key, store4sync, github(link));
      });
      if (changed) { await refresh(); if (idle()) render(); }
      if (link) { link.at = began; await db.setMeta({ sync: link }); setStatus({ text: '' }); }
    } catch (e) {
      if (!(e instanceof SyncError)) console.error(e);
      setStatus({ text: e instanceof SyncError ? e.message : 'Sync could not finish on this device. It will try again.', bad: ['token', 'missing', 'key', 'public'].includes(e.code) });
      if (['offline', 'busy', 'server'].includes(e.code)) retry = setTimeout(() => link && !document.hidden && runSync(), 30000);
    } finally { running = null; drawSync(); if (again) { again = false; soon(); } }
  })();
  return running;
}
const lastSynced = () => link?.at ? `Last synced ${new Date(link.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.` : '';
function syncCard() {
  if (!link) return `<section class="card"><h2>Sync your devices</h2><p class="muted">Keep your phone and laptop up to date through your own private GitHub repository. Entries are encrypted before they leave this device. Receipt photos stay on the device where you added them.</p><div class="acts"><button class="primary" data-sync="setup">Set up sync</button><button data-sync="code">I have a setup code</button></div></section>`;
  return `<section class="card ${status.bad ? 'warn' : ''}"><h2>${status.bad ? 'Sync has stopped' : 'Sync is on'}</h2><p id="syncStatus" role="status">${esc(status.text || lastSynced())}</p><p class="muted">Using ${esc(link.repo)}</p>
    <div class="acts"><button class="primary" data-sync="now">Sync now</button><button data-sync="share">Add another device</button><button data-sync="versions">Earlier versions</button><button data-sync="token">Replace access token</button><button class="danger" data-sync="off">Turn off</button></div></section>`;
}
const LINKS = { repo: 'https://github.com/new?name=ledger-data&visibility=private', token: 'https://github.com/settings/personal-access-tokens/new?name=Ledger&description=Ledger+sync&contents=write&expires_in=none' };
const out = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noreferrer">${text}</a>`;
const tokenField = '<label class="field">Access token<input id="syncToken" type="password" autocomplete="off" placeholder="github_pat_…"></label>';
function panel(m, title, body, action) { mode = m; sheet(title, body, action, action && connect); }
const syncActions = {
  now: () => runSync(),
  setup: () => panel('setup', 'Set up sync', `<ol class="steps"><li>${out(LINKS.repo, 'Create a private repository')}<br><small>Keep “Private” selected, then create it. Use it only for Ledger.</small></li><li>${out(LINKS.token, 'Create an access token')}<br><small>Under “Repository access”, choose “Only select repositories” and pick that repository. Check that Contents is set to “Read and write”.</small></li><li>Enter both here.</li></ol><label class="field">Repository<input id="syncRepo" placeholder="your-name/ledger-data" autocapitalize="off" autocomplete="off" spellcheck="false"></label>${tokenField}`, 'Connect'),
  code: () => panel('code', 'Connect this device', '<p class="muted">On the device that already syncs, open Settings, choose “Add another device”, and copy the code.</p><textarea id="syncCode" aria-label="Setup code" placeholder="LG1.…" autocapitalize="off" autocomplete="off" spellcheck="false"></textarea>', 'Connect'),
  token: () => panel('token', 'Replace token', `<p class="muted">${out(LINKS.token, 'Create a new access token')} for ${esc(link.repo)}. Other devices will need a new setup code or the same token.</p>${tokenField}`, 'Save'),
  share: () => panel('share', 'Setup code', `<p>Anyone with this code can read and change your entries. Move it with AirDrop or a password manager, not email or chat.</p><textarea id="syncCode" readonly aria-label="Setup code">${esc(makeCode(link))}</textarea><button type="button" class="primary" data-sync="copy">Copy code</button><p class="muted">Keep a copy in your password manager. If you lose every device, this code brings your entries back.</p>`),
  async copy() { try { await navigator.clipboard.writeText($('syncCode').value); $('error').textContent = ''; document.querySelector('[data-sync=copy]').textContent = 'Copied'; } catch { $('syncCode').select(); $('error').textContent = 'Select the code and copy it.'; } },
  async off() {
    if (!await ask('Turn off sync here?', 'Entries stay on this device, and the encrypted copy stays on GitHub. If this is your only connected device, save the setup code first.', 'Turn off')) return;
    await locked(() => db.setMeta({ sync: null, files: null })); link = null; status = { text: '' }; render();
  },
  async versions() {
    panel('versions', 'Earlier versions', '<p class="muted">Loading…</p>');
    try {
      const seen = new Set(), day = d => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      const list = (await github(link).history()).filter(v => !seen.has(day(v.at)) && seen.add(day(v.at)));
      if (mode === 'versions' && $('sheet').open) panel('versions', 'Earlier versions', list.length ? `<p class="muted">Choose a time to bring back entries that were deleted or edited since. Newer entries are kept.</p><ul class="list versions">${list.map(v => `<li><button type="button" data-act="version" data-ref="${esc(v.ref)}">${esc(day(v.at))}</button></li>`).join('')}</ul>` : '<p class="muted">Nothing has been synced yet.</p>');
    } catch (e) { $('error').textContent = e.message; }
  },
};
async function revert(ref, when) {
  try {
    $('error').textContent = ''; const old = await snapshot(link.key, github(link), ref); await refresh();
    const p = planRevert(all, old);
    if (!p.write.length) return void ($('error').textContent = `Nothing has been deleted or edited since ${when}.`);
    if (!await ask(`Go back to ${when}?`, `${p.restored} deleted entries will return and ${p.reverted} edits will be undone. Entries added since then stay.`, 'Bring back')) return;
    await refresh();
    if (await store(planRevert(all, old).write)) { $('sheet').close(); toast('Entries brought back'); }
  } catch (e) { $('error').textContent = e.message; }
}
async function connect() {
  let next;
  if (mode === 'code') next = readCode($('syncCode').value);
  else {
    const repo = mode === 'token' ? link.repo : readRepo($('syncRepo').value), token = $('syncToken').value.trim();
    if (!repo) throw new SyncError('repo', 'Enter the repository as your-name/repository-name.');
    if (!/^[\x21-\x7e]+$/.test(token)) throw new SyncError('token', 'Paste the access token from GitHub.');
    next = { repo, token, key: mode === 'token' ? link.key : newKey() };
  }
  const api = github(next); await api.check();
  if (mode === 'setup') {
    // If an earlier attempt was cut off part-way, carry on with the same key so its files still open.
    const pending = await db.getMeta('pending');
    if (pending?.repo === next.repo) next.key = pending.key;
    else if ((await api.list()).size) throw new SyncError('used', 'That repository already holds Ledger data. Use “I have a setup code” with the code from your other device.');
    await db.setMeta({ pending: { repo: next.repo, key: next.key } });
  }
  const began = Date.now();
  await locked(async () => {
    const files = mode === 'token' ? await store4sync.files() : {}; let kept = files;
    // Remember the connection only once a full sync has worked.
    await sync(next.key, { ...store4sync, files: async () => kept, setFiles: async f => { kept = f; } }, api);
    next.at = began; await db.setMeta({ sync: next, files: kept, pending: null }); link = next;
  });
  const first = mode === 'setup'; status = { text: '' }; await refresh(); render(); keep();
  if (first) { syncActions.share(); return false; } toast('This device is syncing');
}
addEventListener('online', () => link && runSync());
setInterval(() => { if (link && !document.hidden) runSync(); }, 5 * 60000);


/* ---------- start ---------- */
document.addEventListener('visibilitychange', async () => { if (link) runSync(); if (document.hidden) return; try { await refresh(); if (idle()) render(); } catch (e) { console.error(e); } });
async function offlineBadge() { const ok = 'serviceWorker' in navigator && navigator.serviceWorker.controller && (await caches.keys()).some(k => k.startsWith('ledger-')); $('offline').textContent = ok ? 'Offline Ready' : 'Preparing offline'; $('offline').classList.toggle('ok', !!ok); }
try {
  [done, backup, link] = [await db.getMeta('evaluated') || null, await db.getMeta('backup') || { at: 0 }, await db.getMeta('sync') || null];
  await refresh(); persisted = await navigator.storage?.persisted?.() || false; render(); if (link) runSync();
} catch (e) { console.error(e); $('view').innerHTML = '<div class="empty"><h2>Could not open your data</h2><p>Private browsing can block storage. Open Ledger in a normal window and try again.</p></div>'; $('evaluate').disabled = true; }
if ('serviceWorker' in navigator) {
  const had = navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(console.error); navigator.serviceWorker.ready.then(() => setTimeout(offlineBadge, 300));
  navigator.serviceWorker.addEventListener('controllerchange', () => { offlineBadge(); if (had) toast('Ledger was updated', 'Reload', () => location.reload()); });
}
offlineBadge();
