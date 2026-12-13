// npx electron test/render_test.js <프리셋 번호 0/1/2> <out.png>
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 400, height: 400, webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false } });
  await w.loadURL('data:text/html,<canvas id=c width=1080 height=1920></canvas>');
  const idx = +process.argv[process.argv.length - 2], out = process.argv[process.argv.length - 1];
  const code = `
  (async()=>{
   const R=require(${JSON.stringify(path.join(__dirname,'../src/render.js'))});
   const fs=require('fs'),path=require('path'),{pathToFileURL}=require('url');
   const FD=process.env.SHORTS_FONT_DIR||path.join(process.env.LOCALAPPDATA||'','Microsoft','Windows','Fonts');
   for (const f of ['GmarketSansTTFBold','GmarketSansTTFMedium']){const ff=new FontFace(f,fs.readFileSync(path.join(FD,f+'.ttf')));await ff.load();document.fonts.add(ff);}
   const P=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(__dirname,'../assets/presets/presets.json'))},'utf8'))[${idx}];
   const imgs={};
   for(const L of P.layers) if(L.type==='image'){const im=new Image();im.src=pathToFileURL(path.join(${JSON.stringify(path.join(__dirname,'../assets/presets'))},L.asset)).href;await im.decode();imgs[L.asset]=im;}
   const project={width:1080,height:1920,tracks:[],clips:[]};
   P.layers.forEach((L,i)=>{project.tracks.push({id:'t'+i});project.clips.push({...L,id:'c'+i,track:'t'+i,start:0,dur:10});});
   const ctx=document.getElementById('c').getContext('2d');
   R.renderFrame(ctx,project,1,c=>{const im=imgs[c.asset];return im?{src:im,w:im.naturalWidth,h:im.naturalHeight}:null;});
   return document.getElementById('c').toDataURL('image/png');
  })()`;
  const url = await w.webContents.executeJavaScript(code);
  fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
  app.quit();
});
