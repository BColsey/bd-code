/*
 * BD Code living logo. A grey tabby cat's head drawn as a cloud of points.
 * No dependencies. Works in any browser with <canvas>.
 *
 *   <canvas id="logo" style="width: 320px; height: 320px"></canvas>
 *   <script src="bd-code-logo.js"></script>
 *   <script>BDCodeLogo.mount(document.getElementById('logo'));</script>
 *
 * Options (all optional):
 *   points  number of points. 9000 for a hero, fewer for small sizes (see README)
 *   mode    'bd' (default), 'mono' (starlight only) or 'nebnet' (Nebnet's palette)
 *   span    how much of the scene fits the canvas. 74 shows the orbit ring; 58 to 60 crops to the head
 *   bg      a background colour to fill first, e.g. '#0E1117'. Leave out for a transparent canvas
 *   radius  with bg, the corner radius as a share of the width, e.g. 0.22 for an app icon
 *   disc    a colour for a round disc behind the cat
 *   hud     true draws the faint guide ellipse under the cat
 *   speed   1 is normal
 *   still   true draws one frame and stops. Reduced motion always does this
 *   time    the moment, in seconds, a still frame shows. 0 is front-facing with eyes open
 *
 * mount() returns { stop(), drawAt(seconds) }.
 */
(function (root) {
'use strict';
function orbit(p, R, g) {
  p.a = R() * 6.2832;
  p.dim = R() < 0.2;
  p.rad = 29 + g() * (p.dim ? 2.2 : 0.55);
  p.h = g() * (p.dim ? 0.9 : 0.45);
  p.w = 0.16 * 29 / p.rad;
}

class Renderer {
constructor() {
this.COLS = {
bd: ['#C9D1DC', '#F4EFE6', '#7E97BC', '#D6DC5C', '#EAA0AE', '#5C6F8C'],
mono: ['#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6', '#F4EFE6'],
nebnet: ['#3FE0F5', '#F4EFE6', '#33A9FF', '#FFB020', '#FF4FA3', '#33A9FF']
};
this.bk = [];
for (var i = 0; i < 18; i++) { this.bk.push([]); }
}
rng(seed) {
var a = seed >>> 0;
return function () {
a = (a + 0x6D2B79F5) | 0;
var t = Math.imul(a ^ (a >>> 15), 1 | a);
t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
}
build(n, seed) {
var R = this.rng(seed), P = [], i;
var g = function () { return (R() + R() + R() + R() - 2) * 1.732; };
var EARS = [[-16.5, -2, -12.5, -21, -3, -10.5], [16.5, -2, 12, -21.5, 3, -10.5]];
var headIn = function (x, y) { return Math.pow(Math.abs(x) / 16, 2.4) + Math.pow(Math.abs(y - 2) / 13, 2.2) <= 1; };
var inTri = function (x, y, t) {
var d1 = (x - t[2]) * (t[1] - t[3]) - (t[0] - t[2]) * (y - t[3]);
var d2 = (x - t[4]) * (t[3] - t[5]) - (t[2] - t[4]) * (y - t[5]);
var d3 = (x - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (y - t[1]);
return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
var earOf = function (x, y) { return headIn(x, y) ? 0 : inTri(x, y, EARS[0]) ? -1 : inTri(x, y, EARS[1]) ? 1 : 0; };
var surf = function (x, y) { return 5 * Math.sqrt(Math.max(0, 1 - (x / 17) * (x / 17) - ((y - 2) / 15) * ((y - 2) / 15))); };
var inEyeBox = function (x, y) { return Math.abs(y - 1) < 3 && Math.abs(x) > 3 && Math.abs(x) < 10.6; };
for (i = 0; i < n; i++) {
var roll = R(), k, x = 0, y = 0, z = 0, p = {}, c = 0, guard = 0;
if (roll < 0.11) {
k = 0;
do { x = R() * 34 - 17; y = R() * 37 - 22; guard++; }
while (guard < 60 && (!(headIn(x, y) || inTri(x, y, EARS[0]) || inTri(x, y, EARS[1])) || inEyeBox(x, y)));
z = surf(x, y) * (R() < 0.75 ? 1 : -0.6) + g() * 0.3;
c = R() < 0.6 ? 0 : R() < 0.6 ? 5 : 2;
} else if (roll < 0.43) {
k = 4;
do {
guard++;
if (R() < 0.62) {
var an = R() * 6.2832, ca = Math.cos(an), sa = Math.sin(an);
x = 16 * (ca < 0 ? -1 : 1) * Math.pow(Math.abs(ca), 2 / 2.4);
y = 2 + 13 * (sa < 0 ? -1 : 1) * Math.pow(Math.abs(sa), 2 / 2.2);
if (inTri(x, y, EARS[0]) || inTri(x, y, EARS[1])) { x = NaN; }
} else {
var e = EARS[R() < 0.5 ? 0 : 1], u = R();
if (R() < 0.55) { x = e[0] + (e[2] - e[0]) * u; y = e[1] + (e[3] - e[1]) * u; }
else { x = e[2] + (e[4] - e[2]) * u; y = e[3] + (e[5] - e[3]) * u; }
if (headIn(x, y)) { x = NaN; }
}
} while (isNaN(x) && guard < 60);
if (isNaN(x)) { x = 0; y = 15; }
x += g() * 0.2; y += g() * 0.2; z = g() * 0.85;
c = R() < 0.45 ? 1 : R() < 0.7 ? 0 : 2;
} else if (roll < 0.53) {
k = 1;
p.side = R() < 0.5 ? -1 : 1;
var lid = R();
p.v = lid < 0.22 ? 0 : lid < 0.4 ? 1 : R();
do { p.u = R(); } while (p.v > 0 && p.v < 1 && Math.abs(p.u - 0.5) < 0.07);
c = p.v === 0 && R() < 0.4 ? 1 : 3;
} else if (roll < 0.64) {
k = 5;
var f = R();
if (f < 0.16) {
var a1 = R(), b1 = R();
if (a1 + b1 > 1) { a1 = 1 - a1; b1 = 1 - b1; }
x = -1.4 + 2.8 * a1 + 1.4 * b1; y = 5.4 + 1.6 * b1; c = 4;
} else if (f < 0.27) {
var m = R();
if (m < 0.3) { x = 0; y = 7 + m / 0.3 * 1.3; }
else { var s2 = m < 0.65 ? -1 : 1, w2 = ((m < 0.65 ? m - 0.3 : m - 0.65) / 0.35); x = s2 * 2.3 * w2; y = 8.3 + 1.1 * Math.sin(w2 * 1.4); }
c = R() < 0.7 ? 1 : 0;
} else if (f < 0.35) {
var ra = Math.sqrt(R()), th = R() * 6.2832;
if (R() < 0.5) { x = ra * 4.6 * Math.cos(th); y = 10 + ra * 2.8 * Math.sin(th); }
else { var sd = R() < 0.5 ? -1 : 1; x = sd * 2.3 + ra * 2.4 * Math.cos(th); y = 8.3 + ra * 1.6 * Math.sin(th); }
c = R() < 0.85 ? 1 : 0;
} else if (f < 0.74) {
var sw = R() < 0.5 ? -1 : 1, wi = Math.floor(R() * 3), wu = R();
x = sw * (3.6 + (17 + wi * 2) * wu); y = 8 + wi * 0.6 + wu * (wi * 2.6 - 2.4) + wu * wu * 1.6;
p.thin = 1; c = R() < 0.8 ? 1 : 0;
} else if (f < 0.86) {
var st = Math.floor(R() * 3) - 1;
x = st * 2.2 + g() * 0.18; y = -9.5 + R() * (st === 0 ? 5.5 : 4.2); c = 5;
} else {
var ee = EARS[R() < 0.5 ? 0 : 1], q1 = R(), q2 = R();
if (q1 + q2 > 1) { q1 = 1 - q1; q2 = 1 - q2; }
var cx0 = (ee[0] + ee[2] + ee[4]) / 3, cy0 = (ee[1] + ee[3] + ee[5]) / 3;
var px = ee[0] + (ee[2] - ee[0]) * q1 + (ee[4] - ee[0]) * q2, py = ee[1] + (ee[3] - ee[1]) * q1 + (ee[5] - ee[1]) * q2;
x = cx0 + (px - cx0) * 0.55; y = cy0 + (py - cy0) * 0.55 + 1; c = R() < 0.7 ? 4 : 0;
}
z = surf(x, y) + 0.4;
} else if (roll < 0.94) {
k = 2;
orbit(p, R, g);
var rc = R(); c = rc < 0.5 ? 2 : rc < 0.8 ? 0 : rc < 0.95 ? 5 : 3;
} else {
k = 3;
x = R() * 72 - 36; y = R() * 72 - 36; z = R() * 72 - 36;
p.vx = g() * 0.35; p.vy = -0.3 + g() * 0.3; p.vz = g() * 0.35;
var sc2 = R(); c = sc2 < 0.4 ? 0 : sc2 < 0.7 ? 2 : sc2 < 0.85 ? 3 : 1;
}
var len = Math.sqrt(x * x + y * y + z * z) || 1;
p.k = k; p.x = x; p.y = y; p.z = z; p.c = c;
p.ear = (k === 0 || k === 4 || k === 5) ? earOf(x, y) : 0;
p.dx = x / len * 0.7 + g() * 0.3; p.dy = y / len * 0.7 + g() * 0.3; p.dz = z / len * 0.7 + g() * 0.3;
p.s = p.thin ? 0.56 + R() * 0.25 : R() < 0.025 ? 1.4 + R() * 0.7 : k === 2 ? 0.45 + R() * 0.4 : 0.55 + R() * 0.5;
p.ph = R() * 6.2832;
if (!p.w) { p.w = 0.6 + R() * 1.8; }
P.push(p);
}
return P;
}
draw(v, t) {
var c = v.c, ctx = v.ctx, i, p, b;
var dpr = Math.min(window.devicePixelRatio || 1, 2);
var W = v.fixed || Math.round((c.clientWidth || c.width) * dpr);
if (W < 8) { return; }
if (c.width !== W || c.height !== W) { c.width = W; c.height = W; }
ctx.setTransform(1, 0, 0, 1, 0, 0);
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 1;
ctx.clearRect(0, 0, W, W);
if (v.bg) {
ctx.fillStyle = v.bg;
if (v.radius && ctx.roundRect) { ctx.beginPath(); ctx.roundRect(0, 0, W, W, v.radius * W); ctx.fill(); }
else { ctx.fillRect(0, 0, W, W); }
}
ctx.save();
if (v.disc) {
ctx.fillStyle = v.disc;
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2, 0, 6.2832); ctx.fill();
ctx.beginPath(); ctx.arc(W / 2, W / 2, W / 2 - 0.5, 0, 6.2832); ctx.clip();
}
var k = W / v.span, cx = W / 2, cy = W / 2 + 0.03 * W, cam = 120;
var yaw = 0.24 * Math.sin(t * 0.23), pitch = 0.08 * Math.sin(t * 0.16 + 1), rollA = 0.06 * Math.sin(t * 0.3);
var cyw = Math.cos(yaw), syw = Math.sin(yaw), cpt = Math.cos(pitch), spt = Math.sin(pitch), crl = Math.cos(rollA), srl = Math.sin(rollA);
var bp = (t % 12) / 12, sc = bp < 0.2 ? Math.sin(bp / 0.2 * Math.PI) : 0;
sc = sc * sc * 1.1;
var bl = t % 9, open = bl < 0.6 ? 0.5 + 0.5 * Math.cos(bl / 0.6 * 6.2832) : 1;
var tw1 = t % 7, twR = tw1 < 0.35 ? Math.sin(tw1 / 0.35 * Math.PI) : 0;
var tw2 = (t + 4) % 11, twL = tw2 < 0.35 ? Math.sin(tw2 / 0.35 * Math.PI) : 0;
var cra = Math.cos(0.38), sra = Math.sin(0.38), crz = Math.cos(-0.45), srz = Math.sin(-0.45);
var dot = Math.max(dpr, W * 0.003);
var proj = function (x, y, z) {
var xl = x * crl - y * srl, yl = x * srl + y * crl;
var xr = xl * cyw + z * syw, zr = -xl * syw + z * cyw;
var yr = yl * cpt - zr * spt;
zr = yl * spt + zr * cpt;
var f = cam / (cam - zr);
return [cx + xr * f * k, cy + yr * f * k, zr, f];
};
var wrap = function (a) { return ((a + 36) % 72 + 72) % 72 - 36; };
for (b = 0; b < 18; b++) { this.bk[b].length = 0; }
for (i = 0; i < v.pts.length; i++) {
p = v.pts[i];
var x, y, z;
if (p.k === 2) {
var a = p.a + t * p.w, x0 = p.rad * Math.cos(a), z0 = p.rad * Math.sin(a), y0 = p.h;
var y2 = y0 * cra + z0 * sra;
z = z0 * cra - y0 * sra;
x = x0 * crz - y2 * srz;
y = x0 * srz + y2 * crz - 3.5;
} else if (p.k === 3) {
x = wrap(p.x + p.vx * t); y = wrap(p.y + p.vy * t); z = wrap(p.z + p.vz * t);
} else if (p.k === 1) {
var sd = p.side, xi = sd * 3.2, xo = sd * 10;
x = xi + (xo - xi) * p.u;
var up = 0.6 - 1.6 * p.u, lo = 1.1 + 2.1 * Math.sin(Math.PI * p.u) - 0.6 * p.u;
y = lo - (1 - p.v) * (lo - up) * open;
z = 4.4 + 0.18 * Math.sin(t * p.w + p.ph);
} else {
x = p.x; y = p.y; z = p.z;
if (p.ear) {
var pv = p.ear * (p.ear > 0 ? twR : twL) * -0.28, bx = p.ear * 9, by = -9;
var ex = x - bx, ey = y - by, cs = Math.cos(pv), sn = Math.sin(pv);
x = bx + ex * cs - ey * sn; y = by + ex * sn + ey * cs;
}
x += 0.12 * Math.sin(t * p.w + p.ph) + p.dx * sc;
y += 0.12 * Math.cos(t * p.w * 0.8 + p.ph * 1.3) + p.dy * sc;
z += p.dz * sc;
}
var q = proj(x, y, z);
var depth = (q[2] + 30) / 60;
var lvl = p.k === 3 ? 0 : depth < 0.33 ? 0 : depth < 0.6 ? 1 : 2;
if (p.k === 0 || p.dim) { lvl = 0; }
if (p.k === 4) { lvl = depth < 0.5 ? 1 : 2; }
var s = p.s * q[3] * dot;
if (Math.sin(t * p.w * 2.3 + p.ph * 5) > 0.985) { lvl = 2; s *= 1.65; }
// Keep the turning ring behind the eyes and whiskers.
if (p.k === 2) { s *= Math.min(1, Math.pow(Math.abs(q[0] - cx) / (16 * k), 4)); }
this.bk[p.c * 3 + lvl].push(q[0], q[1], s);
}
ctx.globalCompositeOperation = 'lighter';
var cols = this.COLS[v.mode] || this.COLS.bd, al = [0.3, 0.58, 0.95], list, h;
for (b = 0; b < 18; b++) {
list = this.bk[b];
if (!list.length) { continue; }
ctx.fillStyle = cols[(b / 3) | 0];
ctx.globalAlpha = al[b % 3];
for (i = 0; i < list.length; i += 3) {
h = list[i + 2];
ctx.fillRect(list[i] - h / 2, list[i + 1] - h / 2, h, h);
}
}
for (i = -1; i <= 1; i += 2) {
var eg = proj(i * 6.6, 1.4, 4.4), rad = 5 * k;
var gr = ctx.createRadialGradient(eg[0], eg[1], 0, eg[0], eg[1], rad);
gr.addColorStop(0, cols[3]);
gr.addColorStop(1, 'rgba(0,0,0,0)');
ctx.globalAlpha = 0.55 * open;
ctx.fillStyle = gr;
ctx.fillRect(eg[0] - rad, eg[1] - rad, rad * 2, rad * 2);
}
if (v.hud) {
ctx.globalCompositeOperation = 'source-over';
ctx.globalAlpha = 0.3;
ctx.strokeStyle = cols[2];
ctx.lineWidth = dpr;
ctx.beginPath();
for (i = 0; i <= 72; i++) {
var e = proj(22 * Math.cos(i / 72 * 6.2832), 22, 22 * Math.sin(i / 72 * 6.2832));
if (i === 0) { ctx.moveTo(e[0], e[1]); } else { ctx.lineTo(e[0], e[1]); }
}
for (i = 0; i < 8; i++) {
var ta = i / 8 * 6.2832 + t * 0.1;
var u0 = proj(22 * Math.cos(ta), 22, 22 * Math.sin(ta)), u1 = proj(22 * Math.cos(ta), 24.5, 22 * Math.sin(ta));
ctx.moveTo(u0[0], u0[1]); ctx.lineTo(u1[0], u1[1]);
}
ctx.stroke();
}
ctx.restore();
}
}

function mount(canvas, opts) {
opts = opts || {};
var r = new Renderer();
var v = {
c: canvas, ctx: canvas.getContext('2d'), mode: opts.mode || 'bd', disc: opts.disc || '',
hud: !!opts.hud, span: opts.span || 74, bg: opts.bg || '', radius: opts.radius || 0,
fixed: opts.pixels || 0, pts: null
};
v.pts = r.build(opts.points || 9000, opts.seed || 11);
var reduced = typeof window !== 'undefined' && window.matchMedia &&
window.matchMedia('(prefers-reduced-motion: reduce)');
var speed = opts.speed > 0 ? opts.speed : 1, T = opts.time || 0, dead = false, raf = 0;
var last = performance.now();
function loop(now) {
if (dead) { return; }
var dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
last = now;
T += dt * speed;
r.draw(v, T);
raf = requestAnimationFrame(loop);
}
function start() {
if (raf) { cancelAnimationFrame(raf); raf = 0; }
if (opts.still || (reduced && reduced.matches)) {
T = opts.time == null ? 0 : opts.time;
r.draw(v, T);
} else {
last = performance.now();
raf = requestAnimationFrame(loop);
}
}
if (!opts.still && reduced && reduced.addEventListener) { reduced.addEventListener('change', start); }
start();
return {
stop: function () {
dead = true;
if (raf) { cancelAnimationFrame(raf); }
if (reduced && reduced.removeEventListener) { reduced.removeEventListener('change', start); }
},
drawAt: function (t) { r.draw(v, t); }
};
}

var api = { mount: mount };
root.BDCodeLogo = api;
if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof window !== 'undefined' ? window : this);
