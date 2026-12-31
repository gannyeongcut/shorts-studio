'use strict';
// 복사해서 쓰는 본보기 (`_` 로 시작해서 앱은 안 불러옴). 설명 = README.md
addSkill({
  id: 'example', order: 80, name: '보기', tip: '고른 영상들을 반투명으로', need: 1, types: ['video'],
  async run(cs, k) {
    k.busy('재는 중');                                        // 1) 재기·계산
    const ok = cs.filter(c => mediaById(c.mediaId));
    if (!ok.length) return '바꿀 영상이 없어요';               // 2) 못 하면 까닭만
    await k.edit(() => { for (const c of ok) c.opacity = 0.5; });   // 3) 고치기는 마지막에 한 번
    return `영상 ${ok.length}개를 바꿨어요`;                   // 4) 띄울 한 줄
  },
});
