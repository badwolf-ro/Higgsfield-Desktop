// Static checks that read the source and run nothing: every relative require() and every file a page
// loads exists, every IPC channel has both ends, every element id a page script looks up exists, and
// the Claude Code hook parses. npm run check runs ESLint after this.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const problems = [];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = [path.join(ROOT, 'main.js'), ...walk(path.join(ROOT, 'src'))];
const rel = file => path.relative(ROOT, file).replace(/\\/g, '/');

for (const file of files.filter(f => f.endsWith('.js'))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [, spec] of text.matchAll(/require\(\s*'(\.{1,2}\/[^']+)'\s*\)/g)) {
    try { require.resolve(path.resolve(path.dirname(file), spec)); } catch { problems.push(`${rel(file)}: require('${spec}') does not resolve`); }
  }
  for (const [, spec] of text.matchAll(/path\.join\(__dirname,\s*((?:'[^']*'\s*,?\s*)+)\)/g)) {
    const parts = [...spec.matchAll(/'([^']*)'/g)].map(m => m[1]);
    const target = path.join(path.dirname(file), ...parts);
    if (/\.[a-z]+$/i.test(target) && !fs.existsSync(target)) problems.push(`${rel(file)}: ${parts.join('/')} does not exist`);
  }
}

for (const file of files.filter(f => f.endsWith('.html'))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [, spec] of text.matchAll(/(?:src|href)="([^":#]+)"/g)) {
    if (!fs.existsSync(path.resolve(path.dirname(file), spec))) problems.push(`${rel(file)}: ${spec} does not exist`);
  }
}

// IPC: every channel a preload uses is named in the main process, and the reverse.
const channels = list => new Set(list.flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/'((?:shell|settings|claude):[a-z-]+)'/g)].map(m => m[1])));
const mainSide = channels(files.filter(f => f.endsWith('.js') && (rel(f) === 'main.js' || rel(f).startsWith('src/main/'))));
const preloadSide = channels(files.filter(f => rel(f).startsWith('src/preload/')));
for (const c of preloadSide) if (!mainSide.has(c)) problems.push(`IPC channel '${c}' is used in a preload but never in the main process`);
for (const c of mainSide) if (!preloadSide.has(c)) problems.push(`IPC channel '${c}' is used in the main process but in no preload`);

// Element ids a page script looks up exist in its page or are set by a script.
let looked = 0;
for (const dir of fs.readdirSync(path.join(ROOT, 'src', 'renderer'))) {
  const pageDir = path.join(ROOT, 'src', 'renderer', dir);
  const html = fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => path.resolve(pageDir, m[1])).filter(f => !f.includes('node_modules'));
  const code = scripts.map(f => fs.readFileSync(f, 'utf8')).join('\n');
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g), ...code.matchAll(/\.id = '([^']+)'/g)].map(m => m[1]));
  for (const m of code.matchAll(/getElementById\('([^']+)'\)|(?:querySelector(?:All)?|\$\$?)\('#([\w-]+)/g)) {
    const id = m[1] || m[2];
    looked++;
    if (!ids.has(id)) problems.push(`src/renderer/${dir}: #${id} is looked up but no page or script defines it`);
  }
}

const python = process.platform === 'win32' ? 'python' : 'python3';
try {
  execFileSync(python, ['-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1])',
    path.join(ROOT, 'claude-code', 'higgsfield-desk.py')], { stdio: 'pipe' });
} catch (err) {
  problems.push('claude-code/higgsfield-desk.py: ' + String(err.stderr || err.message).trim());
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`ok: ${files.length} files, ${preloadSide.size} IPC channels, ${looked} element lookups`);
