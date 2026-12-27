'use strict';
// Writes a hash of the app's shell files into sw.js, so phones that keep the app offline fetch every new version.
//   node scripts/stamp-shell.js          after changing anything in web/
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
const RX = /howfar-shell-[0-9a-f]+/;
function shellHash(dir) {
  const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8'), files = JSON.parse(sw.match(/const FILES = (\[.*?\]);/)[1].replace(/'/g, '"'));
  const h = crypto.createHash('sha256').update(sw.replace(RX, ''));
  for (const f of files) h.update('\0' + f + '\0').update(fs.readFileSync(path.join(dir, f === './' ? 'index.html' : f)));
  return h.digest('hex').slice(0, 12);
}
const stamped = (dir) => fs.readFileSync(path.join(dir, 'sw.js'), 'utf8').match(RX)[0].slice(13);
function stamp(dir) { const f = path.join(dir, 'sw.js'), v = shellHash(dir); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(RX, 'howfar-shell-' + v)); return v; }
module.exports = { shellHash, stamped, stamp };
if (require.main === module) console.log('web/sw.js is now howfar-shell-' + stamp(path.join(__dirname, '..', 'web')));
