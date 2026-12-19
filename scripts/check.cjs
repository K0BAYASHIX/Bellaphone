const fs = require('node:fs/promises');
const {formattedEffect}=require('./effect-values.cjs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const get = async url => JSON.parse((await exec(process.platform === 'win32' ? 'curl.exe' : 'curl', ['-fsSL','--retry','2','--max-time','20',url], {maxBuffer:8000000})).stdout);
const api = 'https://api.dofusdb.fr/';
const game = 'https://api.dofusdu.de/dofus3/v1/meta/version';
const marker = /<script type="application\/json" id="patch-archive">([^<]+)<\/script>/;
const index = 'site/index.html';
const rawFile = 'data/verified-dofusdb.json';
const normalize = s => (s || '').replace(/\s+/g,' ').trim();
const numberOrder = (a,b) => a.localeCompare(b,undefined,{numeric:true});
const dateParis = date => new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(date));
const disposable = new Set(['_id','m_id','createdAt','updatedAt','effectUid']);
function comparable(value){
 if(Array.isArray(value))return value.map(comparable);
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.keys(value).sort().filter(key=>!disposable.has(key)).map(key=>[key,comparable(value[key])]));
}
const equal=(a,b)=>JSON.stringify(comparable(a))===JSON.stringify(comparable(b));
async function query(route,field,ids,select=[]){
 const url=new URL(api+route);
 for(const id of ids)url.searchParams.append(field+'[$in][]',id);
 for(const key of select)url.searchParams.append('$select[]',key);
 url.searchParams.set('$limit','50');
 const result=[];
 do {
  url.searchParams.set('$skip',String(result.length));
  const page=await get(url.href);
  if(!page.data?.length)throw Error('Couverture DofusDB incomplète : '+route);
  result.push(...page.data);
  if(result.length>=page.total)return result;
 } while(true);
}
async function load(previous,version){
 const ids=Object.values(previous.ids);
 const batches=[];
 for(let i=0;i<ids.length;i+=9)batches.push(ids.slice(i,i+9));
 const [spells,levels]=await Promise.all([
  Promise.all(batches.map(batch=>query('spells','id',batch,['id','name','description','spellLevels']))).then(x=>x.flat()),
  Promise.all(batches.map(batch=>query('spell-levels','spellId',batch))).then(x=>x.flat())
 ]);
 if(await get(api+'version')!==version||spells.length!==ids.length)throw Error('Version ou couverture modifiée pendant le relevé.');
 const active=new Set(spells.flatMap(spell=>spell.spellLevels));
 const ranks=levels.filter(rank=>active.has(rank.id));
 if(new Set(ranks.map(rank=>rank.id)).size!==active.size)throw Error('Rangs actifs incomplets.');
 return {version,ids:previous.ids,spells,levels:ranks};
}
function field(lines,pattern,value){
 const at=lines.findIndex(text=>pattern.test(text));
 if(at>=0)lines.splice(at,1,...(value?[value]:[]));
 else if(value)lines.push(value);
}
function reconcileNumericEffects(lines, before, after){
 if(before.length!==after.length)return;
 for(const [index,oldEffect] of before.entries()){
  const newEffect=after[index];
  if(equal(oldEffect,newEffect)||oldEffect.effectId!==newEffect.effectId)continue;
  const oldText=formattedEffect(oldEffect),newText=formattedEffect(newEffect);
  if(!oldText||!newText||oldText===newText)continue;
  const fields=['diceNum','diceSide','duration'];
  const normalized=structuredClone(oldEffect);
  for(const key of fields)normalized[key]=newEffect[key];
  if(!equal(normalized,newEffect))continue;
  const matches=lines.map((text,i)=>normalize(text)===normalize(oldText)?i:-1).filter(i=>i>=0);
  if(matches.length!==1)continue;
  lines[matches[0]]=newText;
  before[index]=normalized;
 }
}
function compareRank(spell,grade,previous,current){
 const left=structuredClone(previous),right=structuredClone(current);
 const handled=['apCost','minRange','range','criticalHitProbability','minCastInterval','minPlayerLevel','maxCastPerTurn','maxCastPerTarget','castTestLos','castInLine','needFreeCell','needTakenCell','rangeCanBeBoosted','initialCooldown','maxGlobalCastPerTurn','maxGlobalCastPerTarget'];
 for(const key of handled){delete left[key];delete right[key];}
 const knownFlags=1|4|8|16|64;
 const flagFields=[['castInLine',1],['castTestLos',4],['needFreeCell',8],['needTakenCell',16],['rangeCanBeBoosted',64]];
 if([previous,current].some(rank=>flagFields.some(([key,mask])=>Boolean(rank.m_flags&mask)!==Boolean(rank[key]))))return false;
 left.m_flags&=~knownFlags;
 right.m_flags&=~knownFlags;
 for(const [column,key] of [[2,'effects'],[3,'criticalEffect']]){
  reconcileNumericEffects(grade[column],left[key],right[key]);
 }
 if(!equal(left,right))return false;
 const po=current.minRange===current.range?String(current.range):current.minRange+' à '+current.range;
 const conditions=[
  [['apCost'],/^\d+ PA$/,current.apCost+' PA'],
  [['minRange','range'],/^Portée /,'Portée '+po],
  [['criticalHitProbability'],/^Critique /,current.criticalHitProbability?'Critique '+current.criticalHitProbability+' %':''],
  [['minCastInterval'],/^Relance : /,current.minCastInterval?'Relance : '+current.minCastInterval+' tours':''],
  [['maxCastPerTurn'],/lancers? par tour$/,current.maxCastPerTurn?current.maxCastPerTurn+' lancers par tour':''],
  [['maxCastPerTarget'],/lancers? par cible$/,current.maxCastPerTarget?current.maxCastPerTarget+' lancers par cible':''],
  [['castTestLos'],/ligne de vue$/i,current.castTestLos?'Ligne de vue':'Sans ligne de vue'],
  [['castInLine'],/^Lancer en ligne$/,current.castInLine?'Lancer en ligne':''],
  [['needFreeCell'],/^Case libre$/,current.needFreeCell?'Case libre':''],
  [['needTakenCell'],/^Case occupée$/,current.needTakenCell?'Case occupée':''],
  [['maxGlobalCastPerTurn'],/^Limite globale par tour :/,current.maxGlobalCastPerTurn?'Limite globale par tour : '+current.maxGlobalCastPerTurn:''],
  [['maxGlobalCastPerTarget'],/^Limite globale par cible :/,current.maxGlobalCastPerTarget?'Limite globale par cible : '+current.maxGlobalCastPerTarget:'']
 ];
 for(const [keys,pattern,value] of conditions)if(keys.some(key=>previous[key]!==current[key]))field(grade[1],pattern,value);
 if(previous.minPlayerLevel!==current.minPlayerLevel)grade[0]='(niv. '+current.minPlayerLevel+')';
 return true;
}
async function main(){
 const [version,release,html,rawText]=await Promise.all([get(api+'version'),get(game),fs.readFile(index,'utf8'),fs.readFile(rawFile,'utf8')]);
 if(typeof version!=='string'||!/^\d+\.\d+(?:\.\d+)*$/.test(version)||release.release!=='main'||typeof release.version!=='string'){
  throw Error('Les sources ne retournent pas une version PC exploitable.');
 }
 if(release.version!==version){
  const note='Sources en cours de synchronisation : DofusDB '+version+', Dofusdude '+release.version+'. Le dernier relevé vérifié est conservé.';
  console.log(note);
  if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,note+'\n');
  return;
 }
 const archive=JSON.parse(html.match(marker)[1]);
 const previous=JSON.parse(rawText);
 const latest=archive.snapshots.at(-1);
 const now=dateParis(Date.now());
 const statusFile='data/verification.json';
 const status=await fs.readFile(statusFile,'utf8').then(JSON.parse).catch(()=>null);
 if(!status||status.month!==now.slice(0,7)||status.version!==version)await fs.writeFile(statusFile,JSON.stringify({month:now.slice(0,7),date:now,version},null,2)+'\n');
 if(numberOrder(version,latest.version)<=0){
  if(version===latest.version){
   const current=await load(previous,version);
   const changed=current.spells.filter(spell=>{
    const old=previous.spells.find(row=>row.id===spell.id);
    return !old||!equal(old.spellLevels,spell.spellLevels)||old.description.fr!==spell.description.fr||old.name.fr!==spell.name.fr;
   });
   const ranks=current.levels.filter(rank=>!equal(previous.levels.find(row=>row.id===rank.id),rank));
   if(changed.length||ranks.length){
    const review=[...changed.map(row=>row.name.fr),...ranks.map(row=>row.spellId+' / '+row.id)];
    const pending=archive.patches.find(row=>row.version===version&&row.date===now&&row.status==='pending'&&row.reason==='same-version');
    const entry=pending||{version,date:now,url:'https://www.dofus.com/fr/mmorpg/actualites/maj',status:'pending',reason:'same-version'};
    entry.review=review;
    if(!pending)archive.patches.push(entry);
    await fs.writeFile(index,html.replace(marker,()=>'<script type="application/json" id="patch-archive">'+JSON.stringify(archive).replace(/</g,'\\u003c')+'</script>'));
    console.log('Données modifiées sans nouvelle version. Relevé précédent conservé : '+review.join(', '));
    return;
   }
   console.log('Relevé direct vérifié à nouveau : '+current.spells.length+' sorts et '+current.levels.length+' rangs.');
  }
  return;
 }
 if(previous.version!==latest.version)throw Error('Relevé brut de référence incompatible.');
 const date=dateParis(release.update_stamp);
 const current=await load(previous,version);
 const spells=structuredClone(latest.spells);
 const unresolved=[];
 for(const spell of spells){
  const id=previous.ids[spell.id];
  const before=previous.spells.find(row=>row.id===id);
  const after=current.spells.find(row=>row.id===id);
  if(!before||!after||before.spellLevels.length!==after.spellLevels.length||after.spellLevels.length!==spell.grades.length){unresolved.push(spell.name+' · rangs');continue;}
  if(normalize(before.description.fr)!==normalize(after.description.fr))spell.description=normalize(after.description.fr);
  if(normalize(before.name.fr)!==normalize(after.name.fr))unresolved.push(spell.name+' · nom');
  for(const [i,grade] of spell.grades.entries()){
   const oldRank=previous.levels.find(row=>row.id===before.spellLevels[i]);
   const newRank=current.levels.find(row=>row.id===after.spellLevels[i]);
   if(!oldRank||!newRank||!compareRank(spell,grade,oldRank,newRank))unresolved.push(spell.name+' · rang '+(i+1));
  }
 }
 const oldEntry=archive.patches.find(row=>row.version===version);
 const entry=oldEntry||{version,date,url:'https://www.dofus.com/fr/mmorpg/actualites/maj',source:'DofusDB',sourceUrl:api+'version',observedVersion:true};
 if(!oldEntry)archive.patches.push(entry);
 if(unresolved.length){
  entry.status='pending';
  entry.review=unresolved;
  console.log('Version '+version+' repérée. Données à éclaircir : '+unresolved.join(', '));
 }else{
  entry.status=equal(spells,latest.spells)?'unchanged':'verified';
  delete entry.review;
  archive.snapshots.push({schema:1,version,date:entry.date,observed:now,source:'DofusDB',spells});
  await fs.writeFile(rawFile,JSON.stringify(current)+'\n');
  console.log('Comparatif versionné validé : '+version);
 }
 const next=html.replace(marker,()=>'<script type="application/json" id="patch-archive">'+JSON.stringify(archive).replace(/</g,'\\u003c')+'</script>');
 if(next!==html)await fs.writeFile(index,next);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
