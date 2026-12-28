/* صفحة «عن النظام»: رمز تجربة حيّ، وبجانبه صورته كما تصل إلى غائب (رمز التجربة نفسه في demo.js و student.js). */
import { qrSvg } from './qr.js';
import { DEMO_CODE, sessionId } from './demo-data.js';

const $ = (id) => document.getElementById(id);
const TURN = 2000; // the code changes
const VALID = 10000; // the photo is worth nothing: 2 seconds on the screen and 8 after it (graceSeconds in core/model.js)
const SENT = 15000; // the photo reached the other phone and was opened
const HOLD = 7000; // how long the result stays before the next photo

if ((self.HADIR_CONFIG || {}).server) for (const el of document.querySelectorAll('[data-when]')) el.hidden = el.dataset.when !== 'server';

// on a phone the rows are lists: every cell says its column
for (const t of document.querySelectorAll('table')) {
  const names = [...t.tHead.rows[0].cells].map((c) => c.textContent);
  for (const r of t.tBodies[0].rows) for (const c of r.cells) if (c.tagName === 'TD') c.dataset.l = names[c.cellIndex];
}

const calm = matchMedia('(prefers-reduced-motion: reduce)');
let shift = 0;
fetch('version.js', { method: 'HEAD', cache: 'no-store' }).then((r) => {
  const off = Date.parse(r.headers.get('date')) + 500 - Date.now();
  if (Math.abs(off) > 1500) shift = off;
  begin();
}).catch(begin);

let sid;
let start;
let step;
let taken;
let dead = false;
const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const draw = () => qrSvg(`${new URL('s/', location.href).href}#${DEMO_CODE}.${sid}.${step}.${Array.from({ length: 10 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')}`);

function begin() {
  start = Date.now() + shift;
  sid = sessionId(start, TURN / 1000);
  step = -1;
  taken = 0;
  frame();
}

function frame() {
  const now = Date.now() + shift;
  const n = Math.floor((now - start) / TURN);
  if (n !== step) {
    step = n;
    $('code').innerHTML = draw();
    if (!taken || now - taken > SENT + HOLD) {
      taken = start + step * TURN;
      $('photo').innerHTML = $('code').innerHTML.replace('fill="#ffffff"', 'fill="none"');
    }
  }
  const age = calm.matches && now - taken < VALID ? 0 : now - taken;
  const over = age > VALID;
  $('turn').style.transform = `scaleX(${calm.matches ? 1 : 1 - ((now - start) % TURN) / TURN})`;
  $('age').style.transform = `scaleX(${Math.min(1, age / SENT)})`;
  $('age').parentNode.classList.toggle('over', over);
  if ($('phone').classList.toggle('dead', over) !== dead) {
    dead = over;
    $('verdict').textContent = over ? 'انتهت صلاحيته' : 'تُرسل الصورة…';
  }
  if (document.hidden) setTimeout(frame, 1000);
  else requestAnimationFrame(frame);
}
