// Small input-hardening helpers shared by the socket service and REST routes.
const crypto = require('crypto');

const GUEST_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const ROOM_ID_RE = /^[A-Z0-9]{4,8}$/;

// Guest ids are bearer secrets (whoever knows one can act as that guest), so they are never sent to
// other players. Display names are derived from a hash instead of the id itself.
const guestName = (guestId) => {
  const hash = crypto.createHash('sha256').update(String(guestId)).digest();
  const n = hash.readUInt32BE(0);
  return `Guest_${n.toString(36).padStart(6, '0').slice(-6)}`;
};

const validGuestId = (v) => typeof v === 'string' && GUEST_ID_RE.test(v);

// Room codes: plain strings only (never objects, so no Mongo operators), upper-cased.
const cleanRoomId = (v) => {
  if (typeof v !== 'string') return null;
  const id = v.trim().toUpperCase();
  return ROOM_ID_RE.test(id) ? id : null;
};

// Exactly four distinct, short, non-empty strings, upper-cased. Anything else is rejected.
const cleanWords = (v) => {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const out = [];
  for (const w of v) {
    if (typeof w !== 'string') return null;
    const s = w.trim().toUpperCase();
    if (!s || s.length > 40) return null;
    out.push(s);
  }
  return new Set(out).size === 4 ? out : null;
};

const sameSet = (a, b) => a.length === b.length && a.every((w) => b.includes(w));

module.exports = { guestName, validGuestId, cleanRoomId, cleanWords, sameSet };
