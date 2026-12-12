/* Hyderabad AI Traffic Arena — replays a Python traffic simulation of three signal-control strategies */
(() => {
const COL = {fixed30:'#b04f07', fixed60:'#7c2d12', maxpressure:'#1f66d1', central:'#6d3fd8', marl:'#087a63'};
const NAMES = {fixed30:'Fixed 30 s timers', fixed60:'Fixed 60 s timers', maxpressure:'Max-pressure (classic, non-ML)',
  central:'Centralised AI brain', marl:'Smart junctions'};
const SHORT = {fixed30:'Fixed 30 s', fixed60:'Fixed 60 s', maxpressure:'Max-pressure', central:'Central brain', marl:'Smart junctions'};
const NOTES = {
  normal:'Typical daytime traffic: demand builds up, plateaus, then eases off.',
  morning:'Morning rush: everyone drives from the outer gates INTO the IT corridor (Cyber Towers, Mindspace, HITEC City, Inorbit, ISB).',
  evening:'Evening rush: the same crowd drives OUT of the corridor towards the outer gates.',
  accident:'Accident on an arterial road near HITEC City (4:00–21:00 sim time): that road keeps only 20% of its capacity.',
  rain:'Heavy rain: vehicles drive 28% slower and junctions discharge 20% fewer vehicles.',
  event:'Stadium event: a big share of all trips suddenly heads for the Gachibowli stadium area.'};
const LM_NAMES = ['Cyber Towers','Mindspace','HITEC City','Inorbit Mall','Gachibowli','Kondapur','Madhapur'];
const $ = s => document.querySelector(s);
const fmt = (x, d=1) => (x==null||isNaN(x)) ? '—' : Number(x).toFixed(d);
const mt = (mx) => mx;
function merc(lat, lon){ const s=Math.sin(lat*Math.PI/180); return [(lon+180)/360, 0.5-Math.log((1+s)/(1-s))/(4*Math.PI)]; }
function mmss(s){ s=Math.max(0,Math.floor(s)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
function lerp(a,b,t){return a+(b-a)*t}
function congColor(r, a){ // 0 green -> .5 amber -> 1 red
  r=Math.max(0,Math.min(1,r)); let R,G,B;
  if(r<.5){const k=r/.5; R=lerp(34,245,k); G=lerp(172,170,k); B=lerp(90,20,k);} else {const k=(r-.5)/.5; R=lerp(245,217,k); G=lerp(170,48,k); B=lerp(20,37,k);}
  return `rgba(${R|0},${G|0},${B|0},${a})`;
}

let EXTRA=null, NET, RES, PACK=null, scenario='normal', t=0, playing=true, speedX=20, lastTs=0, endHold=0, tour=false, sel=null, loadingSc=false;
const cache = {};
const panels = [];
let keys = ['fixed30','central','marl'];
let brainView = false, tilt = false, sound = false, au = null;
let uiReady = false, finished = false, peakQ = 10, hoverNode = null, chartHover = null, lastFeedT = 0;
const feed = {items:[], leader:-1, maxQ:[0,0,0], fired:{}, nextMile:300, n:0};
const SC_TITLE = {normal:['Normal day','#1a56db'], morning:['Morning rush','#1a56db'], evening:['Evening rush','#1a56db'],
  accident:['Accident','#1a56db'], rain:['Heavy rain','#1a56db'], event:['Stadium surge','#1a56db']};
const SC_EVENTS = {
  normal:[{at:2,id:'a',icon:'☀',txt:'Normal day: demand ramps up across the corridor'}],
  morning:[{at:2,id:'a',icon:'🌅',txt:'Morning rush: inbound traffic floods the IT corridor'}],
  evening:[{at:2,id:'a',icon:'🌆',txt:'Evening rush: the whole corridor empties at once'}],
  accident:[{at:2,id:'a',icon:'🚦',txt:'Demand builds; an incident is about to occur'},{at:300,id:'b',icon:'⚠',txt:'Accident near HITEC City: that road loses 80% of its capacity',cls:'bad'},
    {at:1300,id:'c',icon:'✅',txt:'Accident cleared: roads begin to recover',cls:'good'}],
  rain:[{at:2,id:'a',icon:'🌧',txt:'Heavy rain: vehicles 28% slower, junctions discharge 20% less',cls:'bad'}],
  event:[{at:2,id:'a',icon:'🏟',txt:'Stadium event: crowds converge on Gachibowli'}]};
const tween = (ms, fn) => { const s = performance.now(); const f = n => { const k = Math.min(1,(n-s)/ms); fn(1-Math.pow(1-k,3)); if(k<1) requestAnimationFrame(f); }; requestAnimationFrame(f); };
let tweenTok = 0;

/* ---------------------------------------------------------------- loading */
async function jget(u){ const r = await fetch(u); if(!r.ok) throw new Error(u+' '+r.status); return r.json(); }
async function init(){
  [NET, RES] = await Promise.all([jget('data/network.json'), jget('data/results.json')]);
  try{ EXTRA = await jget('data/extras.json'); }catch(e){ EXTRA = null; }
  prepNet();
  $('#hdrCount').textContent = `${RES.junction_count} junctions · ${RES.signals} signalised · ${RES.road_segments} road segments`;
  $('#nSig').textContent = RES.signals;
  const sel = $('#scenario');
  Object.entries(RES.scenarios).forEach(([k,v]) => sel.add(new Option(v, k)));
  sel.onchange = () => loadScenario(sel.value);
  buildPills();
  $('#btnHelp').onclick = () => toggleHelp(true); $('#helpX').onclick = () => toggleHelp(false);
  $('#help').addEventListener('click', e => { if(e.target.id === 'help') toggleHelp(false); });
  setupSecNav();
  $('#baseline').onchange = () => { keys[0] = $('#baseline').value; rebuildData(); updateStaticUI(); };
  $('#speed').onchange = e => { speedX = +e.target.value; toast('Speed ' + speedX + '×'); };
  $('#btnPlay').onclick = () => { playing = !playing; $('#btnPlay').textContent = playing ? 'Pause' : 'Play'; toast(playing ? 'Playing' : 'Paused'); };
  $('#btnRestart').onclick = () => { t = 0; playing = true; $('#btnPlay').textContent = 'Pause'; };
  $('#scrub').oninput = e => { t = +e.target.value; };
  $('#btnTour').onclick = toggleTour;
  $('#btnCsv').onclick = exportCSV;
  $('#btnBrain').onclick = toggleBrain;
  document.addEventListener('keydown', onKey);
  buildPanels();
  setupChartHover();
  await loadScenario('normal');
  requestAnimationFrame(loop);
  enterArena();
}
function enterArena(){
  if(uiReady) return; uiReady = true; t = 0; playing = true; $('#btnPlay').textContent = 'Pause'; resetFeed();
}

function prepNet(){
  NET.edges.forEach(e => {
    const n = e.geo.length; e.mx = new Float64Array(n); e.my = new Float64Array(n); e.cum = new Float64Array(n);
    for(let i=0;i<n;i++){ const m = merc(e.geo[i][0], e.geo[i][1]); e.mx[i]=m[0]; e.my[i]=m[1]; }
    let tot = 0; for(let i=1;i<n;i++){ tot += Math.hypot(e.mx[i]-e.mx[i-1], e.my[i]-e.my[i-1]); e.cum[i]=tot; }
    if(tot>0) for(let i=0;i<n;i++) e.cum[i]/=tot;
  });
  NET.inEdges = NET.nodes.map(()=>[]);
  NET.edges.forEach(e => NET.inEdges[e.to].push(e.id));
  NET.nodes.forEach(n => { const m = merc(n.lat, n.lon); n.mx=m[0]; n.my=m[1]; });
  const seen = new Set(); NET.links = [];
  NET.edges.forEach(e => { const a = NET.nodes[e.from], b = NET.nodes[e.to]; if(a.signal && b.signal){ const k = Math.min(a.id,b.id)+'_'+Math.max(a.id,b.id); if(!seen.has(k)){ seen.add(k); NET.links.push([a.id,b.id]); } } });
  const sg = NET.nodes.filter(n => n.signal); NET.hub = [sg.reduce((a,n)=>a+n.mx,0)/sg.length, sg.reduce((a,n)=>a+n.my,0)/sg.length];
  let la=[],lo=[]; NET.nodes.forEach(n=>{la.push(n.lat);lo.push(n.lon)});
  NET.bounds = [[Math.min(...la),Math.min(...lo)],[Math.max(...la),Math.max(...lo)]];
}

async function loadScenario(sc){
  scenario = sc; $('#scenario').value = sc;
  if(!cache[sc]) cache[sc] = await jget(`data/replay_${sc}.json`);
  PACK = cache[sc];
  $('#scenarioNote').textContent = NOTES[sc] || '';
  document.querySelectorAll('#scn button').forEach(b => { const on = b.dataset.k === sc; b.classList.toggle('act', on); b.setAttribute('aria-pressed', on); if(on) b.scrollIntoView({block:'nearest', inline:'center', behavior:'smooth'}); });
  $('#durTxt').textContent = mmss(PACK.duration);
  $('#scrub').max = PACK.duration;
  t = 0; endHold = 0; finished = false; peakQ = 10; resetFeed();
  rebuildData(); updateStaticUI(); if(sel!=null) buildInspector();
  $('#runResult').hidden = true;
}

function rebuildData(){
  panels.forEach((p, i) => {
    const k = keys[i]; p.key = k;
    const c = PACK && PACK.controllers[k];
    p.ctrl = c ? decode(c) : null;
    p.el.querySelector('h3 span').textContent = NAMES[k];
    p.el.style.setProperty('--col', i===0 ? COL.fixed30 : COL[k]);
    const ro = p.el.querySelector('.sub');
    ro.textContent = i===0 ? 'Baseline: every signal runs on a fixed timer' : i===1 ? 'One AI sees every junction and sets every light' : 'One AI per junction, coordinating with its neighbours';
  });
}

function decode(c){
  const R = c.replay;
  const veh = R.vehicles.map(v => ({f: Int32Array.from(v[1]), cur: 0, lastT: -1}));
  return {metrics: c.metrics, veh, sig: R.signals.map(l => ({log: l, cur: 0})), series: R.series, T: R.T, label: c.label};
}

/* ---------------------------------------------------------------- panels */
function buildPanels(){
  const host = $('#panels'), race = $('#race');
  for(let i=0;i<3;i++){
    const el = document.createElement('div'); el.className='pn';
    el.innerHTML = `<h3><span></span><em>—</em></h3><div class="sub"></div><div class="map"></div>
      <div class="stats"><div><small>Waiting at red</small><b data-s="q">0</b></div><div><small>Trips finished</small><b data-s="done">0</b></div><div><small>Vehicles on road</small><b data-s="on">0</b></div></div><div class="meter"><i></i></div>`;
    host.appendChild(el);
    const map = L.map(el.querySelector('.map'), {zoomControl: i===0, attributionControl: i===0, zoomAnimation:false, fadeAnimation:false,
      markerZoomAnimation:false, zoomSnap:.25, minZoom:11, maxZoom:17, preferCanvas:true});
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {attribution:'© OpenStreetMap contributors', maxZoom:19, className:'darktiles'}).addTo(map);
    map.fitBounds(NET.bounds, {padding:[12,12], animate:false});
    const cv = document.createElement('canvas'); cv.className='canvasov'; map.getContainer().appendChild(cv);
    const lane = document.createElement('div'); lane.className='lane';
    lane.innerHTML = `<div class="nm"><b></b><span>0 trips</span></div><div class="bar"><i></i></div>`;
    race.appendChild(lane);
    panels.push({el, map, cv, ctx: cv.getContext('2d'), lane, key: keys[i], ctrl: null, stat: {q:el.querySelector('[data-s=q]'), done:el.querySelector('[data-s=done]'), on:el.querySelector('[data-s=on]')},
      badge: el.querySelector('em'), qNow:0, doneNow:0, onNow:0, disp:{q:0,done:0,on:0}, meter: el.querySelector('.meter i'), ripples:[], prevSt:null});
  }
  panels.forEach(p => {
    p.map.on('click', ev => pickJunction(p.map, ev.latlng));
    p.map.on('mousemove', ev => { if(tilt){ hoverNode = null; return; } hoverNode = nearSignal(p.map, ev.latlng, 18); p.map.getContainer().style.cursor = hoverNode != null ? 'pointer' : ''; });
    p.map.on('mouseout', () => { hoverNode = null; });
  });
  let syncing = false;
  panels.forEach(p => p.map.on('move zoom', () => {
    if(syncing) return; syncing = true;
    panels.forEach(o => { if(o!==p) o.map.setView(p.map.getCenter(), p.map.getZoom(), {animate:false}); });
    syncing = false;
  }));
  window.addEventListener('resize', resizeMaps); setTimeout(resizeMaps, 300);
  panels.forEach(sizeCanvas);
}
function resizeMaps(){ panels.forEach(p => { p.map.invalidateSize(); sizeCanvas(p); }); }
function sizeCanvas(p){
  const s = p.map.getSize(), d = window.devicePixelRatio || 1;
  p.cv.width = s.x*d; p.cv.height = s.y*d; p.cv.style.width = s.x+'px'; p.cv.style.height = s.y+'px';
  p.ctx.setTransform(d,0,0,d,0,0); p.size = s;
}

/* ---------------------------------------------------------------- sampling */
function sample(p, tt){
  const c = p.ctrl; if(!c) return;
  const E = NET.edges; const sf = scenario==='rain' ? 0.72 : 1;
  const n = c.veh.length;
  if(!p.ve || p.ve.length < n){ p.ve = new Int16Array(n); p.vf = new Float32Array(n); p.vw = new Uint8Array(n); }
  if(!p.wc) p.wc = new Int32Array(E.length);
  p.wc.fill(0);
  let m=0, done=0, wait=0;
  for(let i=0;i<n;i++){
    const v = c.veh[i], f = v.f, L = f.length;
    let k = v.cur; if(tt < v.lastT) k = 0; v.lastT = tt;
    while(k*4+3 < L && f[k*4] !== -9 && f[k*4+2] !== -1 && f[k*4+2] <= tt) k++;
    v.cur = k; const b = k*4;
    if(b >= L || f[b] === -9){ if(L>0) done++; continue; }
    const e = f[b], te = f[b+1]; if(tt < te) continue;
    const ed = E[e], td = f[b+2], lim = Math.max(0, ed.len - f[b+3]*7.5), s = ed.speed*sf*(tt-te);
    let pos = s, w = 0;
    if(s >= lim){ pos = lim; if(td === -1 || td > tt + 0.5){ w = 1; wait++; p.wc[e]++; } }
    p.ve[m] = e; p.vf[m] = ed.len>0 ? pos/ed.len : 0; p.vw[m] = w; m++;
  }
  p.nVeh = m; p.qNow = wait; p.doneNow = done; p.onNow = m;
}

function signalState(c, k, tt){
  const s = c.sig[k]; const log = s.log; let i = s.cur; if(i >= log.length || log[i][0] > tt) i = 0;
  while(i+1 < log.length && log[i+1][0] <= tt) i++; s.cur = i; return log[i][1];
}

/* ---------------------------------------------------------------- drawing */
function draw(p, tt, now){
  const ctx = p.ctx, size = p.size, map = p.map;
  ctx.clearRect(0,0,size.x,size.y);
  const z = map.getZoom(), W = 256*Math.pow(2,z), ct = map.getCenter(), cm = merc(ct.lat, ct.lng);
  const ox = cm[0]*W - size.x/2, oy = cm[1]*W - size.y/2;
  const zs = Math.max(.7, Math.min(2.2, Math.pow(2, z-13.2)));
  const E = NET.edges, c = p.ctrl;
  // roads
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for(const pass of [0,1]){
    for(let ei=0; ei<E.length; ei++){
      const e = E[ei], n = e.mx.length; if(n<2) continue;
      const wdt = (e.imp>=3?4.6:e.imp===2?3.6:2.6)*zs;
      ctx.beginPath();
      for(let i=0;i<n;i++){
        let x = e.mx[i]*W-ox, y = e.my[i]*W-oy;
        const j = i>0 ? i-1 : 0, j2 = i>0 ? i : 1;
        let dx = e.mx[j2]-e.mx[j], dy = e.my[j2]-e.my[j]; const l = Math.hypot(dx,dy)||1;
        const off = 2.2*zs; x += dy/l*off; y -= dx/l*off;
        i===0 ? ctx.moveTo(x,y) : ctx.lineTo(x,y);
      }
      if(pass===0){ ctx.strokeStyle='rgba(255,255,255,.92)'; ctx.lineWidth = wdt+2.6*zs; ctx.stroke(); }
      else {
        const r = c ? p.wc[ei]/Math.max(3, e.cap*.55) : 0;
        ctx.strokeStyle = congColor(r, r>0 ? 1 : .8); ctx.lineWidth = wdt*.6 + r*1.4; ctx.stroke();
      }
    }
  }
  // per-junction queue + brain overlay
  if(c){
    if(!p.nq) p.nq = new Float32Array(NET.nodes.length);
    for(const nd of NET.nodes){ if(!nd.signal) continue; let q = 0; for(const ei of NET.inEdges[nd.id]) q += p.wc[ei]; p.nq[nd.id] = q; }
    if(brainView) drawBrain(p, ctx, W, ox, oy, zs, now, tt);
  }
  // signals
  if(c){
    if(!p.prevSt) p.prevSt = new Int8Array(NET.nodes.length).fill(-5);
    for(const nd of NET.nodes){
      if(!nd.signal) continue;
      const st = signalState(c, nd.sidx, tt);
      const nx = nd.mx*W-ox, ny = nd.my*W-oy;
      if(st !== p.prevSt[nd.sidx]){ if(p.prevSt[nd.sidx] !== -5 && st >= 0 && playing && speedX <= 40 && p.ripples.length < 40) p.ripples.push({id:nd.id, born:now, ph:st, cmd:p.key==='central'}); p.prevSt[nd.sidx] = st; }
      for(const ei of NET.inEdges[nd.id]){
        const e = E[ei], n = e.mx.length; if(n<2) continue;
        const f = 0.93; let j=1; while(j<n-1 && e.cum[j]<f) j++;
        const a = (f-e.cum[j-1])/Math.max(1e-9, e.cum[j]-e.cum[j-1]);
        let x = lerp(e.mx[j-1],e.mx[j],a)*W-ox, y = lerp(e.my[j-1],e.my[j],a)*W-oy;
        let dx = e.mx[j]-e.mx[j-1], dy = e.my[j]-e.my[j-1]; const l = Math.hypot(dx,dy)||1;
        x += dy/l*2.2*zs; y -= dx/l*2.2*zs;
        const col = st === -1 ? '#f2a900' : (st === e.phase ? '#1e9e55' : '#d93025');
        ctx.fillStyle = col; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(x,y,2.3*zs+.6,0,6.3); ctx.fill(); ctx.stroke();
      }
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(30,45,70,.45)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(nx,ny,5.5*zs,0,6.3); ctx.stroke();
    }
  }
  // vehicles
  if(c){
    const m = p.nVeh; ctx.lineCap = 'round';
    for(const wmode of [0,1]){
      const col = wmode ? '#d93025' : 'rgba(29,79,163,.85)';
      ctx.strokeStyle = col; ctx.lineWidth = (wmode?2.4:1.8)*zs;
      ctx.beginPath();
      for(let i=0;i<m;i++){
        if(p.vw[i] !== wmode) continue;
        const e = E[p.ve[i]], n = e.mx.length, f = Math.max(0, Math.min(1, p.vf[i]));
        let j = 1; while(j<n-1 && e.cum[j]<f) j++;
        const a = (f-e.cum[j-1])/Math.max(1e-9, e.cum[j]-e.cum[j-1]);
        let x = lerp(e.mx[j-1],e.mx[j],a)*W-ox, y = lerp(e.my[j-1],e.my[j],a)*W-oy;
        const dx = e.mx[j]-e.mx[j-1], dy = e.my[j]-e.my[j-1], l = Math.hypot(dx,dy)||1;
        const ux = dx/l, uy = dy/l; x += uy*2.2*zs; y -= ux*2.2*zs;
        const len = (wmode ? 1.6 : 4.5)*zs; ctx.moveTo(x-ux*len, y-uy*len); ctx.lineTo(x,y);
      }
      ctx.stroke();
    }
    // switching ripples
    for(let i=p.ripples.length-1;i>=0;i--){
      const r = p.ripples[i], age = (now - r.born)/700; if(age >= 1){ p.ripples.splice(i,1); continue; }
      const nd = NET.nodes[r.id], x = nd.mx*W-ox, y = nd.my*W-oy;
      ctx.strokeStyle = r.ph === 0 ? `rgba(43,143,214,${.6*(1-age)})` : `rgba(192,72,159,${.6*(1-age)})`; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(x,y,(5+age*20)*zs,0,6.3); ctx.stroke();
      if(r.cmd && brainView){ const hx = NET.hub[0]*W-ox, hy = NET.hub[1]*W-oy, f = Math.min(1, age*2.2); ctx.fillStyle = `rgba(109,63,216,${1-age})`;
        ctx.beginPath(); ctx.arc(hx+(x-hx)*f, hy+(y-hy)*f, 2.6*zs, 0, 6.3); ctx.fill(); }
    }
  }
  // hover compare tooltip (same junction shown on all three maps)
  if(hoverNode != null){
    const nd = NET.nodes[hoverNode], x = nd.mx*W-ox, y = nd.my*W-oy;
    ctx.strokeStyle = '#0f1b2d'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x,y,10*zs,0,6.3); ctx.stroke();
    if(c){
      let wq = 0; for(const ei of NET.inEdges[nd.id]) wq += p.wc[ei];
      const st = signalState(c, nd.sidx, tt), stTxt = st === -1 ? 'switching…' : (st === 0 ? 'green ↔ phase A' : 'green ↔ phase B');
      const l1 = `#${nd.sidx} ${junctionName(nd)}`, l2 = `${wq} waiting · ${stTxt}`;
      ctx.font = '600 11px Inter,Segoe UI,sans-serif'; const w = Math.max(ctx.measureText(l1).width, ctx.measureText(l2).width) + 18;
      let bx = Math.min(size.x - w - 6, Math.max(6, x + 14)), by = Math.max(6, y - 48);
      ctx.fillStyle = 'rgba(255,255,255,.98)'; ctx.strokeStyle = p.el.style.getPropertyValue('--col') || '#334'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx,by,w,38,8) : ctx.rect(bx,by,w,38); ctx.fill(); ctx.stroke();
      ctx.textAlign = 'left'; ctx.fillStyle = '#0f1b2d'; ctx.fillText(l1, bx+9, by+16);
      ctx.fillStyle = wq > 12 ? '#c5221f' : '#176b3a'; ctx.fillText(l2, bx+9, by+31); ctx.textAlign = 'center';
    }
  }
  if(sel!=null){ const nd = NET.nodes[sel], x = nd.mx*W-ox, y = nd.my*W-oy, pl = (Math.sin(now/200)+1)/2;
    ctx.strokeStyle = `rgba(255,255,255,${.9-pl*.4})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x,y,(9+pl*5)*zs,0,6.3); ctx.stroke(); }
  // landmarks & scenario overlays
  ctx.font = `600 ${Math.round(10*Math.max(.9,zs))}px Inter,Segoe UI,sans-serif`; ctx.textAlign='center';
  for(const nm of LM_NAMES){ const id = NET.landmarks[nm]; if(id==null) continue; const nd = NET.nodes[id];
    const x = nd.mx*W-ox, y = nd.my*W-oy-9*zs;
    ctx.fillStyle = 'rgba(255,255,255,.9)'; const w = ctx.measureText(nm).width+10; ctx.fillRect(x-w/2,y-9,w,13);
    ctx.fillStyle = '#1f2d44'; ctx.fillText(nm, x, y+1); }
  const pulse = (Math.sin(now/260)+1)/2;
  if(scenario==='accident' && tt>=300 && tt<1300){
    const e = E[NET.accident_edge], k = Math.floor(e.mx.length/2);
    const x = (e.mx[k-1]+e.mx[k])/2*W-ox, y = (e.my[k-1]+e.my[k])/2*W-oy;
    ctx.strokeStyle = `rgba(255,70,90,${.9-pulse*.5})`; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.arc(x,y,(9+pulse*12)*zs,0,6.3); ctx.stroke();
    ctx.fillStyle='#c5221f'; ctx.font = `700 ${Math.round(12*zs)}px Inter,sans-serif`; ctx.fillText('ACCIDENT', x, y-16*zs);
  }
  if(scenario==='event'){
    const nd = NET.nodes[NET.stadium], x = nd.mx*W-ox, y = nd.my*W-oy;
    ctx.strokeStyle = `rgba(109,40,217,${.8-pulse*.5})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x,y,(12+pulse*16)*zs,0,6.3); ctx.stroke();
    ctx.fillStyle='#5b21b6'; ctx.font = `700 ${Math.round(11*zs)}px Inter,sans-serif`; ctx.fillText('STADIUM EVENT', x, y-18*zs);
  }
  if(scenario==='rain'){
    ctx.strokeStyle='rgba(40,90,170,.32)'; ctx.lineWidth=1; ctx.beginPath();
    for(let i=0;i<70;i++){ const sx=((i*97.3+now*.25*(1+(i%3)*.3))%(size.x+60))-30, sy=((i*61.7+now*.7)%(size.y+40))-20; ctx.moveTo(sx,sy); ctx.lineTo(sx-4,sy+11); }
    ctx.stroke();
  }
}

function drawBrain(p, ctx, W, ox, oy, zs, now, tt){
  const c = p.ctrl, X = n => n.mx*W-ox, Y = n => n.my*W-oy;
  ctx.save(); ctx.lineCap = 'round';
  if(p.key === 'central'){
    const hx = NET.hub[0]*W-ox, hy = NET.hub[1]*W-oy;
    for(const nd of NET.nodes){ if(!nd.signal) continue;
      const x = X(nd), y = Y(nd), load = Math.min(1, p.nq[nd.id]/14);
      ctx.strokeStyle = `rgba(109,63,216,${.28+load*.4})`; ctx.lineWidth = 1.1; ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(hx,hy); ctx.stroke();
      const f = ((now/1500) + nd.id*.137) % 1; ctx.fillStyle = `rgba(109,63,216,${.65+load*.35})`; ctx.beginPath(); ctx.arc(x+(hx-x)*f, y+(hy-y)*f, (1.8+load*1.8)*zs, 0, 6.3); ctx.fill(); }
    const pu = (Math.sin(now/280)+1)/2; ctx.fillStyle = 'rgba(109,63,216,.16)'; ctx.beginPath(); ctx.arc(hx,hy,(9+pu*4)*zs,0,6.3); ctx.fill(); ctx.shadowBlur = 0;
    ctx.strokeStyle = '#6d3fd8'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(hx,hy,7*zs,0,6.3); ctx.stroke();
    ctx.font = `800 ${Math.round(9*Math.max(.9,zs))}px Inter,sans-serif`; ctx.textAlign = 'center'; ctx.fillStyle = '#3b1f8f'; ctx.fillText('CENTRAL BRAIN', hx, hy-13*zs);
  } else if(p.key === 'marl'){
    NET.links.forEach(([a,b],i) => { const A = NET.nodes[a], B = NET.nodes[b], load = Math.min(1, (p.nq[a]+p.nq[b])/22);
      ctx.strokeStyle = `rgba(8,122,99,${.3+load*.4})`; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(X(A),Y(A)); ctx.lineTo(X(B),Y(B)); ctx.stroke();
      const f = ((now/1100) + i*.173) % 1; ctx.fillStyle = `rgba(8,122,99,${.7+load*.3})`;
      ctx.beginPath(); ctx.arc(X(A)+(X(B)-X(A))*f, Y(A)+(Y(B)-Y(A))*f, (1.7+load*1.6)*zs, 0, 6.3); ctx.fill();
      ctx.beginPath(); ctx.arc(X(B)+(X(A)-X(B))*f, Y(B)+(Y(A)-Y(B))*f, (1.4+load*1.3)*zs, 0, 6.3); ctx.fill(); });
  } else if(p.key === 'fixed30' || p.key === 'fixed60'){
    const per = p.key === 'fixed60' ? 60 : 30;
    for(const nd of NET.nodes){ if(!nd.signal) continue; const st = signalState(c, nd.sidx, tt), log = c.sig[nd.sidx].log, start = log[c.sig[nd.sidx].cur][0];
      const f = st === -1 ? 1 : Math.min(1, (tt-start)/per);
      ctx.strokeStyle = st === -1 ? 'rgba(242,169,0,.95)' : 'rgba(176,79,7,.85)'; ctx.lineWidth = 2.2*zs; ctx.beginPath(); ctx.arc(X(nd),Y(nd),8.5*zs,-Math.PI/2,-Math.PI/2+f*6.2832); ctx.stroke(); }
  }
  ctx.restore();
}

/* ---------------------------------------------------------------- main loop */
let uiTick = 0;
function loop(ts){
  const dt = lastTs ? Math.min(.1,(ts-lastTs)/1000) : 0; lastTs = ts;
  if(PACK){
    if(playing){
      if(t >= PACK.duration){
        if(!finished){ finished = true; onFinish(); }
        endHold += dt; if(endHold > (tour?5:8)){ if(tour) nextScenario(); else { t = 0; endHold = 0; finished = false; resetFeed(); } } }
      else t = Math.min(PACK.duration, t + dt*speedX);
    }
    if(t < PACK.duration - 2) finished = false;
    panels.forEach(p => { sample(p, t); draw(p, t, ts); });
    if(++uiTick % 4 === 0){ feedTick(); updateLive(); audioTick(); }
  }
  requestAnimationFrame(loop);
}

/* ---------------------------------------------------------------- fx: background, confetti, title cards */
let bgc, bgx, fxc, fxx, streaks = [], parts = [];
function setupFx(){
  bgc = $('#bgfx'); bgx = bgc.getContext('2d'); fxc = $('#fx'); fxx = fxc.getContext('2d');
  const rs = () => { bgc.width = fxc.width = innerWidth; bgc.height = fxc.height = innerHeight; };
  rs(); addEventListener('resize', rs);
  const cols = ['255,169,77','177,151,252','45,226,192'];
  streaks = Array.from({length:48}, (_,i) => ({x:Math.random(), y:Math.random(), v:.03+Math.random()*.09, l:60+Math.random()*180, c:cols[i%3], vert:i%4===0, dir:Math.random()<.5?1:-1}));
  addEventListener('mousemove', e => { $('#glow').style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, {passive:true});
}
function bgDraw(dt){
  const w = bgc.width, h = bgc.height; bgx.clearRect(0,0,w,h); bgx.globalCompositeOperation = 'lighter'; bgx.lineWidth = 1.6; bgx.lineCap = 'round';
  for(const s of streaks){
    s.x += s.v*dt*s.dir; if(s.x > 1.3) s.x = -.3; if(s.x < -.3) s.x = 1.3;
    const px = s.x*w, py = s.y*h, dx = s.vert ? 0 : s.l*s.dir, dy = s.vert ? s.l*s.dir : 0;
    const X = s.vert ? s.y*w : px, Y = s.vert ? s.x*h : py;
    const g = bgx.createLinearGradient(X,Y,X-dx,Y-dy); g.addColorStop(0,`rgba(${s.c},.55)`); g.addColorStop(1,`rgba(${s.c},0)`);
    bgx.strokeStyle = g; bgx.beginPath(); bgx.moveTo(X,Y); bgx.lineTo(X-dx,Y-dy); bgx.stroke();
  }
  bgx.globalCompositeOperation = 'source-over';
}
function burst(col){
  for(let i=0;i<160;i++) parts.push({x:innerWidth/2+(Math.random()-.5)*240, y:innerHeight*.38, vx:(Math.random()-.5)*1000, vy:-Math.random()*800-150, age:0,
    life:2.2+Math.random()*1.4, c:i%3 ? col : (i%2 ? '#ffd43b' : '#ffffff'), s:3+Math.random()*5, r:Math.random()*6, vr:(Math.random()-.5)*16});
}
function fxDraw(dt){
  fxx.clearRect(0,0,fxc.width,fxc.height); if(!parts.length) return;
  for(let i=parts.length-1;i>=0;i--){
    const q = parts[i]; q.age += dt; if(q.age > q.life){ parts.splice(i,1); continue; }
    q.vy += 1500*dt; q.vx *= .992; q.x += q.vx*dt; q.y += q.vy*dt; q.r += q.vr*dt;
    fxx.globalAlpha = Math.min(1, (q.life-q.age)*1.4); fxx.save(); fxx.translate(q.x,q.y); fxx.rotate(q.r); fxx.fillStyle = q.c; fxx.fillRect(-q.s/2,-q.s/4,q.s,q.s/2); fxx.restore();
  }
  fxx.globalAlpha = 1;
}
function showTitle(big, sub, col, line){
  const el = $('#titlecard'); el.innerHTML = `<div class="tc" style="--tc:${col}"><small>${sub}</small><b>${big}</b>${line ? `<em>${line}</em>` : ''}</div>`;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
}
function onFinish(){
  const ps = panels.filter(p => p.ctrl && p.ctrl.metrics && p.ctrl.metrics.avg_wait_s != null); if(!ps.length) return;
  const w = ps.slice().sort((a,b) => a.ctrl.metrics.avg_wait_s - b.ctrl.metrics.avg_wait_s)[0], l = ps[0];
  const col = w === panels[0] ? COL.fixed30 : COL[w.key];
  const txt = w === l ? 'The baseline held its own this time' : `${w.ctrl.metrics.avg_wait_s.toFixed(0)} s average wait vs ${l.ctrl.metrics.avg_wait_s.toFixed(0)} s for ${SHORT[l.key]}`;
  $('#runResult').innerHTML = `<b>Run complete.</b> ${SHORT[w.key]} finished with the lowest average wait: ${txt}.`; $('#runResult').hidden = false;
  pushFeed('🏆', `Final: ${SHORT[w.key]} win this run. ${txt}`, 'good');
}

/* ---------------------------------------------------------------- live event feed */
function resetFeed(){ feed.items = []; feed.leader = -1; feed.maxQ = [0,0,0]; feed.fired = {}; feed.nextMile = 300; lastFeedT = 0; renderFeed(); }
function pushFeed(icon, txt, cls){ feed.items.unshift({t, icon, txt, cls: cls||''}); if(feed.items.length > 6) feed.items.length = 6; renderFeed(); }
const TAGS = {'☀':'SCENARIO','🌅':'SCENARIO','🌆':'SCENARIO','🏟':'EVENT','🌧':'WEATHER','🚦':'TRAFFIC','⚠':'INCIDENT','✅':'CLEARED','🏁':'LEAD','🚨':'QUEUE','⏱':'UPDATE','🏆':'FINAL'};
function renderFeed(){ $('#feed').innerHTML = feed.items.map(i => `<div class="fi ${i.cls}"><span>${mmss(i.t)}</span><em class="tg">${TAGS[i.icon]||'INFO'}</em><i class="tx">${i.txt}</i></div>`).join(''); }
function feedTick(){
  if(!PACK || !uiReady) return;
  if(t < lastFeedT - 2) resetFeed();
  lastFeedT = t; if(t < 1) return;
  (SC_EVENTS[scenario]||[]).forEach(e => { if(t >= e.at && !feed.fired[e.id]){ feed.fired[e.id] = 1; if(t - e.at < 40) pushFeed(e.icon, e.txt, e.cls); } });
  if(t >= feed.nextMile && t < PACK.duration){
    const m = Math.floor(t/300)*300, fresh = t - m < 30; feed.nextMile = m + 300;
    if(fresh && panels[0].qNow > 0){ const q0 = panels[0].qNow, q2 = panels[2].qNow, q1 = panels[1].qNow, best = q2 <= q1 ? [q2,'Local AIs'] : [q1,'Central brain'];
      pushFeed('⏱', `${best[1]} hold ${best[0]} vehicles at red vs ${q0} on fixed timers (${q0 ? Math.round((1-best[0]/q0)*100) : 0}% fewer)`, best[0] < q0 ? 'good' : 'bad'); }
  }
  const dn = panels.map(p => p.doneNow), mx = Math.max(...dn), who = dn.indexOf(mx), sorted = dn.slice().sort((a,b) => b-a);
  if(t > 120 && sorted[0] - sorted[1] >= 5){
    if(feed.leader === -1) feed.leader = who;
    else if(who !== feed.leader){ feed.leader = who; pushFeed('🏁', `${SHORT[panels[who].key]} take the lead, +${sorted[0]-sorted[1]} trips`, 'good'); chime([660,880]); say(`${SHORT[panels[who].key]} take the lead.`); }
  }
  panels.forEach((p,i) => { if(p.qNow > 100 && p.qNow >= feed.maxQ[i] + 45){ feed.maxQ[i] = p.qNow; pushFeed('🚨', `${SHORT[p.key]} queue peaks at ${p.qNow} vehicles`, 'bad'); } });
}

/* ---------------------------------------------------------------- UX helpers */
let toastTm = 0;
function toast(msg){ const el = $('#toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(toastTm); toastTm = setTimeout(() => el.classList.remove('show'), 1900); }
function buildPills(){
  $('#scn').innerHTML = Object.keys(RES.scenarios).map((k,i) => `<button data-k="${k}" style="--sc:${SC_TITLE[k][1]}" aria-pressed="false"><span class="n">${i+1}</span>${SC_TITLE[k][0]}</button>`).join('');
  $('#scn').onclick = e => { const b = e.target.closest('button'); if(b){ loadScenario(b.dataset.k); } };
}
function toggleHelp(on){
  const m = $('#help'); m.hidden = !on; if(on){ $('#helpX').focus(); } else if(uiReady) $('#btnHelp').focus({preventScroll:true});
}
function setupSecNav(){
  const links = [...document.querySelectorAll('#secnav a')], targets = links.map(a => a.getAttribute('href') === '#top' ? document.body : document.querySelector(a.getAttribute('href')));
  const upd = () => { let cur = 0; targets.forEach((el,i) => { if(el && el.getBoundingClientRect().top < innerHeight*.2) cur = i; }); links.forEach((a,i) => a.classList.toggle('on', i === cur)); };
  addEventListener('scroll', upd, {passive:true}); upd();
  links.forEach(a => a.addEventListener('click', e => { e.preventDefault(); const el = a.getAttribute('href') === '#top' ? null : document.querySelector(a.getAttribute('href')); el ? el.scrollIntoView({behavior:'smooth', block:'start'}) : window.scrollTo({top:0, behavior:'smooth'}); }));
}

/* ---------------------------------------------------------------- extras: reveal, cinema, csv */
function setupReveal(){
  const els = document.querySelectorAll('.verdict,.impact,#inspector,.champ>.card,.grid2>.card,.card.wide');
  if(!('IntersectionObserver' in window)){ return; }
  const io = new IntersectionObserver(es => es.forEach(e => { if(e.isIntersecting){ e.target.classList.add('in'); io.unobserve(e.target); } }), {threshold:.08});
  els.forEach((el,i) => { el.classList.add('reveal'); el.style.transitionDelay = (i%3)*90+'ms'; io.observe(el); });
}
function toggleBrain(){ brainView = !brainView; $('#btnBrain').classList.toggle('on', brainView); toast(brainView ? 'Brain view on: how each controller thinks' : 'Brain view off'); }
function toggleTilt(){ tilt = !tilt; document.body.classList.toggle('tilt', tilt); $('#btnTilt').classList.toggle('on', tilt); hoverNode = null; toast(tilt ? '3D tilt on (hover is disabled while tilted)' : '3D tilt off'); }
function initAudio(){
  const ctx = new (window.AudioContext || window.webkitAudioContext)(), master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
  const voices = [110,165,220].map((f,i) => { const o = ctx.createOscillator(), g = ctx.createGain(), pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    o.type = i === 2 ? 'sine' : 'triangle'; o.frequency.value = f; g.gain.value = 0.03; if(pan){ pan.pan.value = i-1; o.connect(g); g.connect(pan); pan.connect(master); } else { o.connect(g); g.connect(master); } o.start(); return {o,g,base:f}; });
  return {ctx, master, voices};
}
function toggleSound(){
  sound = !sound; $('#btnSound').classList.toggle('on', sound);
  if(sound){ au = au || initAudio(); au.ctx.resume(); au.master.gain.setTargetAtTime(.55, au.ctx.currentTime, .3); toast('Sound and narrator on. Pitch rises with congestion'); say('Sound and narrator on.'); }
  else { if(au) au.master.gain.setTargetAtTime(0, au.ctx.currentTime, .1); if(window.speechSynthesis) speechSynthesis.cancel(); toast('Sound off'); }
}
function audioTick(){
  if(!sound || !au) return;
  panels.forEach((p,i) => { const r = Math.min(1, p.qNow/Math.max(peakQ,1)), v = au.voices[i], now = au.ctx.currentTime;
    v.o.frequency.setTargetAtTime(v.base*(1+r*.9), now, .25); v.g.gain.setTargetAtTime(playing ? .012+r*.05 : 0, now, .2); });
}
function chime(freqs){
  if(!sound || !au) return; const now = au.ctx.currentTime;
  freqs.forEach((f,i) => { const o = au.ctx.createOscillator(), g = au.ctx.createGain(); o.type = 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0, now+i*.11); g.gain.linearRampToValueAtTime(.35, now+i*.11+.02); g.gain.exponentialRampToValueAtTime(.001, now+i*.11+.6);
    o.connect(g); g.connect(au.master); o.start(now+i*.11); o.stop(now+i*.11+.7); });
}
function say(txt){ if(!sound || !window.speechSynthesis) return; try{ speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(txt); u.rate = 1.05; u.pitch = 1; speechSynthesis.speak(u); }catch(e){} }
function toggleTiles(){ const on = document.body.classList.toggle('notiles'); toast(on ? 'Street map hidden' : 'Street map shown'); }
function toggleCinema(force){
  const on = typeof force === 'boolean' ? force : !document.body.classList.contains('cinema');
  document.body.classList.toggle('cinema', on); $('#btnCinema').classList.toggle('on', on); toast(on ? 'Cinema mode. Press F or Esc to exit' : 'Cinema mode off');
  setTimeout(() => { resizeMaps(); panels.forEach(p => p.map.fitBounds(NET.bounds, {padding:[12,12], animate:false})); window.scrollTo({top:0}); }, 60);
}
function exportCSV(){
  const rows = [['scenario','controller', ...METRICS.flatMap(m => [m[1]+' mean', m[1]+' std'])]];
  Object.entries(RES.results).forEach(([sc,R]) => Object.entries(R).forEach(([k,v]) => rows.push([RES.scenarios[sc], NAMES[k], ...METRICS.flatMap(([m]) => [v.agg[m].mean.toFixed(3), v.agg[m].std.toFixed(3)])])));
  const blob = new Blob([rows.map(r => r.map(x => `"${String(x).replace(/"/g,'""')}"`).join(',')).join('\n')], {type:'text/csv'});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'hyderabad-traffic-arena-results.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function nearSignal(map, ll, rad){
  const pt = map.latLngToContainerPoint(ll); let best = null, bd = rad;
  NET.nodes.forEach(n => { if(!n.signal) return; const q = map.latLngToContainerPoint([n.lat, n.lon]); const d = Math.hypot(q.x-pt.x, q.y-pt.y); if(d < bd){ bd = d; best = n.id; } });
  return best;
}
function setupChartHover(){
  const cv = $('#chartLive');
  cv.addEventListener('mousemove', e => { const r = cv.getBoundingClientRect(); chartHover = e.clientX - r.left; });
  cv.addEventListener('mouseleave', () => { chartHover = null; });
  cv.addEventListener('click', e => { const r = cv.getBoundingClientRect(), pad = {l:44,r:12}; const f = (e.clientX - r.left - pad.l)/(cv.clientWidth - pad.l - pad.r); t = Math.max(0, Math.min(PACK.duration, f*PACK.duration)); });
  cv.style.cursor = 'crosshair';
}

function updateLive(){
  $('#clockTxt').textContent = mmss(t); if(document.activeElement !== $('#scrub')) $('#scrub').value = t;
  const dones = panels.map(p => p.doneNow);
  const maxFinal = Math.max(1, ...panels.map(p => p.ctrl ? p.ctrl.metrics.throughput : 0));
  const lead = Math.max(...dones);
  panels.forEach(p => { if(p.qNow > peakQ) peakQ = p.qNow; });
  panels.forEach((p,i) => {
    const D = p.disp; for(const k of ['q','done','on']){ const tgt = k==='q' ? p.qNow : k==='done' ? p.doneNow : p.onNow; D[k] += (tgt - D[k])*.4; if(Math.abs(tgt-D[k]) < .5) D[k] = tgt; }
    p.stat.q.textContent = Math.round(D.q); p.stat.done.textContent = Math.round(D.done).toLocaleString(); p.stat.on.textContent = Math.round(D.on).toLocaleString();
    const rq = Math.min(1, p.qNow/peakQ); p.meter.style.width = (rq*100).toFixed(1)+'%'; p.meter.style.background = congColor(rq, 1); p.meter.style.color = congColor(rq, 1);
    const first = t > 60 && p.doneNow === lead && dones.filter(d => d===lead).length === 1;
    p.el.classList.toggle('lead', first);
    p.badge.textContent = first ? 'LEADING' : (t<=60 ? 'STANDBY' : `${p.doneNow-lead} trips`); p.badge.className = first ? 'first' : '';
    const L = p.lane; L.querySelector('b').textContent = SHORT[p.key]; L.querySelector('b').style.color = i===0?COL.fixed30:COL[p.key];
    L.querySelector('span').textContent = `${p.doneNow} trips · ${p.qNow} waiting`;
    const bar = L.querySelector('.bar i'); bar.style.width = (100*p.doneNow/maxFinal).toFixed(1)+'%'; bar.style.background = i===0?COL.fixed30:COL[p.key];
    bar.style.boxShadow = 'none';
  });
  drawLive(); drawInspector();
}

/* ---------------------------------------------------------------- charts */
function setupCanvas(cv){ if(!cv.dataset.h) cv.dataset.h = cv.getAttribute('height'); const d = window.devicePixelRatio||1, w = cv.clientWidth, h = +cv.dataset.h; cv.width = w*d; cv.height = h*d; cv.style.height = h+'px'; const g = cv.getContext('2d'); g.setTransform(d,0,0,d,0,0); return {g,w,h}; }
function axes(g, w, h, pad, ymax, xlabel, yfmt){
  g.strokeStyle = '#e6eaf1'; g.fillStyle = '#56677f'; g.font = '11px sans-serif'; g.textAlign='right'; g.lineWidth=1;
  for(let i=0;i<=4;i++){ const y = pad.t + (h-pad.t-pad.b)*(1-i/4); g.beginPath(); g.moveTo(pad.l,y); g.lineTo(w-pad.r,y); g.stroke(); g.fillText(yfmt(ymax*i/4), pad.l-6, y+4); }
}
function drawLive(){
  const cv = $('#chartLive'); if(!cv || !PACK) return; const {g,w,h} = setupCanvas(cv);
  const pad = {l:44,r:12,t:10,b:24}; const T = PACK.duration; let ymax = 10;
  const sets = panels.map((p,i) => ({col: i===0?COL.fixed30:COL[p.key], s: p.ctrl ? p.ctrl.series : [], key: p.key}));
  sets.forEach(S => S.s.forEach(r => ymax = Math.max(ymax, r[1]))); ymax = Math.ceil(ymax/50)*50;
  axes(g,w,h,pad,ymax,'', v => Math.round(v));
  const X = x => pad.l + (w-pad.l-pad.r)*x/T, Y = y => pad.t + (h-pad.t-pad.b)*(1-y/ymax);
  g.textAlign='center'; g.fillStyle='#56677f'; for(let m=0;m<=T;m+=300){ g.fillText(mmss(m), X(m), h-6); }
  if(scenario==='accident'){ g.fillStyle='rgba(217,48,37,.08)'; g.fillRect(X(300),pad.t,X(1300)-X(300),h-pad.t-pad.b); }
  sets.forEach(S => {
    g.strokeStyle = S.col; g.lineWidth = 2.2; g.shadowColor = S.col; g.shadowBlur = 0; g.beginPath(); let first = true;
    S.s.forEach(r => { if(r[0] > t) return; first ? g.moveTo(X(r[0]),Y(r[1])) : g.lineTo(X(r[0]),Y(r[1])); first = false; });
    g.stroke(); g.shadowBlur = 0;
  });
  g.strokeStyle='rgba(15,27,45,.55)'; g.beginPath(); g.moveTo(X(t),pad.t); g.lineTo(X(t),h-pad.b); g.stroke();
  if(chartHover != null && chartHover > pad.l && chartHover < w-pad.r){
    const th = (chartHover-pad.l)/(w-pad.l-pad.r)*T;
    g.setLineDash([4,4]); g.strokeStyle='rgba(15,27,45,.45)'; g.beginPath(); g.moveTo(chartHover,pad.t); g.lineTo(chartHover,h-pad.b); g.stroke(); g.setLineDash([]);
    const rows = sets.map(S => { let r = null; for(const q of S.s){ if(q[0] <= th) r = q; else break; } return r; });
    const lines = sets.map((S,i) => ({c:S.col, txt:`${SHORT[S.key]}: ${rows[i] ? rows[i][1] : '—'} waiting`}));
    rows.forEach((r,i) => { if(!r) return; g.fillStyle = sets[i].col; g.beginPath(); g.arc(X(r[0]),Y(r[1]),4.5,0,6.3); g.fill(); });
    g.font = '600 12px sans-serif'; const bw = Math.max(...lines.map(l => g.measureText(l.txt).width), 60) + 26, bh = 22 + lines.length*17;
    const bx = chartHover + 14 + bw > w ? chartHover - bw - 14 : chartHover + 14, by = pad.t + 4;
    g.fillStyle = 'rgba(255,255,255,.98)'; g.strokeStyle = '#c4cddb'; g.beginPath(); g.roundRect ? g.roundRect(bx,by,bw,bh,8) : g.rect(bx,by,bw,bh); g.fill(); g.stroke();
    g.textAlign = 'left'; g.fillStyle = '#56677f'; g.fillText(mmss(th) + '  (click to jump)', bx+10, by+16);
    lines.forEach((l,i) => { g.fillStyle = l.c; g.fillRect(bx+10, by+27+i*17, 8, 8); g.fillStyle = '#0f1b2d'; g.fillText(l.txt, bx+24, by+35+i*17); });
  }
}
function drawBar(kk=1){
  const cv = $('#chartBar'); const {g,w,h} = setupCanvas(cv); const R = RES.results[scenario]; if(!R) return;
  const order = ['fixed30','fixed60','maxpressure','central','marl'].filter(k => R[k]);
  const pad = {l:44,r:12,t:26,b:46}; let ymax = 10;
  order.forEach(k => ymax = Math.max(ymax, R[k].agg.avg_wait_s.mean + R[k].agg.avg_wait_s.std)); ymax = Math.ceil(ymax/20)*20;
  axes(g,w,h,pad,ymax,'', v => Math.round(v)+'s');
  const bw = (w-pad.l-pad.r)/order.length, base = R.fixed30.agg.avg_wait_s.mean;
  order.forEach((k,i) => {
    const m = R[k].agg.avg_wait_s.mean, sd = R[k].agg.avg_wait_s.std, x = pad.l + bw*i + bw*.18, bwid = bw*.64;
    const y = pad.t + (h-pad.t-pad.b)*(1-m*kk/ymax), y0 = h-pad.b;
    const gr = g.createLinearGradient(0,y,0,y0); gr.addColorStop(0, COL[k]); gr.addColorStop(1, COL[k]+'33');
    g.fillStyle = gr; g.shadowColor = COL[k]; g.shadowBlur = 0; g.fillRect(x,y,bwid,y0-y); g.shadowBlur = 0;
    g.fillStyle='#56677f'; g.font='11px sans-serif'; g.textAlign='center'; g.fillText(SHORT[k], x+bwid/2, h-pad.b+16);
    if(kk < .98) return;
    const ye1 = pad.t + (h-pad.t-pad.b)*(1-(m+sd)/ymax), ye0 = pad.t + (h-pad.t-pad.b)*(1-Math.max(0,m-sd)/ymax);
    g.strokeStyle = '#0f1b2d'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x+bwid/2,ye0); g.lineTo(x+bwid/2,ye1); g.moveTo(x+bwid/2-5,ye1); g.lineTo(x+bwid/2+5,ye1); g.moveTo(x+bwid/2-5,ye0); g.lineTo(x+bwid/2+5,ye0); g.stroke();
    g.textAlign='center'; g.fillStyle='#0f1b2d'; g.font='700 13px Inter,sans-serif'; g.fillText(fmt(m,0)+'s', x+bwid/2, ye1-6);
    if(k!=='fixed30'){ const d = (base-m)/base*100; g.fillStyle = '#fff'; g.font='700 11px Inter,sans-serif'; g.fillText((d>=0?'−':'+')+Math.abs(d).toFixed(0)+'%', x+bwid/2, y+16); }
    g.fillStyle='#56677f'; g.font='11px sans-serif'; g.fillText(SHORT[k], x+bwid/2, h-pad.b+16);
  });
}
function drawTrain(){
  const cv = $('#chartTrain'); const {g,w,h} = setupCanvas(cv); const tr = RES.training || {};
  const kinds = ['central','marl'].filter(k => tr[k] && tr[k].eval && tr[k].eval.length);
  if(!kinds.length){ g.fillStyle='#56677f'; g.font='14px sans-serif'; g.fillText('Training curves not available', 20, 40); return; }
  const pad = {l:44,r:12,t:10,b:24}; let ymax = 0, xmax = 1;
  kinds.forEach(k => tr[k].eval.forEach(r => { ymax = Math.max(ymax, r.wait); xmax = Math.max(xmax, r.ep); }));
  const base = tr[kinds[0]].baseline_fixed30; ymax = Math.ceil(Math.max(ymax, base*1.3)/20)*20;
  axes(g,w,h,pad,ymax,'', v => Math.round(v)+'s');
  const X = x => pad.l + (w-pad.l-pad.r)*x/xmax, Y = y => pad.t + (h-pad.t-pad.b)*(1-y/ymax);
  g.setLineDash([6,5]); g.strokeStyle = COL.fixed30; g.lineWidth=1.6; g.beginPath(); g.moveTo(pad.l,Y(base)); g.lineTo(w-pad.r,Y(base)); g.stroke(); g.setLineDash([]);
  g.fillStyle = COL.fixed30; g.textAlign='left'; g.font='11px sans-serif'; g.fillText('Fixed 30 s timers', pad.l+8, Y(base)-6);
  kinds.forEach(k => { g.strokeStyle = COL[k]; g.lineWidth = 2.4; g.shadowColor = COL[k]; g.shadowBlur = 0; g.beginPath();
    tr[k].eval.forEach((r,i) => i ? g.lineTo(X(r.ep),Y(r.wait)) : g.moveTo(X(r.ep),Y(r.wait))); g.stroke(); g.shadowBlur = 0; });
  g.fillStyle='#56677f'; g.textAlign='center'; for(let i=0;i<=4;i++) g.fillText(Math.round(xmax*i/4)+' ep', X(xmax*i/4), h-6);
  $('#trainLegend').innerHTML = kinds.map(k => `<span><i style="background:${COL[k]}"></i>${SHORT[k]}</span>`).join('') + `<span><i style="background:${COL.fixed30}"></i>Fixed 30 s (reference)</span>`;
}


/* ---------------------------------------------------------------- robustness (extras.json) */
function lineChart(cv, xs, series, xfmt, hoverId){
  const {g,w,h} = setupCanvas(cv); const pad = {l:44,r:14,t:14,b:28};
  let ymax = 10; series.forEach(s => s.pts.forEach(p => ymax = Math.max(ymax, p.mean + p.std))); ymax = Math.ceil(ymax/20)*20;
  axes(g,w,h,pad,ymax,'', v => Math.round(v)+'s');
  const n = xs.length, X = i => pad.l + (w-pad.l-pad.r)*i/(n-1), Y = y => pad.t + (h-pad.t-pad.b)*(1-y/ymax);
  g.fillStyle = '#56677f'; g.textAlign = 'center'; g.font = '11px Inter,sans-serif'; xs.forEach((x,i) => g.fillText(xfmt(x), X(i), h-8));
  series.forEach(s => {
    g.fillStyle = s.col + '22'; g.beginPath(); s.pts.forEach((p,i) => i ? g.lineTo(X(i),Y(p.mean+p.std)) : g.moveTo(X(i),Y(p.mean+p.std)));
    for(let i=n-1;i>=0;i--) g.lineTo(X(i), Y(Math.max(0,s.pts[i].mean-s.pts[i].std))); g.closePath(); g.fill();
    g.strokeStyle = s.col; g.lineWidth = 2.4; g.setLineDash(s.dash||[]); g.beginPath(); s.pts.forEach((p,i) => i ? g.lineTo(X(i),Y(p.mean)) : g.moveTo(X(i),Y(p.mean))); g.stroke(); g.setLineDash([]);
    s.pts.forEach((p,i) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(X(i),Y(p.mean),3.6,0,7); g.fill(); g.strokeStyle = s.col; g.lineWidth = 2; g.stroke(); });
  });
  cv.onmousemove = e => { const r = cv.getBoundingClientRect(); const i = Math.max(0,Math.min(n-1,Math.round((e.clientX-r.left-pad.l)/(w-pad.l-pad.r)*(n-1))));
    const tip = $('#'+hoverId); tip.hidden = false; tip.style.left = Math.min(r.width-170, Math.max(4, X(i)+10)) + 'px';
    tip.innerHTML = `<b>${xfmt(xs[i])}</b>` + series.slice().sort((a,b)=>a.pts[i].mean-b.pts[i].mean).map(s => `<div><i style="background:${s.col}"></i>${s.name}<span>${s.pts[i].mean.toFixed(0)} s</span></div>`).join(''); };
  cv.onmouseleave = () => { $('#'+hoverId).hidden = true; };
}
function drawExtras(){
  const on = !!EXTRA; ['robust','robustCharts','statsCard'].forEach(id => { const e = $('#'+id); if(e) e.hidden = !on; }); if(!on) return;
  const nm = k => SHORT[k] || k;
  const sw = EXTRA.demand_sweep, ord = ['fixed30','fixed60','maxpressure','central','marl'].filter(k => sw.series[k]);
  lineChart($('#chartSweep'), sw.levels, ord.map(k => ({name:nm(k), col:COL[k], pts:sw.series[k], dash: k==='fixed60'?[5,4]:null})), v => v.toFixed(2).replace(/0$/,'')+'×', 'tipSweep');
  $('#sweepLegend').innerHTML = ord.map(k => `<span><i style="background:${COL[k]}"></i>${nm(k)}</span>`).join('');
  const last = sw.levels.length-1, at = k => sw.series[k][last].mean, one = sw.levels.indexOf(1);
  const f30 = at('fixed30'), mp = at('maxpressure'), ce = at('central'), ma = at('marl');
  $('#sweepSub').textContent = `${EXTRA.seeds} seeds per point · shaded band = ±1 std · 1× = training-level demand`;
  $('#sweepNote').innerHTML = `At <b>${sw.levels[last]}× demand</b> (well above anything seen in training) vehicles wait <b>${f30.toFixed(0)} s</b> on fixed 30 s timers, <b>${ce.toFixed(0)} s</b> with the central brain, <b>${mp.toFixed(0)} s</b> with max-pressure and <b>${ma.toFixed(0)} s</b> with smart junctions.`;
  const fl = EXTRA.sensor_failure, fo = ['maxpressure','central','marl'].filter(k => fl.series[k]);
  const fser = fo.map(k => ({name:nm(k), col:COL[k], pts:fl.series[k]}));
  fser.push({name:'Fixed 30 s (no sensors)', col:COL.fixed30, dash:[5,4], pts: fl.fractions.map(() => fl.fixed30)});
  lineChart($('#chartFail'), fl.fractions, fser, v => Math.round(v*100)+'%', 'tipFail');
  $('#failLegend').innerHTML = fser.map(s => `<span><i style="background:${s.col}"></i>${s.name}</span>`).join('');
  $('#failSub').textContent = 'share of junctions with failed sensors; those fall back to a 30 s timer';
  const li = fl.fractions.length-1, q = k => fl.series[k][li].mean;
  $('#failNote').innerHTML = `With <b>${Math.round(fl.fractions[li]*100)}%</b> of junctions blind, waits reach <b>${q('central').toFixed(0)} s</b> for the central brain and <b>${q('marl').toFixed(0)} s</b> for smart junctions, against <b>${fl.fixed30.mean.toFixed(0)} s</b> with no sensors at all. Failed junctions run a safe 30 s timer; the rest keep using their controller.`;
  // paired statistics
  const P = EXTRA.paired, scs = Object.keys(RES.scenarios);
  const rows = [['marl_vs_fixed30','Smart junctions vs Fixed 30 s'],['marl_vs_maxpressure','Smart junctions vs Max-pressure'],['marl_vs_central','Smart junctions vs Central brain'],['central_vs_fixed30','Central brain vs Fixed 30 s'],['maxpressure_vs_fixed30','Max-pressure vs Fixed 30 s']];
  let html = '<tr><th>Comparison</th>' + scs.map(s => `<th>${RES.scenarios[s]}</th>`).join('') + '</tr>';
  rows.forEach(([key,label]) => { html += `<tr><td><b>${label}</b></td>` + scs.map(s => { const r = P[key][s]; const sig = r.ci_lo > 0 ? 'pos' : r.ci_hi < 0 ? 'neg' : 'mid';
    return `<td class="${sig}">${r.mean_saved_s>=0?'+':'−'}${Math.abs(r.mean_saved_s).toFixed(1)} s<small>CI ${r.ci_lo.toFixed(1)} to ${r.ci_hi.toFixed(1)} · ${r.wins}/${r.n} seeds</small></td>`; }).join('') + '</tr>'; });
  $('#statsTbl').innerHTML = html;
  const tot = rows.map(([k]) => scs.filter(s => P[k][s].ci_lo > 0).length);
  $('#statsNote').innerHTML = `Positive = the first controller waits less. Green means the 95% interval excludes zero (a reliable difference); grey means the gap could be chance with 10 seeds. Smart junctions beat max-pressure with a reliable margin in <b>${tot[1]} of ${scs.length}</b> scenarios and beat the central brain in <b>${tot[2]} of ${scs.length}</b>.`;
}

/* ---------------------------------------------------------------- tables / verdict */
const METRICS = [
  ['avg_wait_s','Avg wait / vehicle (s)',1,true], ['avg_travel_s','Avg trip time (s)',1,true], ['avg_queue','Avg vehicles waiting',1,true],
  ['max_queue','Peak waiting',0,true], ['throughput_hr','Throughput (veh/h)',0,false], ['stops_per_veh','Stops / vehicle',2,true],
  ['co2_kg','CO₂ (kg, est.)',0,true], ['fuel_l','Fuel (L, est.)',0,true]];
function drawTable(){
  const R = RES.results[scenario], order = ['fixed30','fixed60','maxpressure','central','marl'].filter(k => R[k]);
  $('#tblSub').textContent = `${RES.scenarios[scenario]} · mean ± std over ${RES.seeds} random-traffic runs`;
  let html = '<tr><th>Controller</th>' + METRICS.map(m => `<th>${m[1]}</th>`).join('') + '</tr>';
  const best = {}, worst = {};
  METRICS.forEach(([k,,,low]) => { const v = order.map(o => R[o].agg[k].mean); best[k] = low ? Math.min(...v) : Math.max(...v); worst[k] = low ? Math.max(...v) : Math.min(...v); });
  order.forEach(o => {
    html += `<tr class="ctlrow"><td style="color:${COL[o]}">● ${NAMES[o]}</td>` + METRICS.map(([k,,d]) => { const a = R[o].agg[k];
      const cls = a.mean === best[k] ? 'best' : a.mean === worst[k] ? 'worst' : ''; return `<td class="${cls}">${fmt(a.mean,d)} <span class="pm">±${fmt(a.std,d)}</span></td>`; }).join('') + '</tr>';
  });
  $('#tbl').innerHTML = html;
}
function improv(sc, k, metric='avg_wait_s'){ const R = RES.results[sc]; if(!R[k]||!R.fixed30) return null; const b = R.fixed30.agg[metric].mean; return (b - R[k].agg[metric].mean)/b*100; }
function drawHeat(){
  const cols = ['fixed60','maxpressure','central','marl'].filter(k => RES.results.normal[k]);
  let html = '<table><tr><th>Scenario</th>' + cols.map(k => `<th style="color:${COL[k]}">${SHORT[k]}</th>`).join('') + '</tr>';
  const tot = {}; cols.forEach(k => tot[k] = []);
  Object.keys(RES.scenarios).forEach(sc => {
    const vals = cols.map(k => improv(sc,k)); const bestML = Math.max(...cols.map((k,i)=> (k==='central'||k==='marl') ? vals[i] : -1e9));
    html += `<tr><td>${RES.scenarios[sc]}</td>` + cols.map((k,i) => { const v = vals[i]; tot[k].push(v); const a = Math.min(.26, Math.abs(v)/260+.05);
      const bg = v>=0 ? `rgba(30,138,76,${a})` : `rgba(197,34,31,${a})`; const star = '';
      return `<td style="background:${bg};${v === bestML ? 'font-weight:800;box-shadow:inset 0 -2px 0 '+COL.marl : ''}">${v>=0?'+':'−'}${Math.abs(v).toFixed(0)}%${star}</td>`; }).join('') + '</tr>';
  });
  html += '<tr><td><b>Average</b></td>' + cols.map(k => { const v = tot[k].reduce((a,b)=>a+b,0)/tot[k].length; return `<td><b>${v>=0?'+':'−'}${Math.abs(v).toFixed(0)}%</b></td>`; }).join('') + '</tr></table>';
  $('#heat').innerHTML = html;
}
function drawVerdict(){
  const scs = Object.keys(RES.scenarios), avg = k => scs.reduce((a,sc) => a + (improv(sc,k)||0), 0)/scs.length;
  if(!RES.results.normal.central || !RES.results.normal.marl){ $('#verdict').textContent = 'Models still training. Results will appear here.'; return; }
  const c = avg('central'), m = avg('marl'), mp = RES.results.normal.maxpressure ? avg('maxpressure') : null, f60 = avg('fixed60');
  const winner = m > c ? 'marl' : 'central', loser = winner==='marl'?'central':'marl';
  const wins = {central:0, marl:0}; scs.forEach(sc => { const a = improv(sc,'central'), b = improv(sc,'marl'); a > b ? wins.central++ : wins.marl++; });
  const aiBest = Math.max(c,m);
  let txt = `<div class="vh">Verdict</div><b class="hl" style="color:${COL[winner]}">${NAMES[winner]}</b> deliver the best result overall, cutting average waiting by <b class="hl">${aiBest.toFixed(0)}%</b> against fixed 30 s timers (the other AI, ${SHORT[loser].toLowerCase()}, reaches <b>${Math.min(c,m).toFixed(0)}%</b>), and rank first in <b>${wins[winner]} of ${scs.length}</b> scenarios. `;
  if(mp!==null) txt += mp > aiBest ? `The classic non-ML max-pressure rule (${mp.toFixed(0)}%) still edges both AIs on average, so the learned controllers have headroom.` : `Both also outperform the classic non-ML max-pressure rule (${mp.toFixed(0)}%), though the margin over it is modest.`;
  txt += `<small>Fixed 60 s timers perform ${Math.abs(f60).toFixed(0)}% ${f60>=0?'better':'worse'} than 30 s. Averages over ${scs.length} scenarios × ${RES.seeds} random-traffic seeds; every controller faced identical traffic.</small>`;
  $('#verdict').innerHTML = txt;
}
const ORDER = ['fixed30','fixed60','maxpressure','central','marl'];
function drawPodium(){
  const R = RES.results[scenario], ks = ORDER.filter(k => R[k]).sort((a,b) => R[a].agg.avg_wait_s.mean - R[b].agg.avg_wait_s.mean), base = R.fixed30.agg.avg_wait_s.mean;
  const hts = [170,128,96], medals = ['1','2','3'];
  const step = i => { const k = ks[i]; if(!k) return ''; const m = R[k].agg.avg_wait_s.mean, d = (base-m)/base*100;
    return `<div class="step" style="--c:${COL[k]}"><div class="who"><span class="medal">${medals[i]}</span><b>${SHORT[k]}</b><em>${m.toFixed(0)}s</em><small>${k==='fixed30' ? 'baseline' : (d>=0?'−':'+')+Math.abs(d).toFixed(0)+'% wait'}</small></div><div class="blk" data-h="${hts[i]}"></div></div>`; };
  $('#podium').innerHTML = `<div class="steps">${step(1)}${step(0)}${step(2)}</div><div class="also">Also ran: ${ks.slice(3).map(k => `<b style="color:${COL[k]}">${SHORT[k]}</b> ${R[k].agg.avg_wait_s.mean.toFixed(0)}s`).join(' · ') || '—'}</div>`;
  $('#podSub').textContent = RES.scenarios[scenario] + ' · lowest average wait wins';
  requestAnimationFrame(() => requestAnimationFrame(() => document.querySelectorAll('#podium .blk').forEach(b => b.style.height = b.dataset.h + 'px')));
}
const AXES = [['avg_wait_s','Low wait',true],['avg_travel_s','Fast trips',true],['avg_queue','Short queues',true],['throughput_hr','Throughput',false],['stops_per_veh','Few stops',true],['co2_kg','Low CO₂',true]];
function drawRadar(kk=1){
  const cv = $('#chartRadar'); if(!cv) return; const {g,w,h} = setupCanvas(cv), R = RES.results[scenario], ks = ORDER.filter(k => R[k]);
  if(w < 120) return; const cx = w/2, cy = h/2 + 4, rad = Math.max(20, Math.min(w,h)/2 - 40), n = AXES.length, ang = i => -Math.PI/2 + i*2*Math.PI/n;
  g.strokeStyle = '#e6eaf1'; g.fillStyle = '#56677f'; g.font = '11px sans-serif'; g.textAlign = 'center';
  for(let r=1;r<=4;r++){ g.beginPath(); for(let i=0;i<=n;i++){ const a = ang(i%n); const x = cx+Math.cos(a)*rad*r/4, y = cy+Math.sin(a)*rad*r/4; i?g.lineTo(x,y):g.moveTo(x,y); } g.stroke(); }
  AXES.forEach((ax,i) => { const a = ang(i); g.beginPath(); g.moveTo(cx,cy); g.lineTo(cx+Math.cos(a)*rad, cy+Math.sin(a)*rad); g.stroke();
    g.fillText(ax[1], cx+Math.cos(a)*(rad+22), cy+Math.sin(a)*(rad+22)+4); });
  const score = (k, ax) => { const vs = ks.map(o => R[o].agg[ax[0]].mean), lo = Math.min(...vs), hi = Math.max(...vs), v = R[k].agg[ax[0]].mean; if(hi === lo) return .8;
    const s = (v-lo)/(hi-lo); return .12 + .88*(ax[2] ? 1-s : s); };
  ks.forEach(k => {
    g.beginPath(); AXES.forEach((ax,i) => { const a = ang(i), r = rad*score(k,ax)*kk; const x = cx+Math.cos(a)*r, y = cy+Math.sin(a)*r; i?g.lineTo(x,y):g.moveTo(x,y); }); g.closePath();
    g.fillStyle = COL[k]+(k==='marl'?'38':'18'); g.fill(); g.strokeStyle = COL[k]; g.lineWidth = k==='marl'||k==='central' ? 2.6 : 1.6; g.shadowColor = COL[k]; g.shadowBlur = 0; g.stroke(); g.shadowBlur = 0;
  });
  $('#radarLegend').innerHTML = ks.map(k => `<span><i style="background:${COL[k]}"></i>${SHORT[k]}</span>`).join('');
}
function drawGauge(kk=1){
  const cv = $('#gauge'); if(!cv) return; const {g,w,h} = setupCanvas(cv), sc = scenario;
  const a = improv(sc,'marl'), b = improv(sc,'central'), best = a >= b ? ['marl',a] : ['central',b], val = Math.max(0, Math.min(100, best[1]));
  if(w < 60) return; const cx = w/2, cy = h/2 + 14, r = Math.max(20, Math.min(w/2, h/2) - 26), a0 = Math.PI*.75, sweep = Math.PI*1.5;
  g.lineWidth = 16; g.lineCap = 'round'; g.strokeStyle = '#e6eaf1'; g.beginPath(); g.arc(cx,cy,r,a0,a0+sweep); g.stroke();
  const grad = g.createLinearGradient(cx-r,cy,cx+r,cy); grad.addColorStop(0,'#ffa94d'); grad.addColorStop(.5,'#b197fc'); grad.addColorStop(1,COL[best[0]]);
  g.strokeStyle = grad; g.shadowColor = COL[best[0]]; g.shadowBlur = 0; g.beginPath(); g.arc(cx,cy,r,a0,a0+sweep*val/100*kk); g.stroke(); g.shadowBlur = 0;
  g.textAlign = 'center'; g.fillStyle = '#0f1b2d'; g.font = '700 44px Inter,sans-serif'; g.fillText((best[1]*kk).toFixed(0)+'%', cx, cy+10);
  g.fillStyle = '#56677f'; g.font = '12px sans-serif'; g.fillText('less waiting', cx, cy+32);
  $('#gaugeSub').innerHTML = `<b style="color:${COL[best[0]]}">${SHORT[best[0]]}</b> vs Fixed 30 s · ${RES.scenarios[sc]}`;
}
function drawHero(){
  const scs = Object.keys(RES.scenarios), avg = k => scs.reduce((a,sc) => a + (improv(sc,k)||0), 0)/scs.length;
  const best = Math.max(avg('marl'), avg('central')), wins = scs.filter(sc => improv(sc,'marl') >= improv(sc,'central')).length;
  const items = [[best, '%', 'less waiting than fixed timers', '−'], [scs.length*ORDER.filter(k => RES.results.normal[k]).length*RES.seeds, '', 'simulated runs, unseen traffic', ''], [RES.signals, '', 'signalised junctions on real roads', ''], [wins, '/'+scs.length, 'scenarios won by smart junctions', '']];
  $('#heroK').innerHTML = items.map(([v,u,l,p]) => `<div class="hk"><b>${p}${Math.round(v)}${u}</b><span>${l}</span></div>`).join('');
}
function updateStaticUI(){
  drawTable(); drawHeat(); drawVerdict(); drawTrain(); drawImpact(); drawPodium(); drawExtras();
  if(!window.__hero){ window.__hero = 1; drawHero(); }
  const tok = ++tweenTok; tween(900, k => { if(tok === tweenTok){ drawBar(k); drawRadar(k); drawGauge(k); } });
  $('#liveLegend').innerHTML = panels.map((p,i) => `<span><i style="background:${i===0?COL.fixed30:COL[p.key]}"></i>${SHORT[p.key]}</span>`).join('');
}

/* ---------------------------------------------------------------- junction inspector */
function pickJunction(map, ll){
  const pt = map.latLngToContainerPoint(ll); let best = null, bd = 28;
  NET.nodes.forEach(n => { if(!n.signal) return; const q = map.latLngToContainerPoint([n.lat, n.lon]); const d = Math.hypot(q.x-pt.x, q.y-pt.y); if(d < bd){ bd = d; best = n; } });
  if(best){ sel = best.id; buildInspector(); $('#inspector').scrollIntoView({behavior:'smooth', block:'nearest'}); }
}
function junctionName(n){ for(const ei of NET.inEdges[n.id]){ if(NET.edges[ei].name) return NET.edges[ei].name; } return 'Junction '+n.id; }
function sigStats(log, T){
  let sw = 0, gsum = 0, gcnt = 0;
  for(let j=0;j<log.length;j++){ const t1 = j+1<log.length ? log[j+1][0] : T; if(log[j][1] >= 0){ gsum += t1-log[j][0]; gcnt++; if(j>0) sw++; } }
  return {sw, avg: gcnt ? gsum/gcnt : 0};
}
function buildInspector(){
  if(sel == null || !PACK) return; const n = NET.nodes[sel];
  $('#inspTitle').innerHTML = `Signal #${n.sidx} · ${junctionName(n)} <small>green-light timeline over the whole run (same traffic for all three)</small>`;
  $('#inspBody').innerHTML = panels.map((p,i) => {
    const c = p.ctrl; if(!c) return '';
    const st = sigStats(c.sig[n.sidx].log, PACK.duration);
    return `<div class="irow"><div class="il" style="color:${i===0?COL.fixed30:COL[p.key]}">${SHORT[p.key]}<small>${st.sw} switches · avg green ${st.avg.toFixed(0)} s</small></div><canvas id="isc${i}" height="38"></canvas></div>`;
  }).join('');
  drawInspector();
}
function drawInspector(){
  if(sel == null || !PACK) return; const n = NET.nodes[sel], T = PACK.duration;
  panels.forEach((p,i) => {
    const cv = document.getElementById('isc'+i); if(!cv || !p.ctrl) return;
    const {g,w,h} = setupCanvas(cv); const log = p.ctrl.sig[n.sidx].log, X = x => w*x/T;
    g.fillStyle = '#f1f4f8'; g.fillRect(0,0,w,h);
    for(let j=0;j<log.length;j++){
      const t0 = log[j][0], t1 = j+1<log.length ? log[j+1][0] : T;
      g.fillStyle = log[j][1] === -1 ? '#f2a900' : log[j][1] === 0 ? '#2b8fd6' : '#c0489f';
      g.fillRect(X(t0), 4, Math.max(1, X(t1)-X(t0)), h-14);
    }
    g.fillStyle = '#56677f'; g.font = '10px sans-serif'; g.textAlign = 'center';
    for(let m=0;m<=T;m+=300) g.fillText(mmss(m), Math.min(w-10,Math.max(10,X(m))), h-1);
    g.strokeStyle = '#0f1b2d'; g.lineWidth = 2; g.beginPath(); g.moveTo(X(t),0); g.lineTo(X(t),h-12); g.stroke();
  });
}

/* ---------------------------------------------------------------- impact cards */
function drawImpact(){
  const R = RES.results[scenario]; if(!R || !R.fixed30 || !R.marl){ $('#impact').innerHTML = ''; return; }
  const a = R.fixed30.agg, b = R.marl.agg, sp = a.spawned.mean;
  const hrs = (a.avg_wait_s.mean - b.avg_wait_s.mean) * sp / 3600, co2 = a.co2_kg.mean - b.co2_kg.mean, fuel = a.fuel_l.mean - b.fuel_l.mean;
  const stops = (a.stops_per_veh.mean - b.stops_per_veh.mean) / a.stops_per_veh.mean * 100;
  const yr = co2 * 2 * 2 * 365 / 1000; // 30-min window -> 1 h, 2 rush hours/day, 365 days, tonnes
  const card = (l, v, sub) => `<div class="ic"><small>${l}</small><b>${v}</b><span>${sub}</span></div>`;
  $('#impact').innerHTML = `<div class="ttl">What the best AI (smart junctions) saves vs fixed 30 s timers · ${RES.scenarios[scenario]} · per 30 minutes on this corridor</div>`
    + card('Waiting time saved', hrs.toFixed(0) + ' h', `across ${Math.round(sp).toLocaleString()} trips`)
    + card('Stops per vehicle', '−' + stops.toFixed(0) + '%', `${a.stops_per_veh.mean.toFixed(1)} → ${b.stops_per_veh.mean.toFixed(1)} stops`)
    + card('Fuel saved (est.)', fuel.toFixed(0) + ' L', `${a.fuel_l.mean.toFixed(0)} → ${b.fuel_l.mean.toFixed(0)} litres`)
    + card('CO₂ saved (est.)', co2.toFixed(0) + ' kg', `${a.co2_kg.mean.toFixed(0)} → ${b.co2_kg.mean.toFixed(0)} kg`)
    + card('If it held for a year', yr.toFixed(0) + ' t CO₂', 'illustrative: 2 rush hours a day × 365 days');
}

/* ---------------------------------------------------------------- tour + keyboard */
function toggleTour(){
  tour = !tour; toast(tour ? 'Auto-cycle started: all six scenarios in turn' : 'Auto-cycle stopped'); $('#btnTour').classList.toggle('on', tour); $('#btnTour').textContent = tour ? 'Stop auto-cycle' : 'Auto-cycle';
  if(tour){ speedX = 60; $('#speed').value = '90'; speedX = 90; playing = true; $('#btnPlay').textContent = 'Pause'; t = 0; endHold = 0; }
  else { speedX = 20; $('#speed').value = '20'; }
}
async function nextScenario(){
  if(loadingSc) return; loadingSc = true; endHold = 0;
  const ks = Object.keys(RES.scenarios), i = ks.indexOf(scenario); await loadScenario(ks[(i+1) % ks.length]); loadingSc = false;
}
function onKey(e){
  if(/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') return;
  if(!uiReady){ enterArena(); e.preventDefault(); return; }
  if(!$('#help').hidden){ if(e.key === 'Escape' || e.key === '?') toggleHelp(false); return; }
  if(false){}
  else if(e.key === '?' ) toggleHelp(true);
  else if(e.key === 'b' || e.key === 'B') toggleBrain();
  else if(e.code === 'Space'){ e.preventDefault(); $('#btnPlay').click(); }
  else if(e.key === 'r' || e.key === 'R') $('#btnRestart').click();
  else if(e.key === 't' || e.key === 'T') toggleTour();
  else if(e.key >= '1' && e.key <= '6'){ const k = Object.keys(RES.scenarios)[+e.key-1]; if(k) loadScenario(k); }
  else if(e.key === 'ArrowRight'){ t = Math.min(PACK.duration, t + 60); }
  else if(e.key === 'ArrowLeft'){ t = Math.max(0, t - 60); }
}

window.addEventListener('resize', () => { if(RES){ drawBar(); drawTrain(); drawExtras(); drawInspector(); drawRadar(); drawGauge(); } });

init().catch(err => { document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#ff8787;padding:20px">Failed to load: ${err.message}</pre>`); console.error(err); });
})();
