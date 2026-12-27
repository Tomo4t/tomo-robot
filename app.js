import { Brain, measure, wheels } from './brain.js';
import { OnlyYou, clothes } from './who.js';
import { Link, bluetooth } from './link.js';

const $ = (id) => document.getElementById(id);
const url = (p) => new URL(p, import.meta.url).href;
const video = $('video'), view = $('view'), pen = view.getContext('2d');
const small = document.createElement('canvas'), brush = small.getContext('2d', { willReadFrequently: true });
const brain = new Brain(), only = new OnlyYou();
let finder = null, stream = null, running = false, busy = false, engine = '', stamp = 0, lastFrame = -1, lastLook = -1e9;
let samples = [], beeped = 0, now = { state: 'asleep', forward: 0, right: 0, turn: 0 }, shown = '', hint = '', times = [], bodies = 3, slowSince = 0;
let robot = {}, claps = null, audio = null, lock = null, link = null;

// state -> [mood of the face, big word, small line]
const WORDS = {
  asleep: ['asleep', 'Asleep', 'Tap the face or Follow me, then stand in front of it.'],
  saving: ['saving', 'Let me see you', 'Stand 1 to 2 metres away, on your own.'],
  here: ['following', 'Here with you', 'You’re close enough, so it stays.'],
  blocked: ['stopped', 'Something’s in the way', 'It stops until the way is clear.'],
  edge: ['stopped', 'Whoa, an edge', 'It backs away and waits. It won’t drive over it.'],
  lost: ['searching', 'Where are you?', 'It stands still for a moment.'],
  searching: ['searching', 'Looking for you', ''],
  waiting: ['waiting', 'I lost you', 'It stands still until it sees you again.'],
  stopped: ['stopped', 'Stopped', 'Nothing moves until you tap Go.'],
};
const LIGHT = { asleep: 'asleep', saving: 'asleep', following: 'following', here: 'following', lost: 'searching', searching: 'searching', waiting: 'searching', blocked: 'blocked', edge: 'blocked', stopped: 'stopped' };

function doing(c) {
  if (c.state === 'following') {
    if (!c.forward && !c.turn) return ['following', 'Nearly facing you', 'It lets the turn run out.'];
    const side = c.turn < 0 ? 'left' : 'right';
    if (c.forward && c.turn) return ['following', 'Driving ' + side, 'Tomo’s own ' + side + '.'];
    if (c.turn) return ['following', 'Turning ' + side, 'Tomo’s own ' + side + ', so your ' + (side === 'left' ? 'right' : 'left') + '.'];
    return ['following', 'Coming to you', 'You’re in the middle and still far away.'];
  }
  if (c.state === 'searching') return ['searching', 'Looking for you', 'Turning slowly to its ' + (brain.side < 0 ? 'left' : 'right') + ', where you were last.'];
  return WORDS[c.state];
}
function show(c) {
  const [mood, word, why] = doing(c), line = hint || why, key = mood + word + line;
  if (key === shown) return;
  shown = key;
  document.body.dataset.mood = mood; $('word').textContent = word; $('why').textContent = line;
}
function tell(word, why) { shown = ''; $('word').textContent = word; $('why').textContent = why; }
function eyes(pos) {
  // The camera picture is Tomo's own view and the screen faces you, so left and right swap.
  const x = pos ? Math.max(-1, Math.min(1, (0.5 - pos.x) * 2.4)) * 28 : 0, y = pos ? Math.max(-1, Math.min(1, (pos.y - 0.4) * 2)) * 24 : 0;
  for (const p of document.querySelectorAll('.pupil')) p.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
}
function blink() {
  if (running && !['asleep', 'stopped'].includes(now.state)) { document.body.classList.add('blink'); setTimeout(() => document.body.classList.remove('blink'), 120); }
  setTimeout(blink, 2200 + Math.random() * 3500);
}
function beep(...notes) {
  try {
    let t = audio.currentTime;
    for (const [hz, ms] of notes) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = hz; g.gain.value = 0.18; o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + ms / 1000); t += (ms + 30) / 1000;
    }
  } catch { /* sound is only a help */ }
}

async function bytes(path, tick) {
  const res = await fetch(url(path));
  if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
  if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); tick(b.length); return b; }
  const out = [], reader = res.body.getReader();
  let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; out.push(value); n += value.length; tick(value.length); }
  const all = new Uint8Array(n);
  let at = 0;
  for (const part of out) { all.set(part, at); at += part.length; }
  return all;
}
async function loadFinder() {
  const total = 9574032 + 5777746;
  let got = 0;
  const tick = (n) => { got += n; tell('Waking up', 'Loading its eyes: ' + Math.min(100, Math.round(got / total * 100)) + '%'); };
  tick(0);
  const [{ PoseLandmarker }, wasm, model] = await Promise.all([
    import('./lib/vision_bundle.mjs'), bytes('lib/vision_wasm_internal.wasm', tick), bytes('lib/pose_landmarker_lite.task', tick),
  ]);
  tell('Waking up', 'Almost there.');
  const files = { wasmLoaderPath: url('lib/vision_wasm_internal.js'), wasmBinaryPath: url('lib/vision_wasm_internal.wasm') };
  const make = async (delegate) => {
    self.Module = { wasmBinary: wasm }; // already downloaded above
    const f = await PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetBuffer: model.slice(), delegate }, runningMode: 'VIDEO', numPoses: bodies });
    const blank = document.createElement('canvas'); // try it once, because the graphics chip can fail only on first use
    blank.width = blank.height = 64; blank.getContext('2d').fillRect(0, 0, 64, 64);
    f.detectForVideo(blank, ++stamp);
    return f;
  };
  try { const f = await make('GPU'); engine = 'graphics chip'; return f; }
  catch (e) { console.warn('GPU did not work, using the processor', e); const f = await make('CPU'); engine = 'processor'; return f; }
}
function cameraError(e) {
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser gives pages no camera. Open the link in Chrome on your phone.';
  if (e.name === 'NotAllowedError') return 'If you just allowed the camera, tap the button again. If not, open this in Chrome on your phone, not in the Claude app, and allow it there.';
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return 'No front camera was found.';
  if (e.name === 'NotReadableError') return 'Another app is using the camera. Close it, then try again.';
  return 'The camera didn’t start: ' + (e.message || e.name || e);
}

async function start() {
  if (busy) return;
  busy = true; $('start').disabled = true;
  try { audio ||= new AudioContext(); audio.resume?.(); } catch { /* no sound */ }
  try {
    tell('Waking up', 'Asking for the camera.');
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } } }); }
    catch (e) { tell('No camera yet', cameraError(e)); return; }
    video.srcObject = stream; await video.play();
    try { finder ||= await loadFinder(); }
    catch (e) { console.error(e); off(); tell('Can’t see yet', 'The body finder didn’t start: ' + (e?.message || e)); return; }
    if (!stream) return; // turned off while loading
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* the phone may dim */ }
    brain.sleep(); only.forget(); brain.known = false; brain.stopped = false; times = []; lastFrame = -1; hint = ''; running = true;
    $('start').hidden = true; $('live').hidden = false; $('stop').hidden = false; stopKey();
    next();
  } finally { busy = false; $('start').disabled = false; }
}
function off() {
  running = false; now = { state: 'asleep', forward: 0, right: 0, turn: 0 };
  stream?.getTracks().forEach((t) => t.stop());
  stream = null; video.srcObject = null; lock?.release?.().catch?.(() => {}); lock = null;
  brain.stopped = false; brain.known = false; brain.sleep(); only.forget(); hint = '';
  $('panel').hidden = true; $('start').hidden = false; $('live').hidden = true; $('stop').hidden = true;
  eyes(null); document.body.dataset.mood = 'asleep'; tell('Asleep', 'The camera is off.');
}
function stopKey() { $('stop').textContent = brain.stopped ? 'Go' : 'STOP'; $('stop').classList.toggle('go', brain.stopped); }

// Two quick snaps (heard by the robot) or a tap: learn who to follow.
function wake(clap = false) {
  if (!running || !brain.wake(performance.now(), clap)) return;
  only.forget(); samples = []; beeped = 0; hint = '';
}
function learn(people, t) {
  const age = t - brain.since, left = Math.ceil((brain.r.saveWait - age) / 1000);
  if (left > 0) { if (left !== beeped) { beeped = left; beep([520, 80]); } hint = 'Stand 1 to 2 metres away, on your own: ' + left; return; }
  const seen = people.filter((p) => p.at && p.wears).sort((a, b) => b.at.size - a.at.size);
  if (seen.length > 1) hint = 'I see more than one person. Only you, please.';
  else if (!seen.length) hint = 'I can’t see your top yet. Step back a little.';
  else { hint = 'Learning your clothes. Turn slowly.'; samples.push(seen[0].wears); }
  if (samples.length >= brain.r.saveNeeds && age > brain.r.saveWait + 1500) {
    only.learn(samples); brain.saved(t); hint = ''; beep([660, 90], [880, 90], [1175, 140]);
  } else if (age > brain.r.saveWait + brain.r.saveFor) {
    brain.saveFailed(); beep([300, 300]); hint = 'I couldn’t learn your clothes. Add light, stand back, and tap again.';
  }
}

function next() {
  if (!running) return;
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(look); else requestAnimationFrame(look);
}
function look() {
  if (!running) return;
  if (video.videoWidth && video.currentTime !== lastFrame) {
    lastFrame = video.currentTime;
    let found;
    try { stamp = Math.max(stamp + 1, Math.round(performance.now())); found = finder.detectForVideo(video, stamp).landmarks || []; }
    catch (e) { console.error(e); off(); tell('Can’t see', 'The body finder stopped: ' + (e?.message || e)); return; }
    const t = performance.now(), before = now.state;
    lastLook = t;
    let people = [];
    if (found.length) {
      const w = small.width = 160, h = small.height = Math.round(160 * video.videoHeight / video.videoWidth);
      brush.drawImage(video, 0, 0, w, h);
      const img = brush.getImageData(0, 0, w, h);
      people = found.map((points) => ({ points, at: measure(points), wears: clothes(img, points) }));
    }
    if (brain.state === 'saving' && !brain.stopped) learn(people, t);
    const { index, scores } = only.pick(people, t);
    const sense = link?.on ? robot : { frontClose: $('box').checked };
    now = brain.step(index < 0 ? null : people[index].at, sense, t);
    if (now.state !== before) {
      if (['lost', 'searching', 'waiting'].includes(before) && ['following', 'here'].includes(now.state)) beep([660, 90], [880, 120]);
      if (now.state === 'waiting') beep([523, 180], [392, 300]);
      if (now.state === 'saving') hint = '';
    }
    times.push(t); while (times[0] < t - 1000) times.shift();
    slower(t);
    show(now);
    eyes(['following', 'here', 'blocked', 'edge'].includes(now.state) ? now.pos : brain.state === 'saving' && people[0]?.at ? people[0].at : null);
    if (!$('panel').hidden) draw(people, index, scores);
  }
  next();
}
// Looking for three bodies costs time. If the phone can't keep up, look for two.
function slower(t) {
  if (times.length >= 12 || bodies < 3 || t - times[0] < 900) { slowSince = 0; return; }
  slowSince ||= t;
  if (t - slowSince > 4000) { bodies = 2; finder.setOptions({ numPoses: 2 }).catch(() => {}); }
}

function draw(people, index, scores) {
  const w = view.width = video.videoWidth, h = view.height = video.videoHeight;
  pen.save(); pen.translate(w, 0); pen.scale(-1, 1); pen.drawImage(video, 0, 0, w, h); pen.restore();
  pen.font = '600 ' + Math.round(w / 20) + 'px Fredoka, sans-serif'; pen.lineWidth = w / 90;
  people.forEach((p, i) => {
    if (!p.at) return;
    const xs = p.points.map((q) => 1 - q.x), ys = p.points.map((q) => q.y), x = Math.min(...xs) * w, y = Math.min(...ys) * h, me = i === index;
    const label = !only.me ? 'someone' : (me ? 'you ' : 'not you ') + Math.round(scores[i] * 100) + '%';
    pen.strokeStyle = pen.fillStyle = me ? '#74dd98' : '#ff8d7d';
    pen.strokeRect(x, y, (Math.max(...xs) - Math.min(...xs)) * w, (Math.max(...ys) - Math.min(...ys)) * h);
    const tw = pen.measureText(label).width + 14, ty = Math.max(0, y - w / 14);
    pen.fillRect(x, ty, tw, w / 14); pen.fillStyle = '#1b1530'; pen.fillText(label, x + 7, ty + w / 19);
  });
  $('facts').textContent = times.length + ' pictures a second on the ' + engine + '. ' + (people.length === 1 ? '1 person' : people.length + ' people') + ' in view.';
  const v = wheels(now);
  for (const [bar, num, s] of [['bl', 'nl', v.left], ['br', 'nr', v.right]]) {
    $(bar).style.left = (s < 0 ? 50 + s * 50 : 50) + '%'; $(bar).style.width = Math.abs(s) * 50 + '%'; $(bar).className = s < 0 ? 'back' : '';
    $(num).textContent = Math.round(s * 100);
  }
}

// Ten times a second to the robot. If the camera or the page hangs, it sends zeros, and the board stops by itself without any message.
setInterval(() => {
  if (!link?.on) return;
  const fresh = running && performance.now() - lastLook < 300;
  link.send(fresh ? { ...now, mood: LIGHT[now.state] } : { forward: 0, right: 0, turn: 0, mood: running ? 'searching' : 'asleep' });
}, 100);

function robotInfo(text) {
  const b = bluetooth();
  $('bt').hidden = b !== 'ok'; $('bt').textContent = link?.on ? 'Disconnect the robot' : 'Connect to the robot'; $('boxrow').hidden = !!link?.on;
  $('btinfo').textContent = text || (link?.on ? 'Connected.' : b === 'ok' ? 'Try-out: nothing is connected, so Tomo only shows what it would do.'
    : b === 'frame' ? 'Try-out only. Pages on claude.ai can’t use Bluetooth, so driving the robot needs this same page at its own web address.'
      : 'Try-out only. This browser has no Bluetooth for pages. Chrome on Android has it.');
}
async function connect() {
  if (link?.on) { link.close(); return; }
  link = new Link((s) => {
    robot = s;
    if (claps !== null && s.claps !== claps) wake(true);
    claps = s.claps;
    robotInfo('Connected. In front: ' + (s.frontDead ? 'sensor not answering, so it won’t drive' : s.front === null ? 'clear' : s.front + ' cm') + '.' + (s.hole ? ' No floor under a front corner, so it won’t drive.' : s.edge ? ' It found an edge and waits.' : ''));
  }, () => { robot = {}; claps = null; robotInfo('The robot is gone. Its wheels stop by themselves.'); });
  robotInfo('Looking for Tomo…');
  try { await link.connect(); robotInfo(); }
  catch (e) { robotInfo(e.name === 'NotFoundError' ? 'No robot was chosen.' : 'It didn’t connect: ' + (e.message || e)); }
}

$('start').onclick = start;
$('face').onclick = () => wake();
$('wake').onclick = () => wake();
$('stop').onclick = () => { if (brain.stopped) brain.go(performance.now()); else { brain.stop(); now = brain.step(null, {}, performance.now()); link?.send({ ...now, mood: 'stopped' }); beep([300, 150]); } hint = ''; stopKey(); show(brain.stopped ? now : { ...now, state: brain.state }); };
$('more').onclick = () => { $('panel').hidden = false; robotInfo(); };
$('less').onclick = () => { $('panel').hidden = true; };
$('off').onclick = off;
$('bt').onclick = connect;
$('turnonly').onchange = (e) => { brain.r.drive = !e.target.checked; };
$('strict').onchange = (e) => { only.strict = +e.target.value; };
$('here').onclick = () => {
  const ok = brain.pos && ['following', 'here', 'blocked', 'edge'].includes(now.state);
  if (ok) brain.r.near = Math.max(0.25, brain.pos.size);
  $('here').textContent = ok ? 'Set. It stops this far from you' : 'It has to follow you first';
  setTimeout(() => { $('here').textContent = 'Stop at this distance from me'; }, 2500);
};
document.addEventListener('visibilitychange', () => { if (document.hidden && running) { off(); tell('Asleep', 'The camera went off because you left the page.'); } });
eyes(null); blink(); robotInfo();
document.body.dataset.ready = '1';
