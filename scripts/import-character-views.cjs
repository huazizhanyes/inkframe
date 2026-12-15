const fs=require('node:fs');const path=require('node:path');
// Import only the reviewed breakdown sheets. Never ship editable XFL workspaces.
const names={front:'正面站姿',threeQuarter:'侧面.fla',profile:'正侧面',rearQuarter:'侧背面',back:'正背面'};
const root=path.resolve(__dirname,'..');
const out=path.join(root,'resources','character-views');
fs.mkdirSync(out,{recursive:true});
for(const [id,folder] of Object.entries(names)){
  const dir=path.join(root,'demo',folder);
  const file=path.join(dir,folder.replace(/\.fla$/,'')+'.png');
  const png=fs.readFileSync(file);
  if(png.readUInt32BE(0)!==0x89504e47 || !fs.existsSync(path.join(dir,'DOMDocument.xml'))) throw new Error('缺少 PNG/XFL：'+folder);
  fs.copyFileSync(file,path.join(out,id+'.png'));
  console.log(id,png.readUInt32BE(16),png.readUInt32BE(20));
}
