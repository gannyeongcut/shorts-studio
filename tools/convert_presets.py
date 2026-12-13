import json,sys,os
SRC='/mnt/user-data/uploads/Presets/Combination/Presets'
IMG={'c49d0bcc58f8564d639496dbeb18da7f.png':('bar_top.png','위 검은 띠'),
     '346cf93c436ba22c5203ee2bb8acadf1.png':('bar_bottom.png','아래 검은 띠'),
     'cb394e96caafda7be7c7b0174af61ef5.png':('red_bar.png','빨간 띠'),
     '0c88437cc7d544337b18e17b93e7b1e2.webp':('logo_sample.png','작품 로고 (바꾸기)')}
def hexc(c): return '#%02x%02x%02x'%tuple(round(max(0,min(1,v))*255) for v in c[:3])
out=[]
for n in [1,5,13]:
    name=f'나의 사전 설정{n}'
    j=json.load(open(f'{SRC}/{name}/preset_draft/draft_content.json',encoding='utf-8'))
    d=j['materials']['drafts'][0]['draft']; m=d['materials']
    mats={x['id']:(k,x) for k,v in m.items() if isinstance(v,list) for x in v if isinstance(x,dict) and 'id' in x}
    layers=[]
    for tr in d['tracks']:
        for s in tr.get('segments',[]):
            k,x=mats[s['material_id']]; cl=s['clip']
            L={'x':cl['transform']['x'],'y':cl['transform']['y'],'scale':cl['scale']['x'],'rot':cl.get('rotation',0),'opacity':cl.get('alpha',1),'z':s.get('render_index',0)}
            if k=='videos':
                fn=os.path.basename(x['path']); a,label=IMG[fn]
                L.update(type='image',asset=a,label=label,w=x['width'],h=x['height'])
                if a=='logo_sample.png': L['slot']='logo'
            elif k=='texts':
                cj=json.loads(x['content']); st=cj['styles']; s0=st[0]
                txt=cj['text']
                spans=[]
                base=hexc(s0['fill']['content']['solid']['color'])
                for sty in st:
                    col=hexc(sty['fill']['content']['solid']['color'])
                    if col!=base: spans.append({'s':sty['range'][0],'e':sty['range'][1],'color':col})
                L.update(type='text',text=txt,font=os.path.splitext(os.path.basename(s0['font']['path']))[0],
                    size=s0['size'],color=base,spans=spans,italic=bool(s0.get('italic')),
                    letterSpacing=x.get('letter_spacing',0),lineSpacing=x.get('line_spacing',0),maxWidth=x.get('line_max_width',0.82),align='center')
                if s0.get('strokes'):
                    sk=s0['strokes'][0]; L['stroke']={'color':hexc(sk['content']['solid']['color']),'w':sk['width']}
                if s0.get('shadows'):
                    sh=s0['shadows'][0]; L['shadow']={'color':hexc(sh['content']['solid']['color']),'alpha':sh['alpha'],'dist':sh['distance'],'blur':sh['diffuse'],'angle':sh['angle']}
            layers.append(L)
    layers.sort(key=lambda L:-L['z'])   # 위에 그려질 것 먼저
    out.append({'id':f'capcut{n}','name':name,'layers':layers})
json.dump(out,open('/home/claude/app/assets/presets/presets.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
for p in out: print(p['name'],[ (L['type'],L.get('label') or L.get('text')[:10]) for L in p['layers']])
