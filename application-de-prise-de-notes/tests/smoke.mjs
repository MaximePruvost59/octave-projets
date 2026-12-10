const base = process.env.BASE_URL || 'http://localhost:3000';
const suffix = Date.now().toString(36);
const ownerName = `owner_${suffix}`;
const guestName = `guest_${suffix}`;
const password = 'mot-de-passe-de-test';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let csrfCookie = '';
let csrfToken = '';
async function ensureCsrf() {
  if (csrfToken) return;
  const res = await fetch(`${base}/api/auth/config`);
  for (const c of res.headers.getSetCookie()) {
    const match = c.match(/^csrf=([^;]*)/);
    if (match) { csrfCookie = `csrf=${match[1]}`; csrfToken = decodeURIComponent(match[1]); }
  }
  assert(csrfToken, 'jeton CSRF posé par le serveur');
}

function sessionCookieFrom(response) {
  for (const c of response.headers.getSetCookie()) {
    if (c.startsWith('sid=') || c.startsWith('__Host-sid=')) return c.split(';')[0];
  }
  return undefined;
}

async function request(path, { method = 'GET', body, cookie } = {}) {
  const mutating = method !== 'GET' && method !== 'HEAD';
  if (mutating) await ensureCsrf();
  const cookies = [cookie, mutating ? csrfCookie : ''].filter(Boolean).join('; ');
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookies ? { Cookie: cookies } : {}),
      ...(mutating ? { 'X-CSRF-Token': csrfToken } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data, cookie: sessionCookieFrom(response) };
}

const ownerReg = await request('/api/auth/register', { method: 'POST', body: { username: ownerName, password } });
assert(ownerReg.response.status === 201, `inscription propriétaire: ${ownerReg.response.status}`);
const guestReg = await request('/api/auth/register', { method: 'POST', body: { username: guestName, password } });
assert(guestReg.response.status === 201, `inscription destinataire: ${guestReg.response.status}`);

const login = await request('/api/auth/login', { method: 'POST', body: { username: ownerName, password } });
assert(login.response.status === 200 && login.cookie, 'connexion propriétaire');
const ownerCookie = login.cookie;
const guestCookie = guestReg.cookie;

const created = await request('/api/notes', {
  method: 'POST', cookie: ownerCookie,
  body: { title: 'Note de test', body: 'Contenu recherchable banane' },
});
assert(created.response.status === 201, 'création de note');
const noteId = created.data.note.id;

const pinned = await request(`/api/notes/${noteId}`, { method: 'PATCH', cookie: ownerCookie, body: { pinned: true } });
assert(pinned.response.status === 200 && pinned.data.note.pinned, 'épinglage');

const search = await request('/api/notes?q=banane', { cookie: ownerCookie });
assert(search.data.mine.some((n) => n.id === noteId), 'recherche');

const share = await request(`/api/notes/${noteId}/shares`, { method: 'POST', cookie: ownerCookie, body: { username: guestName } });
assert(share.response.status === 201, 'partage');

const guestList = await request('/api/notes', { cookie: guestCookie });
assert(guestList.data.shared.some((n) => n.id === noteId), 'note visible chez le destinataire');

const guestEdit = await request(`/api/notes/${noteId}`, { method: 'PATCH', cookie: guestCookie, body: { body: 'Modifié par le destinataire' } });
assert(guestEdit.response.status === 200, 'modification par le destinataire');

const guestDelete = await request(`/api/notes/${noteId}`, { method: 'DELETE', cookie: guestCookie });
assert(guestDelete.response.status === 403, `suppression refusée au non-propriétaire: ${guestDelete.response.status}`);

const guestPin = await request(`/api/notes/${noteId}`, { method: 'PATCH', cookie: guestCookie, body: { pinned: false } });
assert(guestPin.response.status === 403, 'épinglage refusé au non-propriétaire');

const unshare = await request(`/api/notes/${noteId}/shares/${guestReg.data.user.id}`, { method: 'DELETE', cookie: ownerCookie });
assert(unshare.response.status === 200, 'retrait du partage');
const guestAfter = await request('/api/notes', { cookie: guestCookie });
assert(!guestAfter.data.shared.some((n) => n.id === noteId), 'note retirée chez le destinataire');

const ownerDelete = await request(`/api/notes/${noteId}`, { method: 'DELETE', cookie: ownerCookie });
assert(ownerDelete.response.status === 200, 'suppression par le propriétaire');

console.log('Smoke test OK : inscription, connexion, création, épinglage, recherche, partage, modification, autorisations, retrait, suppression.');
