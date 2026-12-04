// A short beep after a scan: high and quick when it is right, low and buzzy when it is not.
let ctx = null;
export function scanSound(ok = true) {
  try {
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
    ctx = ctx || new C();
    if (ctx.state === 'suspended') ctx.resume();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = ok ? 'sine' : 'square';
    o.frequency.value = ok ? 1320 : 220;
    g.gain.setValueAtTime(ok ? 0.25 : 0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (ok ? 0.15 : 0.45));
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (ok ? 0.15 : 0.45));
  } catch { /* no sound */ }
}
