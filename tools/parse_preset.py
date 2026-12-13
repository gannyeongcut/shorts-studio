import json,sys
j=json.load(open(sys.argv[1],encoding='utf-8'))
d=j['materials']['drafts'][0]['draft']
m=d['materials']
mats={}
for k,v in m.items():
    if isinstance(v,list):
        for x in v:
            if isinstance(x,dict) and 'id' in x: mats[x['id']]=(k,x)
print('inner canvas',d.get('canvas_config'),'dur',d.get('duration'))
for tr in d['tracks']:
    for s in tr.get('segments',[]):
        k,x=mats.get(s['material_id'],('?',{}))
        cl=s.get('clip') or {}
        info={'track':tr.get('type'),'mat':k,'t':s.get('target_timerange'),'pos':cl.get('transform'),'scale':cl.get('scale'),'rot':cl.get('rotation'),'alpha':cl.get('alpha'),'render':s.get('render_index')}
        print('SEG',json.dumps(info,ensure_ascii=False))
        if k=='texts':
            try: cj=json.loads(x.get('content','{}'))
            except: cj={}
            print('   text',repr(cj.get('text')))
            for st in cj.get('styles',[])[:3]:
                print('   style',json.dumps(st,ensure_ascii=False)[:700])
            print('   font',x.get('font_path'),x.get('font_name'),x.get('font_resource_id'),x.get('font_title'))
            print('   misc',{kk:x.get(kk) for kk in ['alignment','line_spacing','letter_spacing','border_width','border_color','background_color','background_alpha','text_size','typesetting','line_max_width','bold_width','shadow_color']})
        elif k in('videos','stickers'):
            print('   ',{kk:x.get(kk) for kk in ['type','path','material_name','width','height','resource_id']})
        elif k:
            print('   ',k,json.dumps({kk:x.get(kk) for kk in list(x)[:12]},ensure_ascii=False)[:300])
