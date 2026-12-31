'use strict';
/* 강냉컷 — 미리보기 소리가 한계(0dB)를 넘어 갈라지지 않게 막음 (2026-12-31 사용자 「소리를 최대로 키우면 갈라지는 현상」)
   소리를 5ms 늦게 내보내면서 앞을 미리 보고, 넘칠 순간만 크기를 부드럽게 줄임. 안 넘치면 소리는 그대로.
   OpenReel(MIT)의 내보내기 리미터에서 생각을 빌림(코드 복사 없음). 돌아오는 것은 천천히(50ms) — 빨리 돌아오면 낮은 소리가 떨림.
   내보내기는 ffmpeg(loudnorm·alimiter)가 맡음 — app.js mixAudio 다음. */
const LIMITER = (() => {
  const CODE = `registerProcessor('cut-limiter', class extends AudioWorkletProcessor {
    constructor() {
      super();
      const L = this.L = Math.round(sampleRate * 0.005);
      this.top = 0.98; this.back = 1 - Math.exp(-1 / (sampleRate * 0.05));
      this.line = [new Float32Array(L), new Float32Array(L)];   // 늦춘 소리
      this.at = new Float64Array(L + 2); this.low = new Float64Array(L + 2); this.h = 0; this.t = 0;   // 앞 5ms 에서 가장 많이 줄여야 하는 값
      this.avg = new Float64Array(L + 1).fill(1); this.sum = L + 1; this.env = 1; this.n = 0;
    }
    process([inp], [out]) {
      const { L, line, at, low, avg } = this, z = L + 2, len = out[0].length, A = inp[0], B = inp[1] || A;
      for (let i = 0; i < len; i++) {
        const a = A ? A[i] : 0, b = B ? B[i] : 0, p = Math.max(Math.abs(a), Math.abs(b)), want = p > this.top ? this.top / p : 1, n = this.n;
        while (this.t > this.h && low[(this.t - 1) % z] >= want) this.t--;
        at[this.t % z] = n; low[this.t++ % z] = want;
        while (at[this.h % z] < n - L) this.h++;
        const m = low[this.h % z]; this.env = m < this.env ? m : this.env + (m - this.env) * this.back;
        const k = n % (L + 1); this.sum += this.env - avg[k]; avg[k] = this.env;
        if (k === 0) { let s = 0; for (const v of avg) s += v; this.sum = s; }   // 더하고 빼며 쌓인 오차 지움
        const g = Math.min(1, this.sum / (L + 1)), q = n % L;
        out[0][i] = line[0][q] * g; if (out[1]) out[1][i] = line[1][q] * g;
        line[0][q] = a; line[1][q] = b; this.n++;
      }
      return true;
    }
  });`;
  const outs = new WeakMap();
  // 소리를 이리로 연결. 리미터가 준비되기 전이나 못 만들면 스피커로 바로
  function out(ac) {
    let g = outs.get(ac); if (g) return g;
    g = ac.createGain(); g.connect(ac.destination); outs.set(ac, g);
    const url = URL.createObjectURL(new Blob([CODE], { type: 'text/javascript' }));
    ac.audioWorklet.addModule(url).then(() => {
      const n = new AudioWorkletNode(ac, 'cut-limiter', { outputChannelCount: [2] });
      n.connect(ac.destination); g.disconnect(); g.connect(n);
    }).catch(e => console.warn('리미터 없이 재생', e)).finally(() => URL.revokeObjectURL(url));
    return g;
  }
  return { out, CODE };
})();
