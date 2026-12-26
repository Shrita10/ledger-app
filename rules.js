// The one evaluation pipeline: Receipts > Cash & Transfers > Bank Statements.
// Pure: it reads records and returns statuses, balances and counted lines. It never edits or deletes anything.
import { dayNo, hash, monthSlug, FIRST_YEAR } from './logic.js';

export const STATUS = { active: 'Counted', matched_receipt: 'Has a receipt', matched_cash_transfer: 'In Cash & Transfers', work_excluded: 'Work expense', auto_dropped_transit: 'Transit fare', user_excluded: 'Excluded by you' };
const START = FIRST_YEAR + '-01-01'; // earlier rows on a January statement stay visible but are not counted
export const MAX_FARE = 2500; // cents
const FARE = /\b(PRESTO|TTC|FARE)\b/, ATM = /\b(ATM|ABM|INSTANT TELLER|CASH ADVANCE)\b|CASH WITHDRAWAL|WITHDRAWAL.*(MACHINE|BRANCH)/, ETR = /E-?\s?TRANSFER|E-?TRF|\bETFR\b|INTERAC E/;
export const WORK = /\b(UBER|LYFT|PARKING|PARK|IMPARK|INDIGO PARK|GREEN P|RESTAURANT|CAFE|COFFEE|STARBUCKS|TIM HORTONS|MEAL)/i;
const up = s => String(s).toUpperCase();
export const isFare = r => r.flow === 'out' && r.amount > 0 && r.amount <= MAX_FARE && FARE.test(up(r.merchant));

/* ---------- merchant names ---------- */
const NOISE = new Set('THE INC LTD CO CORP CANADA CA ON QC BC AB TORONTO MISSISSAUGA STORE POS PURCHASE RETAIL VISA DEBIT INTERAC MASTERCARD PAYPAL SQ TST WWW COM ST AVE AND OF'.split(' '));
const wordCache = new Map(), remember = (s, w) => { if (wordCache.size > 20000) wordCache.clear(); wordCache.set(s, w); return w; };
export const words = s => wordCache.get(s) || remember(s, up(s).normalize('NFD').replace(/[\u0300-\u036f'’.\-]/g, '').replace(/[^A-Z]+/g, ' ').split(' ').filter(w => w.length > 1 && !NOISE.has(w)));
const near = (a, b) => {
  if (a === b) return true;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (s.length >= 4 && l.startsWith(s)) return true;
  if (s.length < 5 || l.length - s.length > 1) return false;
  let i = 0; while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i + 1) === l.slice(i + 1) || s.slice(i) === l.slice(i + 1);
};
export function similar(a, b) {
  const x = words(a), y = words(b); if (!x.length || !y.length) return 0;
  const p = x.join(''), q = y.join(''), [s, l] = p.length < q.length ? [p, q] : [q, p];
  if (s.length >= 3 && l.startsWith(s) || s.length >= 5 && l.includes(s)) return 1;
  const [few, many] = x.length < y.length ? [x, y] : [y, x];
  return few.filter(w => many.some(v => near(w, v))).length / few.length;
}
const RULES = [[/PRESTO|\bTTC\b/, 'Transit'], [/UBER\W*EATS|DOORDASH|SKIP ?THE ?DISHES|RESTAURANT|PIZZA|SUSHI|CAFE|COFFEE|STARBUCKS|TIM HORTONS|MCDONALD|SUBWAY|A&W|BURGER/, 'Takeout & Dining'], [/UBER|LYFT|AIR CANADA|WESTJET|PORTER AIR|FLAIR|AIRLINE|VIA RAIL|AMTRAK|AIRBNB|HOTEL|EXPEDIA|BOOKING\.COM/, 'Travel'], [/LOBLAWS|NO ?FRILLS|METRO\b|SOBEYS|FARM ?BOY|FRESHCO|WAL-?MART|COSTCO|LONGO|T&T|GROCER|SUPERSTORE|FOOD BASICS/, 'Groceries'], [/MORTGAGE|MTG/, 'Mortgage'], [/CONDO|MAINTENANCE FEE/, 'Condo Fees'], [/PROPERTY TAX|TAX.*CITY OF|CITY OF.*TAX/, 'Property Tax'], [/\bBELL\b|ROGERS|TELUS|FIDO|KOODO|PUBLIC MOBILE|FREEDOM MOBILE|INTERNET BILL/, 'Phone & Internet'], [/NETFLIX|SPOTIFY|GOOGLE|APPLE\.COM|ICLOUD|DISNEY|PRIME VIDEO|OPENAI|CLAUDE/, 'Subscriptions'], [/HYDRO|ENBRIDGE|UTILIT/, 'Utilities'], [/INSURANCE/, 'Insurance'], [/HOME DEPOT|RONA|LOWE'?S|CANADIAN TIRE|PLUMB/, 'Home Renovation and Repairs'], [/IKEA|DOLLARAMA/, 'Household'], [/GYM|FITNESS|SHOPPERS|PHARMA|DENT|CLINIC/, 'Health & Fitness'], [/AMAZON|WINNERS|BEST BUY|H&M|ZARA|UNIQLO/, 'Shopping'], [/CINEPLEX|TICKETMASTER|STEAM/, 'Entertainment'], [/INTEREST CHARGE|SERVICE CHARGE|MONTHLY FEE|ANNUAL FEE|OVERDRAFT|\bNSF\b/, 'Fees & Interest'], [/PAYROLL|SALARY/, 'Salary'], [/INTEREST|DIVIDEND/, 'Interest & Dividends']];
export const guessCat = m => RULES.find(([re]) => re.test(up(m)))?.[1] || 'Uncategorized';
// First guess for an imported row. Card payments and moves between accounts are transfers, not spending.
export function guessType(row, cardType, people = []) {
  const m = up(row.merchant);
  if (cardType === 'credit') return row.flow === 'out' ? 'Expense' : /PAYMENT|THANK YOU|PAIEMENT|MERCI/.test(m) ? 'Transfer (Internal)' : 'Credit/Refund';
  if (people.some(p => p.work && similar(p.name, m) === 1) && row.flow === 'in') return 'Reimbursement';
  if (/(VISA|MASTERCARD|\bMC\b|AMEX|CREDIT CARD|SCOTIA|CIBC).*(PAYMENT|PYMT|PMT|BILL PAY)|(PAYMENT|PYMT|PMT|BILL PAY).*(VISA|MASTERCARD|\bMC\b|AMEX|CREDIT CARD|SCOTIA)|INTERNET TRANSFER|TRANSFER (TO|FROM) (SAVINGS|CHEQUING|TFSA|RRSP|FHSA)|TFSA|RRSP|FHSA/.test(m)) return 'Transfer (Internal)';
  if (ETR.test(m) && people.some(p => !p.me && !p.work && words(m).includes(words(p.name)[0]))) return 'Transfer (Internal)';
  return row.flow === 'out' ? 'Expense' : /REFUND|REVERSAL|RETURN/.test(m) ? 'Credit/Refund' : 'Income';
}

/* ---------- evaluation ---------- */
// One-to-one matching, closest pairs first, in an order that is the same on every device.
// Every rule needs amounts within 5 cents, so only those pairs are compared: 10 years of rows stays quick.
const amt = r => r.total ?? r.amount;
function pair(left, right, cost) {
  const all = [], L = new Map(), R = new Map(), byAmount = new Map();
  for (const b of right) { const k = amt(b); byAmount.has(k) ? byAmount.get(k).push(b) : byAmount.set(k, [b]); }
  for (const a of left) for (let k = amt(a) - 5; k <= amt(a) + 5; k++) for (const b of byAmount.get(k) || []) { const c = cost(a, b); if (c !== null) all.push([c, a, b]); }
  all.sort((x, y) => x[0] - y[0] || (x[1].id < y[1].id ? -1 : x[1].id > y[1].id ? 1 : x[2].id < y[2].id ? -1 : 1));
  for (const [, a, b] of all) if (!L.has(a.id) && !R.has(b.id)) { L.set(a.id, b); R.set(b.id, a); }
  return { L, R };
}
const loanFlow = { borrowed_from: 'in', repaid_by: 'in', lent_to: 'out', repaid_to: 'out' };
const loanSign = { borrowed_from: 1, repaid_by: 1, lent_to: -1, repaid_to: -1 }; // positive: I owe them
const lag = (row, d) => Math.min(...[row.date, row.posting_date].map(x => dayNo(x) - dayNo(d)).map(n => n < 0 ? 99 : n));
export const fingerprint = records => hash(records.filter(r => r.kind !== 'snapshot').map(r => r.id + r.updatedAt).sort().join());

export function evaluate(records) {
  const live = records.filter(r => !r.deleted), of = k => live.filter(r => r.kind === k);
  const receipts = of('receipt'), cash = of('cash'), rows = of('row'), settles = of('settle'), people = of('person'), bills = of('bill'), batches = of('batch');
  const byId = new Map(live.map(r => [r.id, r])), status = new Map(), warnings = [];
  const set = (id, s, by) => status.set(id, { status: s, ...(by && { by }) });
  const friends = people.filter(p => !p.me && !p.work);
  const settleRow = new Map(settles.filter(s => s.row).map(s => [s.row, s]));

  // 1. Your own decisions, then transit fares.
  const open = [];
  for (const r of rows) {
    if (r.override === 'excluded') set(r.id, 'user_excluded');
    else if (r.override === 'active' || settleRow.has(r.id)) set(r.id, 'active');
    else if (!r.owedBy && isFare(r)) set(r.id, 'auto_dropped_transit');
    else open.push(r);
  }
  // 2. Receipts hide their bank copy. Cards often post late, so up to 4 days is allowed for an exact amount.
  const wants = r => r.type === 'Credit/Refund' ? 'in' : 'out', carded = receipts.filter(r => !r.cashId);
  const forced = open.filter(r => r.matchTo && byId.get(r.matchTo)?.kind === 'receipt'), taken = new Set(forced.map(r => r.matchTo));
  const byReceipt = pair(open.filter(r => !forced.includes(r)), carded.filter(r => !taken.has(r.id)), (b, r) => {
    const diff = Math.abs(b.amount - r.total), days = lag(b, r.date);
    if (b.flow !== wants(r) || days > 4 || (days && diff) || similar(b.merchant, r.merchant) < .5) return null;
    return days * 10 + diff;
  }).L;
  for (const r of forced) byReceipt.set(r.id, byId.get(r.matchTo));
  for (const [id, r] of byReceipt) set(id, 'matched_receipt', r.id);
  // A receipt also outranks a cash or e-Transfer entry for the same purchase.
  const cashReceipt = pair(cash.filter(c => ['cash', 'etransfer'].includes(c.sub) && c.type === 'Expense' && !c.splits.length), receipts, (c, r) =>
    c.date === r.date && r.type === 'Expense' && Math.abs(c.amount - r.total) <= 5 && similar(c.note, r.merchant) >= .5 ? Math.abs(c.amount - r.total) : null).L;
  for (const [id, r] of cashReceipt) set(id, 'matched_receipt', r.id);

  // 3. Cash & Transfers hide their bank copy.
  const left = open.filter(r => !status.has(r.id));
  const names = b => friends.filter(p => words(b.merchant).includes(words(p.name)[0])).map(p => p.id);
  const byCash = pair(left, [...cash, ...settles.filter(s => !s.row)], (b, c) => {
    if (b.amount !== c.amount) return null;
    const days = lag(b, c.date); if (days > 4) return null;
    const m = up(b.merchant);
    if (c.kind === 'settle') return b.flow === 'in' && b.type !== 'Income' ? days : null;
    if (c.sub === 'atm') return b.flow === 'out' && ATM.test(m) ? days : null;
    if (c.sub === 'cash' || (c.sub === 'loan' && c.via === 'cash') || !ETR.test(m)) return null;
    if (b.flow !== (c.sub === 'loan' ? loanFlow[c.direction] : ['Income', 'Credit/Refund', 'Reimbursement'].includes(c.type) ? 'in' : 'out')) return null;
    const named = names(b); if (named.length && c.person && !named.includes(c.person)) return null;
    return days * 10 + (named.length ? 0 : 5);
  }).L;
  for (const [id, c] of byCash) set(id, 'matched_cash_transfer', c.id);
  for (const r of open) if (!status.has(r.id)) set(r.id, 'active');

  // 4. Expenses someone else covers. If a receipt and its bank copy are both tagged, it counts once.
  const owed = new Map();
  for (const r of receipts) if (r.owedBy) owed.set(r.id, r.owedBy);
  for (const r of rows) {
    if (!r.owedBy || r.override === 'excluded') continue;
    const s = status.get(r.id);
    if (s.status === 'matched_receipt') { if (!owed.has(s.by)) owed.set(s.by, r.owedBy); }
    else if (s.status !== 'matched_cash_transfer') { owed.set(r.id, r.owedBy); if (r.owedBy === 'work') set(r.id, 'work_excluded'); }
  }
  for (const r of receipts) if (!status.has(r.id)) set(r.id, owed.get(r.id) === 'work' ? 'work_excluded' : 'active');
  for (const c of cash) if (!status.has(c.id)) set(c.id, 'active');

  // 5. Balances.
  const balances = Object.fromEntries(friends.map(p => [p.id, 0])), add = (p, n) => { if (p in balances) balances[p] += n; };
  for (const c of cash) if (c.sub === 'loan') add(c.person, loanSign[c.direction] * c.amount);
  for (const [id, who] of owed) if (who !== 'work') { const r = byId.get(id); add(who, (r.type === 'Credit/Refund' ? 1 : -1) * amt(r)); }
  const work = workItems(batches, settles, [...owed].filter(o => o[1] === 'work').map(o => byId.get(o[0])));

  // 6. Lines that count.
  const lines = [], billNames = new Map(), billFor = (name, cat) => {
    const k = name + '|' + cat;
    if (!billNames.has(k)) billNames.set(k, bills.find(b => similar(b.match, name) === 1 || b.match === cat)?.name || (['Mortgage', 'Condo Fees', 'Property Tax'].includes(cat) ? cat : ''));
    return billNames.get(k);
  };
  const line = (r, src, name, amount, cat, type) => { if (amount && r.date >= START) lines.push({ id: r.id, src, date: r.date, name, amount, cat, type, bill: type === 'Expense' ? billFor(name, cat) : '' }); };
  const fromCash = {};
  for (const r of receipts) {
    if (r.cashId) fromCash[r.cashId] = (fromCash[r.cashId] || 0) + r.total;
    const sum = r.items.reduce((t, i) => t + i.amount, 0);
    if (r.items.length && Math.abs(sum - r.total) > 5) warnings.push({ id: r.id, tab: 'receipts', date: r.date, text: `${r.code}: items add up to ${(sum / 100).toFixed(2)}, but the total is ${(r.total / 100).toFixed(2)}` });
    if (owed.has(r.id)) continue;
    for (const i of r.items) line(r, 'receipt', r.merchant + (r.items.length > 1 ? ': ' + i.name : ''), i.amount, i.cat, r.type);
    line(r, 'receipt', r.merchant + (r.items.length ? ': not itemized' : ''), r.total - sum, 'Uncategorized', r.type);
  }
  for (const c of cash) {
    if (c.sub === 'loan' || status.get(c.id).status !== 'active') continue;
    for (const s of c.splits) line(c, 'cash', s.name || c.note, s.amount, s.cat, c.type);
    const rest = c.amount - c.splits.reduce((t, s) => t + s.amount, 0) - (fromCash[c.id] || 0);
    if (rest < 0) warnings.push({ id: c.id, tab: 'cash', date: c.date, text: `Splits and receipts use more than this ${(c.amount / 100).toFixed(2)} withdrawal` });
    else line(c, 'cash', c.note || (c.sub === 'atm' ? 'Cash withdrawal' : 'Transfer'), rest, c.cat, c.type);
  }
  const used = new Set([...byReceipt.values()].map(x => x.id)), spare = new Map();
  for (const x of carded) if (!used.has(x.id)) spare.has(x.total) ? spare.get(x.total).push(x) : spare.set(x.total, [x]);
  for (const r of rows) {
    if (status.get(r.id).status !== 'active' || owed.has(r.id)) continue;
    line(r, 'bank', r.merchant, r.amount, r.cat, settleRow.has(r.id) ? 'Reimbursement' : r.type);
    if (r.override || settleRow.has(r.id) || r.type !== 'Expense') continue;
    const twin = (spare.get(r.amount) || []).find(x => wants(x) === r.flow && lag(r, x.date) <= 4);
    if (twin) warnings.push({ id: r.id, tab: 'statements', date: r.statement_month + '-01', stmt: r.stmt, twin: twin.id, text: `${r.merchant} may be the same purchase as receipt ${twin.code}` });
    else if (ATM.test(up(r.merchant))) warnings.push({ id: r.id, tab: 'statements', date: r.statement_month + '-01', stmt: r.stmt, text: `${r.merchant} (${(r.amount / 100).toFixed(2)}) has no entry in Cash & Transfers` });
  }
  const counts = { receipts: receipts.length, cash: cash.length, rows: rows.length }; for (const r of rows) { const s = status.get(r.id).status; counts[s] = (counts[s] || 0) + 1; }
  return { status, lines, balances, work, warnings, counts };
}

// Every work expense once: report items, plus tagged expenses no report covers yet.
export function workItems(batches, settles, tagged) {
  const paid = new Set(settles.flatMap(s => s.keys)), items = [];
  for (const b of batches) for (const i of b.items) items.push({ id: `${b.id}/${i.id}`, key: `${b.id}/${i.id}`, batch: b.id, date: i.date, name: i.name, amount: i.amount, state: i.status, lump: !!i.lump, month: b.date.slice(0, 7) });
  const m = pair(tagged, items.filter(i => !i.lump), (t, i) => Math.abs((t.total ?? t.amount) - i.amount) <= 5 && Math.abs(dayNo(t.date) - dayNo(i.date)) <= 7 ? Math.abs(dayNo(t.date) - dayNo(i.date)) - similar(t.merchant, i.name) : null);
  for (const t of tagged) {
    const key = 'x/' + t.id, hit = m.L.get(t.id);
    if (hit) { if (paid.has(key)) paid.add(hit.key); continue; }
    if (items.some(i => i.lump && i.month === t.date.slice(0, 7))) continue;
    items.push({ id: key, key, date: t.date, name: t.merchant, amount: t.type === 'Credit/Refund' ? -(t.total ?? t.amount) : t.total ?? t.amount, state: 'Unfiled', month: t.date.slice(0, 7) });
  }
  for (const i of items) if (paid.has(i.key)) i.state = 'Paid Back';
  items.sort((a, b) => a.month.localeCompare(b.month) || a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  return { items, owed: items.reduce((t, i) => t + (i.state === 'Paid Back' ? 0 : i.amount), 0) };
}
// Oldest unpaid first, stopping at the first one the deposit cannot cover.
export function suggestSettlement(items, amount) {
  const keys = []; let left = amount;
  for (const i of items.filter(i => i.state !== 'Paid Back')) { if (i.amount > left) break; keys.push(i.key); left -= i.amount; }
  return { keys, left };
}

/* ---------- analysis ---------- */
const iso = n => new Date(n * 864e5).toISOString().slice(0, 10);
export function period(view, date, step = 0) {
  if (view === 'week') { const d = dayNo(date), mon = d - ((new Date(d * 864e5).getUTCDay() + 6) % 7) + step * 7; return { from: iso(mon), to: iso(mon + 6) }; }
  const y = +date.slice(0, 4), m = +date.slice(5, 7) - 1;
  const [a, b] = view === 'year' ? [Date.UTC(y + step, 0, 1), Date.UTC(y + step + 1, 0, 0)] : [Date.UTC(y, m + step, 1), Date.UTC(y, m + step + 1, 0)];
  return { from: iso(a / 864e5), to: iso(b / 864e5) };
}
export function summarize(lines, { from, to }) {
  const inside = lines.filter(l => l.date >= from && l.date <= to), out = { income: 0, spent: 0, bills: 0, variable: 0, billGroups: {}, catGroups: {}, lines: inside };
  for (const l of inside) {
    if (l.type === 'Income') { out.income += l.amount; continue; }
    if (l.type !== 'Expense' && l.type !== 'Credit/Refund') continue;
    const n = l.type === 'Expense' ? l.amount : -l.amount, g = l.bill ? out.billGroups : out.catGroups, k = l.bill || l.cat;
    out.spent += n; out[l.bill ? 'bills' : 'variable'] += n; (g[k] ??= { total: 0, lines: [] }).total += n; g[k].lines.push(l);
  }
  return out;
}

/* ---------- receipt ids: jan_2027_17_01 ---------- */
export function receiptCode(date, receipts) {
  const head = `${monthSlug(date.slice(0, 7))}_${date.slice(8)}_`;
  const top = Math.max(0, ...receipts.filter(r => r.code.startsWith(head)).map(r => +r.code.slice(head.length) || 0));
  return head + String(top + 1).padStart(2, '0');
}
// Two devices can both create receipt 01 while offline. The later one gets the next number.
export function fixCodes(receipts) {
  const seen = new Set(), all = receipts.map(r => ({ ...r })), changed = [];
  for (const r of [...all].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))) {
    if (r.deleted) continue;
    if (seen.has(r.code)) { r.code = receiptCode(r.date, all); changed.push(r); }
    seen.add(r.code);
  }
  return changed;
}
