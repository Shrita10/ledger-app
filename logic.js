// Money, dates, record checks and merge rules. Amounts are whole cents, never floats.
export const TYPES = ['Income', 'Expense', 'Transfer (Internal)', 'Credit/Refund', 'Reimbursement'];
export const CATS = ['Groceries', 'Takeout & Dining', 'Travel', 'Transit', 'Mortgage', 'Condo Fees', 'Property Tax', 'Phone & Internet', 'Subscriptions', 'Utilities', 'Insurance', 'Home Renovation and Repairs', 'Household', 'Health & Fitness', 'Shopping', 'Personal Care', 'Entertainment', 'Gifts & Donations', 'Education', 'Fees & Interest', 'Work', 'Salary', 'Interest & Dividends', 'Other', 'Uncategorized'];
export const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const FIRST_YEAR = 2027;

export function parseAmount(text) {
  let s = String(text).trim().replace(/[\s$]/g, '');
  if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  s = s.replace(/,/g, '');
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  const n = Number(whole || 0) * 100 + Number(frac.padEnd(2, '0'));
  return n > 0 && n <= 1e13 ? n : null;
}
// Also reads (12.00), 12.00-, -12.00 and 12.00 CR. Returns null when it is not an amount.
export function parseSigned(text) {
  const s = String(text ?? '').trim(); if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^\$?\s*[-−]/.test(s) || /[-−]$/.test(s) || /CR$/i.test(s);
  const n = parseAmount(s.replace(/[()\-−]|CR$/gi, ''));
  return n === null ? (/^[$\s]*0*(\.0+)?$/.test(s) && /\d/.test(s) ? 0 : null) : neg ? -n : n;
}
export function validDate(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === d;
}
export const dayNo = d => Date.parse(d + 'T00:00:00Z') / 864e5;
export const slug = s => String(s).trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
export const monthSlug = ym => `${MON[+ym.slice(5) - 1]}_${ym.slice(0, 4)}`;
export function hash(s) { // 53-bit, for stable ids and change detection only
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/* ---------- records ---------- */
const str = v => typeof v === 'string', cents = v => Number.isSafeInteger(v) && v >= 0, month = v => /^\d{4}-\d{2}$/.test(v);
const parts = v => Array.isArray(v) && v.every(i => i && str(i.id) && str(i.name) && Number.isSafeInteger(i.amount) && str(i.cat));
const KINDS = { // what each kind of record must hold to be accepted from a file or from sync
  receipt: r => validDate(r.date) && str(r.code) && str(r.merchant) && cents(r.total) && TYPES.includes(r.type) && parts(r.items),
  cash: r => validDate(r.date) && ['atm', 'cash', 'etransfer', 'loan'].includes(r.sub) && cents(r.amount) && TYPES.includes(r.type) && str(r.cat) && str(r.note) && parts(r.splits) && (r.sub !== 'loan' || (str(r.person) && ['borrowed_from', 'lent_to', 'repaid_to', 'repaid_by'].includes(r.direction))),
  batch: r => validDate(r.date) && str(r.name) && Array.isArray(r.items) && r.items.every(i => i && str(i.id) && str(i.name) && validDate(i.date) && cents(i.amount) && str(i.status)),
  settle: r => validDate(r.date) && cents(r.amount) && Array.isArray(r.keys) && r.keys.every(str),
  statement: r => validDate(r.date) && month(r.month) && str(r.card) && str(r.label),
  row: r => validDate(r.date) && validDate(r.posting_date) && month(r.statement_month) && str(r.stmt) && str(r.merchant) && cents(r.amount) && ['in', 'out'].includes(r.flow) && TYPES.includes(r.type) && str(r.cat),
  snapshot: r => validDate(r.date) && cents(r.at) && r.counts && r.balances && typeof r.counts === 'object' && typeof r.balances === 'object',
  person: r => str(r.name), card: r => str(r.name) && ['debit', 'credit'].includes(r.type), bill: r => str(r.name) && str(r.match), category: r => str(r.name),
};
const UNDATED = ['person', 'card', 'bill', 'category'];
export const shardOf = r => UNDATED.includes(r.kind) ? 'base' : r.date.slice(0, 7);

export function readBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('This file is not a Ledger backup, or it is damaged.'); }
  if (b?.app !== 'ledger-2027' || !Array.isArray(b.records)) throw new Error('This file is not a Ledger backup.');
  if (b.version !== 1) throw new Error('This backup was made by a newer version of Ledger.');
  const ids = new Set();
  b.records.forEach((r, i) => {
    const ok = r && str(r.id) && r.id && !ids.has(r.id) && Number.isSafeInteger(r.updatedAt) && r.updatedAt >= 0 && typeof r.deleted === 'boolean' && Object.hasOwn(KINDS, r.kind) && KINDS[r.kind](r);
    if (!ok) throw new Error(`Record ${i + 1} in this backup is damaged, so nothing was restored.`);
    ids.add(r.id);
  });
  const photos = Object.entries(b.photos || {}).filter(([k, v]) => ids.has(k) && str(v) && /^data:image\/jpeg;base64,[\w+/=]+$/.test(v));
  return { records: b.records, photos: Object.fromEntries(photos) };
}
// The latest edit of each record wins. Deletions are kept as records so they carry across too.
export function planMerge(local, incoming) {
  const mine = new Map(local.map(e => [e.id, e])), plan = { write: [], added: 0, updated: 0, removed: 0, same: 0 };
  for (const e of incoming) {
    const old = mine.get(e.id);
    if (old && old.updatedAt >= e.updatedAt) { plan.same++; continue; }
    plan.write.push(e);
    if (e.deleted) { if (old && !old.deleted) plan.removed++; }
    else if (!old || old.deleted) plan.added++;
    else plan.updated++;
  }
  return plan;
}
export function latest(records) {
  const by = new Map();
  for (const e of records) if (!(by.get(e.id)?.updatedAt >= e.updatedAt)) by.set(e.id, e);
  return [...by.values()];
}
