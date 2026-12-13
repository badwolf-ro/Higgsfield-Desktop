// The GitHub release notes for the version in package.json: install notes, then its CHANGELOG section.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { version } = require('../package.json');
const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
const start = changelog.indexOf(`\n## ${version}\n`);
if (start < 0) throw new Error(`CHANGELOG.md has no "## ${version}" section`);
const end = changelog.indexOf('\n## ', start + 1);
const REPO = 'https://github.com/badwolf-ro/Higgsfield-Desktop';
// A release page resolves relative links against /releases/tag/, so they point into the tagged tree.
const section = changelog.slice(start, end < 0 ? undefined : end).trim()
  .replace(/^## .*\n+/, '')
  .replace(/^### (.*)$/gm, `## $1 in ${version}`)
  .replace(/\]\((?!https?:|#)([^)]+)\)/g, `](${REPO}/blob/v${version}/$1)`);

process.stdout.write(`Higgsfield Desktop ${version}: a desktop app for Higgsfield.

## Install on Windows

- **\`Higgsfield.Setup.${version}.exe\`** installs for your Windows user and adds Desktop and Start Menu shortcuts, with no admin rights needed. It installs over an earlier version and keeps your settings, workspaces and projects.
- **\`Higgsfield-Portable-${version}.exe\`** runs without installing.

The app is not code-signed, so the first time you run it Windows SmartScreen shows "Windows protected your PC". Click **More info → Run anyway**.

## Install on macOS

- **\`Higgsfield-${version}-arm64.dmg\`** for Apple Silicon, **\`Higgsfield-${version}-x64.dmg\`** for Intel Macs. The \`.zip\` files hold the same app.

The app is not notarized, so macOS refuses to open it the first time. Open **System Settings → Privacy & Security** and click **Open Anyway** next to the message about Higgsfield.

${section}

See [CHANGELOG.md](${REPO}/blob/main/CHANGELOG.md) for the full history.

---

This is an unofficial wrapper. It is not made by or affiliated with Higgsfield. Your account, credits, projects and generations stay on Higgsfield's website; the app only displays the site.
`);
