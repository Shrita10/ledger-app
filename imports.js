// Turns statements (PDF, CSV, XLSX), expense reports and receipt text into rows. Everything happens on the device.
import { MON, parseSigned, validDate, hash } from './logic.js';

/* ---------- PDF ---------- */
export async function pdfLines(buffer, pdfjs) {
  let doc;
  try { doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise; }
  catch (e) { throw new Error(e?.name === 'PasswordException' ? 'This PDF has a password. Save a copy without one, then upload that.' : 'This PDF could not be read. It may be damaged.'); }
  const lines = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const { items } = await (await doc.getPage(n)).getTextContent(), rows = [];
    for (const i of items) {
      if (!i.str?.trim()) continue;
      const x = i.transform[4], y = i.transform[5]; let r = rows.find(r => Math.abs(r.y - y) < 3);
      if (!r) rows.push(r = { y, cells: [] });
      r.cells.push({ x, end: x + i.width, s: i.str.trim() });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) { r.cells.sort((a, b) => a.x - b.x); lines.push({ cells: r.cells, text: r.cells.map(c => c.s).join(' ').replace(/\s+/g, ' ') }); }
  }
  if (!lines.length) throw new Error('This PDF is a scan with no readable text. Download the statement as a PDF or CSV from your bank instead.');
  return lines;
}

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, '0');
const M = `(?:${MON.join('|')})[a-z]*\\.?`;
const DATE = new RegExp(`^(?:(${M})\\s*(\\d{1,2})(?:,?\\s+(20\\d\\d))?|(\\d{1,2})[\\s-](${M})(?:[\\s-](20\\d\\d))?|(20\\d\\d)[-/](\\d{1,2})[-/](\\d{1,2})|(\\d{1,2})/(\\d{1,2})/(20\\d\\d))(?=\\s|$)`, 'i');
function takeDate(text, month) {
  const m = text.match(DATE); if (!m) return null;
  let y, mo, d;
  if (m[7]) [y, mo, d] = [m[7], m[8], m[9]];
  else if (m[12]) [y, mo, d] = +m[10] > 12 ? [m[12], m[11], m[10]] : [m[12], m[10], m[11]];
  else { mo = MON.indexOf((m[1] || m[5]).slice(0, 3).toLowerCase()) + 1; d = m[2] || m[4]; y = m[3] || m[6]; }
  if (!y) { // statements leave the year out; a January statement can hold December rows
    const sy = +month.slice(0, 4), sm = +month.slice(5); y = mo - sm > 6 ? sy - 1 : sm - mo > 6 ? sy + 1 : sy;
  }
  const date = `${y}-${pad(mo)}-${pad(d)}`;
  return validDate(date) ? { date, rest: text.slice(m[0].length).trim() } : null;
}
export function anyDate(v, month = '2027-01') {
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(v)) { const n = Number(v); return n > 30000 && n < 80000 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 864e5).toISOString().slice(0, 10) : null; }
  return takeDate(String(v).trim(), month)?.date || null;
}

/* ---------- statements ---------- */
const TAIL = /(?:^|\s)((?:[-−]\s?)?\(?\$?\s?\d[\d,]*\.\d{2}\)?(?:\s?(?:CR|[-−])(?=\s|$))?)$/i;
const BANK_CATS = /\s+(Personal and Household Expenses|Professional and Financial Services|Retail and Grocery|Transportation|Hotel, Entertainment and Recreation|Home and Office Improvement|Health and Education|Restaurants|Foreign Currency Transactions)$/i;
const IN_WORDS = /DEPOSIT|PAYROLL|CREDIT MEMO|REFUND|INTEREST PAID|E-TRANSFER.*(RECEIVED|DEPOSIT)|DIRECT DEP/i;
export function parseStatement(lines, { type, month }) {
  const rows = [], skipped = []; let cols = null, last = null, bal = null, opening = null, closing = null, fresh = null;
  for (const line of lines) {
    const cell = re => line.cells?.find(c => re.test(c.s));
    if (cell(/withdrawal|debit/i) && cell(/deposit|credit/i) && !TAIL.test(line.text)) { cols = { out: cell(/withdrawal|debit/i).end, in: cell(/deposit|credit/i).end }; fresh = null; continue; }
    let text = line.text.replace(/^\d{3}\s+(?=[A-Za-z]{3})/, ''); const amounts = [];
    for (let m; (m = text.match(TAIL)) && amounts.length < 3;) { amounts.unshift(m[1]); text = text.slice(0, m.index).trim(); }
    if (/opening balance|balance forward|closing balance/i.test(text)) {
      if (amounts.length) { const v = parseSigned(amounts.at(-1)); if (/closing/i.test(text)) closing ??= v; else if (opening === null) { opening = v; bal = v; } }
      last = takeDate(text, month)?.date || last; fresh = null; continue;
    }
    const d1 = takeDate(text, month), d2 = d1 && takeDate(d1.rest, month);
    let desc = (d2 || d1)?.rest ?? text;
    if (!amounts.length) { // a second line of the description, as chequing statements print it
      if (d1) { last = d1.date; fresh = null; if (type === 'debit' && /[a-z]{3}/i.test(desc) && desc.length < 60) fresh = { pending: desc }; }
      else if (fresh && !fresh.pending && fresh.extra < 2 && desc.length < 60 && /[a-z]{2}/i.test(desc) && !/\bpage\b|balance|statement|account|continued|transaction/i.test(desc)) { fresh.row.merchant += ' ' + desc; fresh.extra++; }
      continue;
    }
    if (!d1 && !(type === 'debit' && last && rows.length + (fresh ? 1 : 0))) { fresh = null; continue; }
    if (!d1 && /total|balance|minimum|limit|interest rate/i.test(desc)) { fresh = null; continue; }
    if (fresh?.pending) { desc = fresh.pending + ' ' + desc; }
    desc = desc.replace(BANK_CATS, '').replace(/^[^\w]+/, '').trim(); fresh = null;
    if (!/[a-z]{2}/i.test(desc)) { if (d1 && !/20\d\d/.test(line.text)) skipped.push(line.text); continue; }
    const date = d1?.date || last; last = date;
    let raw, flow;
    if (type === 'credit') { raw = parseSigned(amounts.at(-1)); flow = raw < 0 || /PAYMENT.*THANK|THANK YOU/i.test(desc) ? 'in' : 'out'; }
    else {
      const next = amounts.length > 1 ? parseSigned(amounts.at(-1)) : null; raw = parseSigned(amounts.length > 1 ? amounts.at(-2) : amounts[0]);
      const n = Math.abs(raw), at = line.cells?.filter(c => TAIL.test(' ' + c.s))[0]?.end;
      if (bal !== null && next !== null && bal - n === next) flow = 'out';
      else if (bal !== null && next !== null && bal + n === next) flow = 'in';
      else if (raw < 0) flow = 'out';
      else if (cols && at) flow = Math.abs(at - cols.out) <= Math.abs(at - cols.in) ? 'out' : 'in';
      else flow = IN_WORDS.test(desc) ? 'in' : 'out';
      bal = next ?? (bal === null ? null : bal + (flow === 'in' ? n : -n));
    }
    if (!raw) { if (raw === null) skipped.push(line.text); continue; }
    const row = { date, posting_date: d2?.date || date, merchant: desc, amount: Math.abs(raw), flow };
    rows.push(row); if (type === 'debit') fresh = { row, extra: 0 };
  }
  return { rows, skipped, balanced: balanceCheck(rows, opening, closing) };
}
const balanceCheck = (rows, a, b) => a === null || b === null ? null : a + rows.reduce((t, r) => t + (r.flow === 'in' ? r.amount : -r.amount), 0) === b;

/* ---------- CSV and XLSX ---------- */
export function readCsv(text) {
  const out = [[]]; let cell = '', q = false; text = text.replace(/^\ufeff/, '');
  const sep = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (c === '"') q = true; else if (c === sep) { out.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { out.at(-1).push(cell); cell = ''; out.push([]); } else if (c !== '\r') cell += c;
  }
  out.at(-1).push(cell); return out.map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}
async function unzip(buffer) {
  const v = new DataView(buffer), files = {}; let e = buffer.byteLength - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('This spreadsheet could not be read. Save it as .xlsx or .csv and try again.');
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n--;) {
    const how = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, p + 46, nl)), start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    files[name] = async () => { const b = new Blob([new Uint8Array(buffer, start, size)]); return how ? new Response(b.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : b.text(); };
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return files;
}
const unxml = s => s.replace(/<[^>]*>/g, '').replace(/&#(x?)([\da-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
export async function readXlsx(buffer) {
  const f = await unzip(buffer), sheet = Object.keys(f).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  if (!sheet) throw new Error('This spreadsheet has no readable sheet.');
  const text = x => [...x.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => unxml(m[1])).join('');
  const shared = f['xl/sharedStrings.xml'] ? [...(await f['xl/sharedStrings.xml']()).matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => text(m[1])) : [];
  const out = [];
  for (const r of (await f[sheet]()).matchAll(/<(?:\w+:)?row[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const row = [];
    for (const c of r[1].matchAll(/<(?:\w+:)?c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = c[1].match(/r="([A-Z]+)/)?.[1], t = c[1].match(/t="(\w+)"/)?.[1], val = unxml(c[2]?.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] || '');
      const i = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      row[i] = t === 's' ? shared[+val] ?? '' : t === 'inlineStr' ? text(c[2] || '') : val;
    }
    out.push(Array.from(row, v => (v ?? '').trim()));
  }
  return out.filter(r => r.some(Boolean));
}
// Spreadsheet numbers arrive like 24.25, 24.2 or 66.780000000000001.
const num = s => /^-?\d+\.\d{3,}$/.test(s) || /^-?[\d.]+e-?\d+$/i.test(s) ? Math.round(Number(s) * 100) : parseSigned(s);
const find = (head, re, not) => head.findIndex(h => re.test(h) && !(not && not.test(h)));

export function tableStatement(table, { type, month }) {
  const h = table.findIndex(r => r.some(c => /date/i.test(c)) && r.some(c => /amount|debit|credit|withdraw|deposit/i.test(c)));
  const head = h < 0 ? [] : table[h], skipped = [], raw = []; let c;
  if (h < 0) c = { date: 0, desc: 1, out: 2, in: 3, amt: -1, post: -1 }; // how CIBC exports: date, description, debit, credit
  else c = { date: find(head, /trans.*date|^date/i) < 0 ? find(head, /date/i) : find(head, /trans.*date|^date/i), post: find(head, /post/i), desc: find(head, /desc|merchant|detail|payee|name/i), out: find(head, /debit|withdraw/i), in: find(head, /credit|deposit/i, /card/i), amt: find(head, /amount/i) };
  for (const r of table.slice(h + 1)) {
    const date = anyDate(r[c.date] ?? '', month), out = c.out >= 0 ? num(r[c.out] ?? '') : null, inn = c.in >= 0 ? num(r[c.in] ?? '') : null, amt = c.amt >= 0 ? num(r[c.amt] ?? '') : null;
    const merchant = r[c.desc] || '', n = out || (inn ? -inn : 0) || amt;
    if (!date || !n || !merchant) { if (date && merchant) skipped.push(r.join(', ')); continue; }
    raw.push({ date, posting_date: anyDate(r[c.post] ?? '', month) || date, merchant, n, signed: !out && !inn });
  }
  // With one signed column, card exports disagree on the sign, so the usual direction is taken as purchases.
  const s = raw.filter(r => r.signed), flip = type === 'debit' ? true : s.filter(r => r.n < 0).length > s.length / 2;
  return { rows: raw.map(({ n, signed, ...r }) => ({ ...r, amount: Math.abs(n), flow: (signed && flip ? -n : n) > 0 ? 'out' : 'in' })), skipped, balanced: null };
}
// Stable ids: importing the same statement again, even on another device, never makes a second copy.
export function rowIds(rows, card) {
  const n = {};
  return rows.map(r => { const k = [card, r.date, r.flow, r.amount, r.merchant.toUpperCase().replace(/\W+/g, ' ').trim()].join('|'); n[k] = (n[k] || 0) + 1; return { ...r, id: 'r' + hash(k + '|' + n[k]) }; });
}

export function tableReport(table, month) {
  const h = table.findIndex(r => r.some(c => /amount|total|cost|cad/i.test(c)) && r.some(c => /date|desc|merchant|expense|category|vendor/i.test(c)));
  if (h < 0) throw new Error('No “Amount” column was found in this report. Add the total by hand instead.');
  const head = table[h], date = find(head, /date/i), items = [];
  const amts = [/total.*(cad|incl)|amount.*cad|reimburs/i, /^(total|amount)/i, /total|amount|cost|cad/i].map(re => find(head, re)).find(i => i >= 0);
  const desc = [/desc|merchant|vendor|purpose|detail/i, /expense|category|type|name/i].map(re => find(head, re, /amount|date|total/i)).find(i => i >= 0) ?? -1;
  for (const r of table.slice(h + 1)) {
    const amount = num(r[amts] ?? ''), d = date >= 0 ? anyDate(r[date] ?? '', month) : null;
    if (!amount || amount < 0 || (!d && r.some(c => /^(grand |sub)?\s*total/i.test(c)))) continue;
    items.push({ date: d || month + '-01', name: (desc >= 0 && r[desc]) || 'Expense', amount });
  }
  if (!items.length) throw new Error('No expenses were found in this report.');
  return items;
}

/* ---------- receipt text, e.g. copied from a photo with Live Text ---------- */
export function receiptText(text) {
  const items = []; let total = null;
  for (const l of text.split('\n')) {
    const m = l.trim().match(/^(.*?)[\s.]*\$?\s*(-?\d[\d,]*[.,]\d{2})\s*-?\s*[A-Z]{0,2}$/); if (!m) continue;
    const name = m[1].replace(/^\d{6,}\s*/, '').trim(), amount = parseSigned(m[2]);
    if (/^(grand )?total|amount due|balance due/i.test(name)) { total = amount; continue; }
    if (!name || !amount || /sub-?\s?total|visa|master|debit|credit|change|cash|tender|auth|approved|saved|points|balance/i.test(name)) continue;
    items.push({ name, amount });
  }
  return { items, total };
}
