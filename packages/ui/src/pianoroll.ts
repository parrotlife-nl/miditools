/** Live view (proposal §5.3): scrolling piano roll per channel, with bar lines when timing is known. */

export interface LiveNote {
  ch: number;
  pitch: number;
  vel: number;
  start: number; // beats (quarters) from bar 1
  end: number | null;
}

export interface RollState {
  notes: LiveNote[];
  now: number; // beats
  beatsPerBar: number | null; // null: timing unknown
  channels: { ch: number; name: string }[];
}

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function drawRoll(canvas: HTMLCanvasElement, st: RollState) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = css('--frame-1');
  g.fillRect(0, 0, w, h);
  const lanes = st.channels.length ? st.channels : [{ ch: -1, name: 'Waiting for notes…' }];
  const laneH = h / lanes.length;
  const labelW = 96;
  const pxPerBeat = 28;
  const visibleBeats = (w - labelW) / pxPerBeat;
  const left = Math.max(0, st.now - visibleBeats * 0.85);
  const x = (b: number) => labelW + (b - left) * pxPerBeat;
  g.font = `${css('--fs-label')} ${css('--font-ui')}`;
  // bar lines
  if (st.beatsPerBar) {
    const first = Math.floor(left / st.beatsPerBar) * st.beatsPerBar;
    for (let b = first; b < left + visibleBeats; b += 1) {
      const isBar = Math.abs(b / st.beatsPerBar - Math.round(b / st.beatsPerBar)) < 1e-6;
      g.strokeStyle = isBar ? css('--text-dim') : css('--line');
      g.globalAlpha = isBar ? 0.6 : 0.4;
      g.beginPath();
      g.moveTo(x(b) + 0.5, 0);
      g.lineTo(x(b) + 0.5, h);
      g.stroke();
      if (isBar) {
        g.globalAlpha = 1;
        g.fillStyle = css('--text-dim');
        g.font = `${css('--fs-label')} ${css('--font-num')}`;
        g.fillText(String(Math.round(b / st.beatsPerBar) + 1), x(b) + 3, 11);
      }
    }
    g.globalAlpha = 1;
  }
  lanes.forEach((lane, i) => {
    const y0 = i * laneH;
    g.strokeStyle = css('--line');
    g.beginPath();
    g.moveTo(0, y0 + laneH + 0.5);
    g.lineTo(w, y0 + laneH + 0.5);
    g.stroke();
    g.fillStyle = css('--frame-1');
    g.fillRect(0, y0, labelW, laneH);
    g.fillStyle = css('--text');
    g.font = `${css('--fs-label')} ${css('--font-ui')}`;
    g.fillText(lane.name, 8, y0 + 18);
    const ns = st.notes.filter((n) => n.ch === lane.ch);
    if (!ns.length) return;
    let lo = 127;
    let hi = 0;
    for (const n of ns) {
      lo = Math.min(lo, n.pitch);
      hi = Math.max(hi, n.pitch);
    }
    lo -= 2;
    hi += 2;
    const span = Math.max(12, hi - lo);
    const noteH = Math.max(2, Math.min(8, (laneH - 8) / span));
    for (const n of ns) {
      const e = n.end ?? st.now;
      if (e < left) continue;
      const nx = x(n.start);
      const nw = Math.max(2, (e - n.start) * pxPerBeat - 1);
      const ny = y0 + 4 + (1 - (n.pitch - lo) / span) * (laneH - 8 - noteH);
      g.globalAlpha = 0.45 + (n.vel / 127) * 0.55;
      g.fillStyle = n.end === null ? css('--accent') : css('--text');
      g.fillRect(Math.max(labelW, nx), ny, nw - Math.max(0, labelW - nx), noteH);
    }
    g.globalAlpha = 1;
  });
  // now line
  g.fillStyle = css('--accent');
  g.fillRect(x(st.now), 0, 2, h);
}
