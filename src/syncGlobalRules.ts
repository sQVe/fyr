import { writeFileSync } from 'node:fs';

import { buildGlobalRules, stommeFolder } from './globalRules.ts';

for (const rule of buildGlobalRules(stommeFolder)) {
  writeFileSync(rule.path, rule.text);
  process.stdout.write(`Wrote ${rule.path}.\n`);
}
