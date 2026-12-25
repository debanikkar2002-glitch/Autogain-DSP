//variables, settings and presets
const $ = id => document.getElementById(id);
let ctx, inAn, outAn, gainNode, srcNode, stream;
let running = false, curDb = 0, last = 0;
let mode = 'mic', fileBuf = null;
const HIST = 360, hist = new Array(HIST).fill(0);
const bi = new Float32Array(1024), bo = new Float32Array(1024);

const S = {
  target: ['t_v', ' dB'], maxg: ['mx_v', ' dB'], atk: ['at_v', ' ms'],
  rel: ['rl_v', ' ms'], gateT: ['ng_v', ' dB']
};
const PRESETS = {
  speech:  {target:-18, maxg:24, atk:30,  rel:600,  gateT:-55},
  podcast: {target:-16, maxg:30, atk:40,  rel:900,  gateT:-50},
  music:   {target:-16, maxg:12, atk:100, rel:1500, gateT:-70}
};

function labels() {
  for (const k in S) $(S[k][0]).textContent = $(k).value + S[k][1];
}
Object.keys(S).forEach(k => $(k).addEventListener('input', labels));
document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => {
  const p = PRESETS[b.dataset.p];
  for (const k in p) $(k).value = p[k];
  labels();
});
labels();
//helpers and source selection
const toDb = x => 20 * Math.log10(Math.max(x, 1e-8));
const pct = db => Math.min(100, Math.max(0, (db + 60) / 60 * 100));
const say = t => $('msg').textContent = t;

// returns [rms, peak] of the latest samples
function rms(an, buf) {
  an.getFloatTimeDomainData(buf);
  let s = 0, p = 0;
  for (let i = 0; i < buf.length; i++) {
    s += buf[i] * buf[i];
    p = Math.max(p, Math.abs(buf[i]));
  }
  return [Math.sqrt(s / buf.length), p];
}

function setMode(m) {
  if (running) stop();
  mode = m;
  $('mMic').classList.toggle('on', m === 'mic');
  $('mFile').classList.toggle('on', m === 'file');
  $('pick').style.display = m === 'file' ? '' : 'none';
  $('fname').style.display = (m === 'file' && fileBuf) ? '' : 'none';
}
$('mMic').onclick = () => setMode('mic');
$('mFile').onclick = () => setMode('file');
$('pick').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  fileBuf = await f.arrayBuffer();
  $('fname').textContent = f.name;
  $('fname').style.display = '';
  say('File loaded. Press Start.');
};
//audio graph, start and stop
async function start() {
  try {
    if (mode === 'mic') {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
    } else if (!fileBuf) { say('Choose an audio file first.'); return; }

    ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (mode === 'mic') {
      srcNode = ctx.createMediaStreamSource(stream);
    } else {
      srcNode = ctx.createBufferSource();
      srcNode.buffer = await ctx.decodeAudioData(fileBuf.slice(0));
      srcNode.loop = true;
      srcNode.start();
    }
  } catch (e) { say('Could not start: ' + e.message); return; }

  inAn = ctx.createAnalyser();  inAn.fftSize = 1024;
  outAn = ctx.createAnalyser(); outAn.fftSize = 1024;
  gainNode = ctx.createGain();

  const lim = ctx.createDynamicsCompressor();   // safety limiter
  lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20;
  lim.attack.value = 0.003; lim.release.value = 0.1;

  srcNode.connect(inAn);
  inAn.connect(gainNode);
  gainNode.connect(lim);
  lim.connect(outAn);
  outAn.connect(ctx.destination);

  running = true; curDb = 0; hist.fill(0); last = performance.now();
  $('go').textContent = 'Stop'; $('go').classList.add('stop');
  say('Running…');
  loop();
}

function stop() {
  running = false;
  if (stream) stream.getTracks().forEach(t => t.stop());
  try { srcNode.stop && srcNode.stop(); } catch (e) {}
  if (ctx) ctx.close();
  $('go').textContent = 'Start'; $('go').classList.remove('stop');
  $('gate').textContent = 'Idle'; $('gate').className = 'badge';
  say('Stopped.');
}
$('go').onclick = () => running ? stop() : start();
//the AGC loop and drawing
function loop() {
  if (!running) return;
  const now = performance.now();
  const dt = Math.max((now - last) / 1000, 0.001);
  last = now;

  const inDb = toDb(rms(inAn, bi)[0]);
  const open = inDb > +$('gateT').value;

  // decide the desired gain
  let want = curDb;
  if ($('agc').checked) {
    if (open) want = Math.max(-12, Math.min(+$('maxg').value, +$('target').value - inDb));
  } else want = 0;

  // smooth: attack when reducing, release when raising
  const tc = Math.max(0.005, (want < curDb ? +$('atk').value : +$('rel').value) / 1000);
  curDb += (want - curDb) * (1 - Math.exp(-dt / tc));
  gainNode.gain.setTargetAtTime(Math.pow(10, curDb / 20), ctx.currentTime, 0.01);

  // meters and badges
  const [ro, peak] = rms(outAn, bo);
  const outDb = toDb(ro);
  $('bin').style.width = pct(inDb) + '%';   $('vin').textContent = inDb.toFixed(1) + ' dB';
  $('bout').style.width = pct(outDb) + '%'; $('vout').textContent = outDb.toFixed(1) + ' dB';
  $('bg').style.width = ((curDb + 12) / 52 * 100) + '%';
  $('vg').textContent = curDb.toFixed(1) + ' dB';

  const g = $('gate');
  g.textContent = !$('agc').checked ? 'AGC bypassed' : open ? 'Adapting' : 'Gate closed (holding)';
  g.className = 'badge' + (open && $('agc').checked ? ' good' : '');
  const c = $('clip');
  c.textContent = peak > 0.98 ? 'Clipping!' : 'No clipping';
  c.className = 'badge' + (peak > 0.98 ? ' warn' : '');

  hist.push(curDb); hist.shift();
  draw();
  requestAnimationFrame(loop);
}

function wave(cv, data, color, w, h) {
  const g = cv.getContext('2d');
  g.strokeStyle = color; g.lineWidth = 2; g.beginPath();
  for (let i = 0; i < data.length; i++) {
    const x = i / (data.length - 1) * w;
    const y = h / 2 - Math.max(-1, Math.min(1, data[i])) * h / 2;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
}

function draw() {
  const css = getComputedStyle(document.documentElement);
  const acc = css.getPropertyValue('--acc').trim();
  const mut = css.getPropertyValue('--mut').trim();

  const sc = $('scope'), W = sc.width, H = sc.height;
  sc.getContext('2d').clearRect(0, 0, W, H);
  wave(sc, bi, mut, W, H);
  wave(sc, bo, acc, W, H);

  const hc = $('hist'), hg = hc.getContext('2d');
  hg.clearRect(0, 0, W, H);
  const y = db => H - (db + 12) / 52 * H;        // maps -12..+40 dB to the canvas
  hg.strokeStyle = mut; hg.setLineDash([6, 6]); hg.lineWidth = 1;
  hg.beginPath(); hg.moveTo(0, y(0)); hg.lineTo(W, y(0)); hg.stroke();
  hg.setLineDash([]);
  hg.strokeStyle = acc; hg.lineWidth = 2; hg.beginPath();
  hist.forEach((v, i) => {
    const x = i / (HIST - 1) * W;
    i ? hg.lineTo(x, y(v)) : hg.moveTo(x, y(v));
  });
  hg.stroke();
}
