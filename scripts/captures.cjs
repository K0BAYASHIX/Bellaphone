const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {chromium}=require('playwright-core');
const marker=/<script type="application\/json" id="patch-archive">([^<]+)<\/script>/;
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const relative=(folder,file)=>[...folder,file].map(encodeURIComponent).join('/');
const clean=name=>name.replace(/[<>:"/\\|?*]/g,'-');
(async()=>{
 const root=process.argv[2];
 const pageFile=path.join(root,'index.html');
 const original=await fs.readFile(pageFile,'utf8');
 const archive=JSON.parse(original.match(marker)[1]);
 if(process.argv.includes('--all')){
  const {spawnSync}=require('node:child_process');
  let needsGeneration=false;
  for(const entry of archive.snapshots.filter(row=>row.captures||row.indirectAudit&&row.version!=='3.8')){
   const args=[__filename,root,'--version='+entry.version];
   if(process.argv.includes('--check'))args.push('--check');
   const result=spawnSync(process.execPath,args,{stdio:'inherit'});
   if(result.status===2&&process.argv.includes('--check'))needsGeneration=true;
   else if(result.status!==0)throw Error('Échec des captures '+entry.version);
  }
  if(needsGeneration)process.exitCode=2;
  return;
 }
 const requestedVersion=process.argv.find(arg=>arg.startsWith('--version='))?.slice(10);
 const snapshot=requestedVersion?archive.snapshots.find(row=>row.version===requestedVersion):archive.snapshots.at(-1);
 if(!snapshot)throw Error('Relevé de captures introuvable : '+requestedVersion);
 if(archive.snapshots.length===1){console.log('Le relevé de référence dispose déjà de ses captures.');return;}
 const folder=['Captures actualisées','DOFUS '+snapshot.version+' - '+snapshot.date];
 const directory=path.join(root,...folder);
 const expected=snapshot.spells.reduce((count,spell)=>count+spell.grades.length,0);
 const signature=sha(JSON.stringify(['aura-parameter-v3',snapshot.spells]));
 if(snapshot.captureSignature===signature&&snapshot.captures){
  const files=Object.values(snapshot.captures).flat();
  if(files.length===expected&&(await Promise.all(files.map(file=>fs.stat(path.join(root,decodeURIComponent(file))).then(x=>x.isFile()&&x.size>1000).catch(()=>false)))).every(Boolean)){
   console.log(expected+' captures déjà à jour pour '+snapshot.version);
   return;
  }
 }
 if(process.argv.includes('--check')){process.exitCode=2;return;}
 const stage=path.join(path.dirname(directory),'.captures-'+crypto.randomUUID());
 await fs.mkdir(stage,{recursive:true});
 const manifest={};
 try{
  const browser=await chromium.launch({executablePath:process.platform==='win32'?'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe':undefined,args:['--disable-gpu']});
  try{
   const page=await browser.newPage({viewport:{width:720,height:1300},deviceScaleFactor:1});
   const historyScript=await fs.readFile(path.join(root,'history.js'),'utf8');
   await page.setContent(original.replace(/<script src="history\.js[^\"]*"><\/script>/,()=>'<script>'+historyScript.replace(/<\/script/gi,'<\\/script')+'</script>'));
   const attrs=await page.locator('#cards article').evaluateAll(cards=>Object.fromEntries(cards.map(card=>[card.dataset.name,{
    icon:card.querySelector('.spell-card img')?.src,
    tint:card.querySelector('.spell-card').style.getPropertyValue('--spell-tint'),
    type:card.dataset.category
   }])));
   await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;color:#f1eeea;font:15px/1.45 system-ui,sans-serif;background:#111114}
    article{--tint:#c4b393;width:690px;padding:20px;background:#1a1a1e;border:1px solid #47454a;border-top:4px solid var(--tint)}
    header{display:flex;gap:12px;align-items:center;margin-bottom:12px}header img{width:48px;height:48px;border-radius:5px}
    h1{font-size:23px;margin:0}header p{margin:0;color:#d0cbc3}h2{font-size:16px;margin:0 0 6px}
    #description{margin:0 0 13px;color:#ded9d1;white-space:pre-line}
    .section{border-top:1px solid #464448;padding-top:9px;margin-top:10px}
    ul{margin:0;padding-left:22px}li{margin:3px 0}
    #conditions ul{display:flex;flex-wrap:wrap;gap:5px;list-style:none;padding:0}
    #conditions li{border:1px solid #514d51;padding:3px 7px;border-radius:4px;background:#141417}
    #rankchanges{padding:10px 12px;border:1px solid #554d43;border-left:3px solid var(--tint);background:#201f21}
    footer{margin-top:12px;color:#c3bdb4;font-size:12px}
   </style><article><header><img alt=""><div><h1></h1><p id="rank"></p></div></header><p id="description"></p><div id="conditions"></div><div id="effects"></div><div id="critical"></div><div id="rankchanges"></div><footer></footer></article>`);
   const render=page.locator('article');
   for(const spell of snapshot.spells){
    const type=attrs[spell.name]?.type||'';
    const lineage=type.includes('Lignées')||type.includes('Passifs');
    manifest[spell.id]=[];
    for(const [index,rank] of spell.grades.entries()){
     const filename=clean(spell.name)+' - Rang '+String(index+1).padStart(2,'0')+'.png';
     await page.evaluate(async ({spell,index,rank,info,lineage,version,source})=>{
      const labels=['Conditions de lancer','Effets','Coup critique'];
      const containers=['conditions','effects','critical'];
      const previous=spell.grades[index-1];
      const text=(tag,value)=>{const node=document.createElement(tag);node.textContent=value;return node};
      const section=(id,title,lines)=>{
       const target=document.getElementById(id);
       target.replaceChildren();
       target.hidden=!lines.length;
       if(!lines.length)return;
       const list=document.createElement('ul');
       list.append(...lines.map(line=>text('li',line)));
       target.append(text('h2',title),list);
       target.className='section';
      };
      const img=document.querySelector('header img');
      img.hidden=!info?.icon;
      if(info?.icon){img.src=info.icon;await img.decode();}
      document.querySelector('article').style.setProperty('--tint',info?.tint||'#c4b393');
      document.querySelector('h1').textContent=spell.name;
      const start=lineage?(info.type.includes('Passifs')?1:index+2):Number(rank[0].match(/\d+/)?.[0]);
      const end=lineage?(info.type.includes('Passifs')?6:start):Number(spell.grades[index+1]?.[0].match(/\d+/)?.[0])-1;
      const span=!start?'':end>start?' · niveaux '+start+' à '+end:end===start?' · niveau '+start:' · niveau '+start+' et plus';
      document.getElementById('rank').textContent='Rang '+(index+1)+span+(lineage?' de lignée':'');
      const description=document.getElementById('description');
      description.textContent=spell.description;
      description.hidden=!spell.description;
      const wholeField=spell.id==='sort-extension-du-territoire';
      const auraSize=/^\+(\d+) Taille d'aura(.*)$/;
      const present=(value,i)=>wholeField&&i===1?value.replace(auraSize,"Étend la Bellaura à tout le terrain$2 · paramètre interne +$1"):value;
      for(const [i,id] of containers.entries())section(id,labels[i],rank[i+1].map(value=>present(value,i)));
      const differences=[];
      if(previous){
       for(const [i,label] of labels.entries()){
        const before=previous[i+1].filter(value=>!rank[i+1].includes(value));
        const after=rank[i+1].filter(value=>!previous[i+1].includes(value));
        if(wholeField&&i===1&&before.length===1&&after.length===1&&auraSize.test(before[0])&&auraSize.test(after[0])){
         differences.push('Taille de la Bellaura · paramètre interne '+before[0].replace(auraSize,'+$1')+' → '+after[0].replace(auraSize,'+$1'));
         continue;
        }
        if(before.length||after.length)differences.push(label+' · '+(before.join(' · ')||'—')+' → '+(after.join(' · ')||'—'));
       }
      }
      section('rankchanges',previous?'Depuis le rang précédent':'Premier rang',differences.length?differences:[previous?'Aucune différence affichée.':'Valeurs au déblocage.']);
      document.querySelector('footer').textContent='DOFUS '+version+' · Fiche générée à partir du relevé vérifié'+(source?' ('+source+')':'')+'.';
     },{spell,index,rank,info:attrs[spell.name],lineage,version:snapshot.version,source:snapshot.source});
     const bytes=await render.screenshot({path:path.join(stage,filename),animations:'disabled'});
     if(bytes.length<1000||bytes.readUInt32BE(16)!==690)throw Error('Capture incomplète : '+filename);
     manifest[spell.id].push(relative(folder,filename));
    }
   }
  }finally{await browser.close()}
  if(Object.values(manifest).flat().length!==expected)throw Error('Génération incomplète');
  if(await fs.readFile(pageFile,'utf8')!==original)throw Error('La page a changé pendant la génération. Relancer.');
  await fs.mkdir(directory,{recursive:true});
  for(const file of await fs.readdir(stage))await fs.rename(path.join(stage,file),path.join(directory,file));
  snapshot.captures=manifest;
  snapshot.captureSignature=signature;
  const next=original.replace(marker,()=>'<script type="application/json" id="patch-archive">'+JSON.stringify(archive).replace(/</g,'\\u003c')+'</script>');
  const temporary=path.join(root,'.publier-captures-'+crypto.randomUUID()+'.tmp');
  await fs.writeFile(temporary,next,{flag:'wx'});
  try{
   if(await fs.readFile(pageFile,'utf8')!==original)throw Error('La page a changé avant publication. Relancer.');
   await fs.rename(temporary,pageFile);
  }finally{await fs.rm(temporary,{force:true})}
  console.log(expected+' captures générées pour DOFUS '+snapshot.version);
 }finally{
  for(const file of await fs.readdir(stage))await fs.unlink(path.join(stage,file));
  await fs.rmdir(stage);
 }
})().catch(err=>{console.error(err.message);process.exitCode=1});



