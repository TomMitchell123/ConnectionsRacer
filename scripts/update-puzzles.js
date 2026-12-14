#!/usr/bin/env node
// Rebuild client/connections.json from the public NYT Connections archive.
//
//   node scripts/update-puzzles.js              # fetch the archive, merge, write
//   node scripts/update-puzzles.js --from FILE  # use a downloaded copy instead of fetching
//   node scripts/update-puzzles.js --check      # report only, write nothing
//
// Existing entries are kept as they are; the archive only adds puzzles we do not have yet.
// Every entry is cleaned and checked (4 groups of 4, 16 distinct words); broken ones are dropped.
// The running server also pulls new puzzles by itself, so this only refreshes the bundled copy.
const fs = require('fs');
const path = require('path');
const bank = require('../server/utils/puzzleBank');

const OUT = path.join(__dirname, '../client/connections.json');
const args = process.argv.slice(2);
const fromIdx = args.indexOf('--from');
const check = args.includes('--check');

(async () => {
  const current = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : [];
  const remote = fromIdx !== -1
    ? JSON.parse(fs.readFileSync(args[fromIdx + 1], 'utf8'))
    : await bank.fetchRemote();

  const known = new Set(current.map((p) => p.id));
  const merged = bank.mergePuzzles(current, remote.filter((p) => !known.has(p.id)));
  const droppedIds = [...new Set([...current, ...remote].map((p) => p.id))]
    .filter((id) => !merged.some((p) => p.id === id));
  const added = merged.filter((p) => !known.has(p.id));

  console.log(`current file: ${current.length}  archive: ${remote.length}  result: ${merged.length}`);
  console.log(`added: ${added.length}${added.length ? ` (ids ${added[0].id} to ${added[added.length - 1].id})` : ''}`);
  console.log(`dropped as unplayable: ${droppedIds.length ? droppedIds.join(', ') : 'none'}`);
  if (merged.length) console.log(`newest: #${merged[merged.length - 1].id} ${merged[merged.length - 1].date}`);
  if (check) return;

  // One puzzle per line keeps diffs readable.
  fs.writeFileSync(OUT, `[\n${merged.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`);
  console.log(`wrote ${path.relative(process.cwd(), OUT)}`);
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
