// Runs before `npm publish` (prepublishOnly). Refuses to publish a link that accepts any extension.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./smartfill-link.mjs', import.meta.url), 'utf8');
const id = /const PUBLISHED_EXTENSION_ID = '([a-p]*)';/.exec(src)?.[1] ?? '';
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const problems = [];
if (!/^[a-p]{32}$/.test(id)) problems.push('PUBLISHED_EXTENSION_ID in smartfill-link.mjs must be the Chrome Web Store id (32 letters a-p).');
if (pkg.dependencies && Object.keys(pkg.dependencies).length) problems.push('smartfill-link must have no runtime dependencies.');
if (!pkg.license || pkg.license === 'UNLICENSED') problems.push('package.json needs the license chosen for the public release.');
if (problems.length) {
  console.error(`Not ready to publish:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('chat-link release checks passed.');
