// Stage particles (motes, sparks, coins, confetti) and the animated balance counter, ported
// from the reference design. Purely visual: the balance shown always tends to the server balance.

export const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
export const short = (n: number) =>
  n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "K" : String(n);

type P =
  | { k: "mote"; x: number; y: number; vy: number; r: number; ph: number }
  | { k: "spark"; x: number; y: number; vx: number; vy: number; life: number; r: number }
  | { k: "conf"; x: number; y: number; vx: number; vy: number; rot: number; vr: number; c: string; w: number }
  | { k: "coin"; x: number; y: number; vx: number; vy: number; t: number; d: number; tx: number; ty: number; r: number; rot: number; vr: number };

export interface FxHandle {
  burst(x: number, y: number, n: number): void;
  coins(x: number, y: number, n: number, tx: number, ty: number): void;
  confetti(n: number): void;
  setBalance(v: number | null): void;
  destroy(): void;
}

export function createFx(cv: HTMLCanvasElement, balEl: HTMLElement, onCoin: () => void, W = 1280, H = 720): FxHandle {
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  let ps: P[] = [];
  for (let i = 0; i < 40; i++) ps.push({ k: "mote", x: Math.random() * 1400, y: Math.random() * 1300, vy: -(0.15 + Math.random() * 0.35), r: 0.8 + Math.random() * 1.8, ph: Math.random() * 6 });
  let target: number | null = null;
  let shown = 0;
  let first = true;
  let lt = performance.now();
  let raf = 0;
  const pulse = () => {
    balEl.classList.remove("pulse");
    void balEl.offsetWidth;
    balEl.classList.add("pulse");
  };
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - lt) / 1000);
    lt = now;
    ctx.clearRect(0, 0, W, H);
    ps = ps.filter((p) => {
      if (p.k === "mote") {
        p.y += p.vy; p.ph += 0.03;
        if (p.y < -10) { p.y = H + 10; p.x = Math.random() * W; }
        ctx.fillStyle = `rgba(255,236,190,${0.25 + 0.25 * Math.sin(p.ph)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
        return true;
      }
      if (p.k === "spark") {
        p.x += p.vx; p.y += p.vy; p.vy += 0.15; p.life -= 0.03;
        ctx.fillStyle = `rgba(255,230,140,${Math.max(0, p.life)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * p.life + 0.5, 0, 7); ctx.fill();
        return p.life > 0;
      }
      if (p.k === "conf") {
        p.x += p.vx + Math.sin(p.rot) * 0.8; p.y += p.vy; p.rot += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.cos(p.rot * 2));
        ctx.fillStyle = p.c; ctx.fillRect(-p.w / 2, -p.w / 4, p.w, p.w / 2); ctx.restore();
        return p.y < H + 30;
      }
      p.t += dt; p.rot += p.vr;
      if (p.t < p.d) { p.x += p.vx; p.y += p.vy; p.vy += 0.45; p.vx *= 0.98; }
      else {
        p.x += (p.tx - p.x) * 0.16; p.y += (p.ty - p.y) * 0.16;
        if (Math.hypot(p.tx - p.x, p.ty - p.y) < 12) { onCoin(); pulse(); return false; }
      }
      const sx = Math.abs(Math.cos(p.rot)) * 0.85 + 0.15;
      const g = ctx.createRadialGradient(p.x - p.r * 0.3, p.y - p.r * 0.3, 1, p.x, p.y, p.r);
      g.addColorStop(0, "#fffbe0"); g.addColorStop(0.45, "#ffcf3a"); g.addColorStop(1, "#a86200");
      ctx.save(); ctx.translate(p.x, p.y); ctx.scale(sx, 1); ctx.translate(-p.x, -p.y);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
      ctx.strokeStyle = "#8a5200"; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
      return true;
    });
    if (target === null) balEl.textContent = "—";
    else {
      shown += (target - shown) * 0.12;
      if (Math.abs(target - shown) < 1) shown = target;
      balEl.textContent = fmt(shown);
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    burst(x, y, n) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.283, v = 2 + Math.random() * 5;
        ps.push({ k: "spark", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, life: 1, r: 2 + Math.random() * 3 });
      }
    },
    coins(x, y, n, tx, ty) {
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6, v = 6 + Math.random() * 9;
        ps.push({ k: "coin", x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, d: 0.45 + Math.random() * 0.35, tx: tx - 40, ty, r: 9 + Math.random() * 5, rot: Math.random() * 6, vr: 0.2 + Math.random() * 0.3 });
      }
    },
    confetti(n) {
      const cs = ["#ffd84a", "#ff3355", "#3a6bff", "#ffffff", "#b788ff"];
      for (let i = 0; i < n; i++)
        ps.push({ k: "conf", x: Math.random() * W, y: -20 - Math.random() * 200, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, c: cs[i % 5], w: 6 + Math.random() * 6 });
    },
    setBalance(v) {
      target = v;
      if (v !== null && first) {
        shown = v;
        first = false;
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      ps = [];
    },
  };
}
