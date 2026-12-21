import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const out = path.resolve('design-review/strategy-search/verification-h27-b');
const scopes = ['src/lib/rextora/strategySearch', 'src/lib/rextora/scalpArena', 'src/lib/rextora/auth',
  'src/lib/rextora/liveExecutionEngine.ts', 'src/lib/rextora/liveSafetyGate.ts',
  'src/lib/rextora/tpSlPlacement.ts', 'src/lib/rextora/serverTpSlManager.ts',
  'components/rextora/scalpArena', 'components/rextora/scalpArenaV2', 'components/rextora/agent',
  'components/rextora/workspace', 'app/ai-desk', 'app/scalp-arena', 'app/dashboard'];
const files = execFileSync('git', ['ls-files', '-z', '--', ...scopes], { encoding: 'utf8' }).split('\0').filter(Boolean);
const hashes = {};
for (const file of files) {
  try { hashes[file] = createHash('sha256').update(await readFile(file)).digest('hex'); }
  catch { hashes[file] = null; }
}
if (process.argv[2] === 'before') await writeFile(path.join(out, 'protected-before.json'), JSON.stringify(hashes, null, 2));
else {
  const before = JSON.parse(await readFile(path.join(out, 'protected-before.json'), 'utf8'));
  const changed = [...new Set([...Object.keys(before), ...Object.keys(hashes)])].filter(f => before[f] !== hashes[f]);
  await writeFile(path.join(out, 'protected-comparison.json'), JSON.stringify({ checked: files.length, changed }, null, 2));
  console.log(JSON.stringify({ checked: files.length, changed }));
}
