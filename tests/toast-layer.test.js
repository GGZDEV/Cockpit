const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

test('le toast s’affiche au-dessus des fenêtres modales (couche supérieure)', () => {
  assert.match(read('index.html'), /<div id="toast" popover="manual"/);
  const app = read('app.js');
  assert.match(app, /el\.showPopover\(\)/);
  assert.match(read('styles.css'), /#toast\{position:fixed;inset:auto auto 22px 50%;margin:0/);
});
