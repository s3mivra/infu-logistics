// Which client account a name on a sheet belongs to. Links only when it is sure:
// the client code, or the one active client of that name. Never guesses.
export const clientKey = (s) => String(s || '').toUpperCase().normalize('NFKD').replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

export function clientLink({ code, name }, clients = []) {
  const c = clientKey(code);
  if (c) {
    const hit = clients.filter((x) => clientKey(x.clientCode) === c);
    if (hit.length === 1) return { clientId: String(hit[0]._id), linkedBy: 'code' };
    return { clientId: '', linkedBy: '', linkNote: `No client has the code ${String(code).trim()}` };
  }
  const n = clientKey(name);
  if (!n) return { clientId: '', linkedBy: '' };
  const hit = clients.filter((x) => x.isActive !== false && clientKey(x.name) === n);
  if (hit.length === 1) return { clientId: String(hit[0]._id), linkedBy: 'name' };
  return { clientId: '', linkedBy: '', ...(hit.length ? { linkNote: `${hit.length} clients have this name - pick one` } : {}) };
}
