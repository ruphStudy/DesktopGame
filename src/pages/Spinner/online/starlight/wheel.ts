// Starlight wheel (Online Spinner redesign). Canvas drawing and the bulb/pointer animation are
// ported from the reference design. It only animates to a segment chosen from the server's
// winning number: no local results.

const D = Math.PI / 180;

export const SEQ = [1, 6, 3, 8, 5, 10, 2, 7, 4, 9, 6, 1, 8, 3, 10, 5, 7, 2, 9, 4];
const COLORS = ["red", "cream", "blue", "gold"] as const;
export type SegColor = (typeof COLORS)[number];
export const SEGMENTS = SEQ.map((v, i) => ({ v, t: String(v), c: COLORS[i % 4] as SegColor }));

const COL: Record<SegColor, [string, string, string]> = {
  cream: ["#fffaf0", "#f1e6cf", "#d9c49a"],
  blue: ["#3a62e8", "#1a3cc0", "#0f2486"],
  red: ["#d22a2a", "#a8141a", "#6e0a0e"],
  gold: ["#ffe680", "#e0a420", "#a86c08"],
};

export const DISPLAY_FONT = '"Lilita One", "Arial Rounded MT Bold", "Arial Black", sans-serif';

export function colorOf(n: number): SegColor {
  return SEGMENTS.find((s) => s.v === n)?.c ?? "gold";
}

/** Segments showing the server's number (each number appears twice); one is picked for the animation. */
export function segmentFor(n: number): number {
  const idx = SEGMENTS.map((s, i) => (s.v === n ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return 0;
  return idx[Math.floor(Math.random() * idx.length)];
}

export function starPts(cx: number, cy: number, R: number, r: number, n: number): string {
  const p: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = ((i * 180) / n - 90) * D;
    const rr = i % 2 ? r : R;
    p.push((cx + rr * Math.cos(a)).toFixed(1) + "," + (cy + rr * Math.sin(a)).toFixed(1));
  }
  return p.join(" ");
}

function drawWheel(cv: HTMLCanvasElement) {
  const x = cv.getContext("2d");
  if (!x) return;
  const segs = SEGMENTS;
  const c = 450, R = 450, n = segs.length, sg = 360 / n;
  x.clearRect(0, 0, 900, 900);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  segs.forEach((s, i) => {
    const a0 = (-90 + i * sg - sg / 2) * D, a1 = a0 + sg * D, col = COL[s.c];
    x.save();
    x.beginPath(); x.moveTo(c, c); x.arc(c, c, R, a0, a1); x.closePath(); x.clip();
    const g = x.createRadialGradient(c, c, R * 0.1, c, c, R);
    g.addColorStop(0, col[0]); g.addColorStop(0.6, col[1]); g.addColorStop(1, col[2]);
    x.fillStyle = g; x.fillRect(0, 0, 900, 900);
    if (s.c === "gold") {
      const dots = ["rgba(255,255,230,.9)", "rgba(255,214,90,.8)", "rgba(160,96,0,.6)", "rgba(255,240,180,.7)"];
      for (let k = 0; k < 900; k++) {
        const a = a0 + rnd() * (a1 - a0), r = R * (0.12 + rnd() * 0.88);
        x.fillStyle = dots[k % 4];
        x.fillRect(c + r * Math.cos(a), c + r * Math.sin(a), 1.6 + rnd() * 2, 1.6 + rnd() * 2);
      }
      const sh = x.createLinearGradient(0, 0, 900, 900);
      sh.addColorStop(0.3, "rgba(255,255,255,0)"); sh.addColorStop(0.5, "rgba(255,255,255,.18)"); sh.addColorStop(0.7, "rgba(255,255,255,0)");
      x.fillStyle = sh; x.fillRect(0, 0, 900, 900);
    } else {
      const mid = (a0 + a1) / 2, ca = Math.cos(mid), sa = Math.sin(mid), px = -sa, py = ca;
      for (let k = 0; k < (s.c === "cream" ? 60 : 30); k++) {
        const off = (rnd() - 0.5) * R * 0.5, r0 = R * (0.15 + rnd() * 0.3), r1 = r0 + R * (0.3 + rnd() * 0.5);
        x.strokeStyle = s.c === "cream"
          ? `rgba(${rnd() < 0.5 ? "255,255,255" : "200,175,130"},${0.08 + rnd() * 0.12})`
          : `rgba(255,255,255,${0.02 + rnd() * 0.035})`;
        x.lineWidth = 1 + rnd() * 2.5;
        x.beginPath();
        x.moveTo(c + ca * r0 + (px * off * r0) / R, c + sa * r0 + (py * off * r0) / R);
        x.lineTo(c + ca * r1 + (px * off * r1) / R, c + sa * r1 + (py * off * r1) / R);
        x.stroke();
      }
      const hl = x.createLinearGradient(c, c, c + ca * R, c + sa * R);
      hl.addColorStop(0, "rgba(0,0,0,.18)"); hl.addColorStop(0.35, "rgba(255,255,255,.08)"); hl.addColorStop(1, "rgba(0,0,0,.22)");
      x.fillStyle = hl; x.fillRect(0, 0, 900, 900);
    }
    x.restore();
  });
  for (let i = 0; i < n; i++) {
    const a = (-90 + i * sg - sg / 2) * D;
    x.beginPath(); x.moveTo(c, c); x.lineTo(c + R * Math.cos(a), c + R * Math.sin(a));
    x.strokeStyle = "#7a4a00"; x.lineWidth = 8; x.stroke();
    x.strokeStyle = "#ffd65a"; x.lineWidth = 4; x.stroke();
    x.strokeStyle = "rgba(255,255,220,.8)"; x.lineWidth = 1.2; x.stroke();
  }
  x.beginPath(); x.arc(c, c, R - 7, 0, 7);
  x.lineWidth = 14; x.strokeStyle = "#8a5600"; x.stroke();
  x.lineWidth = 7; x.strokeStyle = "#f2c23a"; x.stroke();
  x.lineWidth = 2; x.strokeStyle = "#fff3b0"; x.stroke();
  const peg = (px: number, py: number, r: number) => {
    const g = x.createRadialGradient(px - r * 0.35, py - r * 0.35, 1, px, py, r);
    g.addColorStop(0, "#fffbe0"); g.addColorStop(0.45, "#f2c23a"); g.addColorStop(1, "#6a3a00");
    x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  };
  for (let i = 0; i < n; i++) {
    const a = (-90 + i * sg - sg / 2) * D;
    peg(c + R * 0.93 * Math.cos(a), c + R * 0.93 * Math.sin(a), 11);
  }
  const fs = Math.min(96, R * 0.78 * sg * D * 0.7);
  const goldTxt = (t: string, y: number, size: number) => {
    x.font = `${size}px ${DISPLAY_FONT}`;
    const gr = x.createLinearGradient(0, y - size * 0.5, 0, y + size * 0.5);
    gr.addColorStop(0, "#fff6b8"); gr.addColorStop(0.45, "#ffcf2e"); gr.addColorStop(1, "#c27400");
    x.lineWidth = size * 0.2; x.strokeStyle = "#3a1200";
    x.strokeText(t, 0, y + size * 0.06); x.strokeText(t, 0, y);
    x.lineWidth = size * 0.05; x.strokeStyle = "#fff2a0"; x.fillStyle = gr; x.fillText(t, 0, y);
  };
  segs.forEach((s, i) => {
    x.save(); x.translate(c, c); x.rotate(i * sg * D);
    x.textAlign = "center"; x.textBaseline = "middle"; x.lineJoin = "round";
    goldTxt(s.t, -R * 0.76, Math.round(fs));
    x.restore();
  });
}

export type WheelMode = "idle" | "spin" | "win";

export interface WheelHandle {
  /** Animate to segment `index`, ending after `durMs`. Resolves when it stops (or is superseded). */
  spin(index: number, durMs: number, onTick: () => void): Promise<void>;
  /** Jump straight to a segment (late join / recovery). */
  setTo(index: number): void;
  setMode(mode: WheelMode): void;
  redraw(): void;
  destroy(): void;
}

export function createWheel(box: HTMLElement, pointerSrc: string, bulbCount = 44, turns = 6): WheelHandle {
  box.classList.add("sl-wheel");
  const hubBulbs = [...Array(18)]
    .map((_, k) => {
      const a = k * 20 * D;
      return `<circle class="hb" cx="${(50 + 44.5 * Math.cos(a)).toFixed(1)}" cy="${(50 + 44.5 * Math.sin(a)).toFixed(1)}" r="2.6" fill="#fff6c8"/>`;
    })
    .join("");
  box.innerHTML = `
 <div class="rim"></div><div class="bulbs"></div><canvas width="900" height="900"></canvas><div class="shine"></div><div class="gloss"></div>
 <div class="hub"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="url(#sl-pg)" stroke="#6a3a00" stroke-width="2"/><circle cx="50" cy="50" r="41" fill="#7a0a10"/>${hubBulbs}<circle cx="50" cy="50" r="36" fill="url(#sl-gem)" stroke="#c8860f" stroke-width="2.5"/><polygon points="${starPts(50, 50, 30, 11, 8)}" fill="url(#sl-pgv)" stroke="#7a4a00" stroke-width="1.5"/><polygon points="${starPts(50, 50, 30, 11, 8)}" fill="none" stroke="#fff6c0" stroke-width=".6"/></svg></div>
 <img class="pointer" alt="" draggable="false">`;
  const cv = box.querySelector("canvas") as HTMLCanvasElement;
  const bl = box.querySelector(".bulbs") as HTMLElement;
  const ptr = box.querySelector(".pointer") as HTMLImageElement;
  ptr.src = pointerSrc;
  const bulbs: HTMLElement[] = [];
  for (let i = 0; i < bulbCount; i++) {
    const b = document.createElement("i");
    const a = (i / bulbCount) * 360 * D;
    b.style.left = 50 + 45.5 * Math.sin(a) + "%";
    b.style.top = 50 - 45.5 * Math.cos(a) + "%";
    bl.append(b);
    bulbs.push(b);
  }
  for (let i = 0; i < 7; i++) {
    const t = document.createElement("span");
    const a = Math.random() * 360 * D, r = 30 + Math.random() * 16;
    t.className = "tw";
    t.style.left = 50 + r * Math.sin(a) + "%";
    t.style.top = 50 - r * Math.cos(a) + "%";
    t.style.animationDelay = -Math.random() * 2.4 + "s";
    box.append(t);
  }
  drawWheel(cv);

  const sg = 360 / SEGMENTS.length;
  let rot = 0;
  let mode: WheelMode = "idle";
  let raf = 0;
  let done: (() => void) | null = null;
  let step = 0;
  const bulbTimer = window.setInterval(() => {
    step++;
    bulbs.forEach((b, i) => {
      const on = mode === "spin" ? (i + step) % 4 < 2 : mode === "win" ? (Math.floor(step / 2) + i) % 2 === 0 : (i + Math.floor(step / 2)) % 7 !== 0;
      b.classList.toggle("on", on);
    });
  }, 70);

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    const d = done;
    done = null;
    d?.();
  };
  const targetFor = (index: number, jitter: number) => ((((-index * sg + jitter) % 360) + 360) % 360);

  return {
    spin(index, durMs, onTick) {
      stop();
      return new Promise<void>((resolve) => {
        done = resolve;
        const start = rot;
        const jit = (Math.random() - 0.5) * sg * 0.55;
        const tm = targetFor(index, jit);
        const cur = ((start % 360) + 360) % 360;
        const end = start + 360 * turns + ((tm - cur + 360) % 360);
        let last = Math.floor((start + sg / 2) / sg);
        const t0 = performance.now();
        mode = "spin";
        const fr = (now: number) => {
          const p = Math.min(1, (now - t0) / durMs);
          const e = 1 - Math.pow(1 - p, 4.2);
          rot = start + (end - start) * e;
          cv.style.transform = `rotate(${rot}deg)`;
          const idx = Math.floor((rot + sg / 2) / sg);
          if (idx !== last) {
            last = idx;
            onTick();
            ptr.classList.remove("flick");
            void ptr.offsetWidth;
            ptr.classList.add("flick");
          }
          if (p < 1) raf = requestAnimationFrame(fr);
          else {
            raf = 0;
            mode = "idle";
            stop();
          }
        };
        raf = requestAnimationFrame(fr);
      });
    },
    setTo(index) {
      stop();
      mode = "idle";
      const cur = ((rot % 360) + 360) % 360;
      rot = rot + ((targetFor(index, 0) - cur + 360) % 360);
      cv.style.transform = `rotate(${rot}deg)`;
    },
    setMode(m) {
      mode = m;
    },
    redraw() {
      drawWheel(cv);
    },
    destroy() {
      stop();
      window.clearInterval(bulbTimer);
      box.innerHTML = "";
    },
  };
}
