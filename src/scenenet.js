'use strict';
// 장면 분할 AI (TransNetV2) — app.js 의 sceneSplit 이 따로 띄우는 프로그램이라 도는 동안 화면이 안 멈춤 (2026-12-28 사용자)
// 쓰는 법: node scenenet.js <48×27 RGB 장면이 이어진 파일> → 마지막 줄에 JSON 배열 [프레임마다 「이 칸 다음에서 장면이 바뀜」 확률 0~1]. 진행은 "p 0.35" 줄로
const fs = require('fs'), os = require('os'), path = require('path');
const ort = require('./lib/onnxruntime/ort.wasm.min.js');
const F = 48 * 27 * 3;
(async () => {
  ort.env.wasm.numThreads = Math.max(1, Math.min(6, os.cpus().length >> 1));
  const net = await ort.InferenceSession.create(fs.readFileSync(path.join(__dirname, '../assets/models/transnetv2.onnx')));
  const fd = fs.openSync(process.argv[2], 'r'), n = Math.floor(fs.fstatSync(fd).size / F), out = [];
  const f = Buffer.alloc(F);
  // 100장씩 보고 가운데 50장만 씀(앞뒤 25장은 문맥). 처음과 끝은 첫·마지막 장을 되풀이
  for (let s = 0; s < n; s += 50) {
    const x = new Float32Array(100 * F);
    for (let k = 0; k < 100; k++) { fs.readSync(fd, f, 0, F, Math.max(0, Math.min(n - 1, s - 25 + k)) * F); x.set(f, k * F); }
    const p = (await net.run({ input: new ort.Tensor('float32', x, [1, 100, 27, 48, 3]) }))[net.outputNames[0]].data;
    for (let k = 0; k < 50 && s + k < n; k++) out.push(+p[25 + k].toFixed(3));
    console.log('p ' + (out.length / n).toFixed(3));
  }
  process.stdout.write(JSON.stringify(out) + '\n', () => process.exit(0));
})().catch((e) => { console.error(e); process.exit(1); });
