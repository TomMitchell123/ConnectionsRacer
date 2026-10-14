// Per-key serial execution. Every mutation of one room (or one daily attempt) runs through
// runExclusive(key, fn), so handlers never interleave their read-modify-write cycles. This is what
// fixes the ready race, duplicate countdowns and lost submission updates. The server runs as a single
// process, so an in-memory queue is enough.
const tails = new Map();

const runExclusive = (key, fn) => {
  const prev = tails.get(key) || Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.catch(() => {}).then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  tails.set(key, tail);
  return run;
};

module.exports = { runExclusive };
