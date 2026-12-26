// Encrypted sync to a private GitHub repository.
// Each month is one file, data/2026-12.json. GitHub only ever receives ciphertext.
import { readBackup, latest, shardOf } from './logic.js';

export class SyncError extends Error { constructor(code, message) { super(message); this.code = code; } }

/* ---------- encryption: gzip, then AES-256-GCM with a random key ---------- */
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode(...u8.subarray(i, i + 8192)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const pipe = async (u8, stream) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());
const aad = name => new TextEncoder().encode('ledger-2027/1/' + name); // stops one file being passed off as another
const aes = (key, use) => crypto.subtle.importKey('raw', unb64(key), 'AES-GCM', false, [use]);
export const newKey = () => b64(crypto.getRandomValues(new Uint8Array(32)));

export async function seal(key, name, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await pipe(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream('gzip'));
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(name) }, await aes(key, 'encrypt'), plain);
  return JSON.stringify({ app: 'ledger-sync', version: 1, iv: b64(iv), data: b64(new Uint8Array(out)) });
}
export async function unseal(key, name, text) {
  try {
    const f = JSON.parse(text);
    const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(f.iv), additionalData: aad(name) }, await aes(key, 'decrypt'), unb64(f.data));
    return readBackup(new TextDecoder().decode(await pipe(new Uint8Array(out), new DecompressionStream('gzip'))));
  } catch { throw new SyncError('key', 'The data on GitHub could not be opened with this device’s key. Nothing was changed.'); }
}

/* ---------- setup code: everything a second device needs ---------- */
export const makeCode = c => 'LG1.' + b64(new TextEncoder().encode(JSON.stringify([c.repo, c.token, c.key])));
export function readCode(text) {
  try {
    const s = text.replace(/\s/g, ''); if (!s.startsWith('LG1.')) throw 0;
    const [repo, token, key] = JSON.parse(new TextDecoder().decode(unb64(s.slice(4))));
    if (!readRepo(repo) || !token || typeof token !== 'string' || unb64(key).length !== 32) throw 0;
    return { repo, token, key };
  } catch { throw new SyncError('code', 'That setup code is incomplete. Copy the whole code from your other device.'); }
}
export function readRepo(text) {
  const m = String(text).trim().match(/^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

/* ---------- GitHub ---------- */
export function github({ repo, token }, fetcher = (...a) => fetch(...a)) {
  async function call(path, { method = 'GET', body, raw } = {}) {
    let r;
    try {
      r = await fetcher(`https://api.github.com/repos/${repo}${path}`, { method, cache: 'no-store', signal: AbortSignal.timeout(30000), body: body && JSON.stringify(body),
        headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body && { 'Content-Type': 'application/json' }) } });
      if (r.ok) return raw ? await r.text() : await r.json();
    } catch { throw new SyncError('offline', 'Waiting for internet.'); }
    if (r.status === 401) throw new SyncError('token', 'GitHub no longer accepts the access token. Replace it to keep syncing.');
    if (r.status === 429 || r.headers.get('retry-after') || (r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0')) throw new SyncError('busy', 'GitHub asked us to slow down. Sync will try again later.');
    if (r.status === 403) throw new SyncError('token', 'The access token needs “Contents: Read and write” permission for this repository.');
    if (r.status === 404) throw new SyncError('missing', 'Repository not found. Check its name and that the token has access to it.');
    if (r.status === 409 || r.status === 422) throw new SyncError('conflict', 'GitHub is busy with another change.');
    throw new SyncError('server', `GitHub had a problem (${r.status}). Sync will try again later.`);
  }
  const api = {
    async check() {
      const r = await call('');
      if (r.private !== true) throw new SyncError('public', 'That repository is public. Use a private one.');
    },
    // Map of file name to version. An empty map means the repository is reachable but has no data yet.
    async list(ref) {
      let items;
      try { items = await call('/contents/data' + (ref ? '?ref=' + ref : '')); }
      catch (e) { if (e.code !== 'missing') throw e; await api.check(); return new Map(); }
      return new Map(items.filter(f => f.type === 'file' && /^(\d{4}-\d{2}|base)\.json$/.test(f.name)).map(f => [f.name.slice(0, -5), f.sha]));
    },
    read: sha => call('/git/blobs/' + sha, { raw: true }),
    async write(name, text, sha) {
      const r = await call(`/contents/data/${name}.json`, { method: 'PUT', body: { message: 'Ledger sync', content: b64(new TextEncoder().encode(text)), ...(sha && { sha }) } });
      return r.content.sha;
    },
    async history() {
      try { return (await call('/commits?path=data&per_page=100')).map(c => ({ ref: c.sha, at: c.commit.committer.date })); }
      catch (e) { if (e.code === 'conflict') return []; throw e; } // GitHub's answer for an empty repository
    },
  };
  return api;
}

/* ---------- sync ---------- */
const payload = records => ({ app: 'ledger-2027', version: 1, records });
const idsIn = records => Object.fromEntries(records.map(r => [r.id, r.updatedAt]));

// Reads first and writes second. If any file cannot be opened, it stops before writing anything.
async function once(key, store, api) {
  const known = await store.files(), files = {}, incoming = [];
  for (const [name, sha] of await api.list()) {
    if (known[name]?.sha === sha) { files[name] = known[name]; continue; }
    const { records } = await unseal(key, name, await api.read(sha));
    files[name] = { sha, ids: idsIn(records) }; incoming.push(...records);
  }
  const changed = incoming.length ? await store.merge(latest(incoming)) : 0;
  await store.setFiles(files);
  const shards = {};
  for (const r of await store.load()) (shards[shardOf(r)] ??= []).push(r);
  for (const [name, list] of Object.entries(shards)) {
    if (list.every(r => files[name]?.ids[r.id] === r.updatedAt)) continue;
    const sha = await api.write(name, await seal(key, name, payload(list)), files[name]?.sha);
    files[name] = { sha, ids: idsIn(list) }; await store.setFiles(files);
  }
  return changed;
}
export async function sync(key, store, api, wait = ms => new Promise(r => setTimeout(r, ms))) {
  for (let n = 0, changed = 0; ; n++) {
    try { return changed + await once(key, store, api); }
    catch (e) { if (e.code !== 'conflict' || n === 5) throw e; await wait(400 * 2 ** n + Math.random() * 400); }
  }
}

/* ---------- earlier versions ---------- */
export async function snapshot(key, api, ref) {
  const records = [];
  for (const [name, sha] of await api.list(ref)) records.push(...(await unseal(key, name, await api.read(sha))).records);
  return latest(records);
}
// Brings back records deleted or edited since then. Newer ones, and evaluation snapshots, are left alone.
const body = ({ updatedAt, ...r }) => JSON.stringify(Object.entries(r).sort((a, b) => a[0] < b[0] ? -1 : 1));
export function planRevert(local, old, now = Date.now()) {
  const mine = new Map(local.map(e => [e.id, e])), plan = { write: [], restored: 0, reverted: 0 };
  for (const e of old) {
    const cur = mine.get(e.id);
    if (e.deleted || e.kind === 'snapshot' || (cur && body(cur) === body(e))) continue;
    plan.write.push({ ...e, updatedAt: Math.max(now, (cur?.updatedAt || 0) + 1) });
    if (!cur || cur.deleted) plan.restored++; else plan.reverted++;
  }
  return plan;
}
