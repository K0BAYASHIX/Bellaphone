const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { changes: gameplayChanges } = require('../site/history.js');
const { formattedEffect } = require('./effect-values.cjs');

const exec = promisify(execFile);
const curl = process.platform === 'win32' ? 'curl.exe' : 'curl';
const repository = 'https://github.com/dofusdude/dofus3-main/releases';
const marker = /<script type="application\/json" id="patch-archive">([^<]+)<\/script>/;
const prefix = 'Effet indirect · ';
const auraSpells = { 33262: 33270, 33263: 33271, 33264: 33272, 33265: 33273, 33266: 33274, 33267: 33275 };
const auraLabels = {
  752: value => `+${value} Fuite`,
  1163: value => `Dommages subis × ${value}%`,
  1076: value => `+${value}% Résistance`,
  116: value => `−${value} PO`,
  138: value => `+${value} Puissance`,
  1159: value => `Soins reçus × ${value}%`,
  111: value => `+${value} PA`,
  2853: value => `−${value}% Fuite`,
  115: value => `+${value}% Critique`,
  786: value => `Soin sur l’attaquant : ${value}% des dommages`,
  1020: value => `Bouclier : ${value}% du niveau`,
  776: value => `+${value}% Érosion`,
};
const dispellable = { 1: 'dissipable', 2: 'retiré à la mort', 3: 'indissipable' };

async function download(version, file, directory) {
  const target = path.join(directory, `${version}-${file}`);
  try { return JSON.parse(await fs.readFile(target, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await exec(curl, ['-fsSL', '--retry', '2', '--max-time', '180', `${repository}/download/${version}/${file}`, '-o', target]);
  return JSON.parse(await fs.readFile(target, 'utf8'));
}

function records(file) {
  return new Map(file.references.RefIds.filter(row => row.data && Number.isInteger(row.data.id)).map(row => [row.data.id, row.data]));
}

function effects(rank) {
  return [...rank.effects.Array, ...rank.criticalEffect.Array];
}

function collect(spells, levels, ids) {
  const roots = new Set(Object.values(ids));
  const lower = Math.min(...roots);
  const graph = { roots: {}, spells: {}, levels: {} };
  const effectOwners = new Map();
  const castActions = new Set([1160,792,2160,2960,2794,293,2935]);
  for (const rank of levels.values()) {
      for (const effect of effects(rank)) if (effect.effectUid > 0) effectOwners.set(effect.effectUid, rank);
  }
  function visit(spellId, rankIds, reached) {
    const spell = spells.get(spellId);
    if (!spell) throw Error(`Sort référencé introuvable : ${spellId}`);
    graph.spells[spellId] = spell;
    for (const id of rankIds) {
      if (reached.has(id)) continue;
      reached.add(id);
      const rank = levels.get(id);
      if (!rank) throw Error(`Rang référencé introuvable : ${id}`);
      graph.levels[id] = rank;
      const linked = new Map();
      function link(child, rankList) {
        const previous = linked.get(child) || new Set();
        for (const rankId of rankList) previous.add(rankId);
        linked.set(child, previous);
      }
      if (auraSpells[spellId]) link(auraSpells[spellId], spells.get(auraSpells[spellId]).spellLevels.Array);
      for (const effect of effects(rank)) {
        // Spell IDs can be stored in different parameters, and an effect may reference another effect UID.
        for (const value of [effect.diceNum, effect.diceSide, effect.value]) {
          if (castActions.has(effect.actionId) && value === effect.diceNum && spells.has(value)) {
            const child = spells.get(value);
            const ranks = child.spellLevels.Array.filter(id => levels.get(id)?.grade === effect.diceSide);
            link(value, ranks.length ? ranks : child.spellLevels.Array);
          } else if (value >= lower && spells.has(value)) link(value, spells.get(value).spellLevels.Array);
          if (effect.actionId === 2406 && value > 0 && effectOwners.has(value)) {
            const owner = effectOwners.get(value);
            link(owner.spellId, [owner.id]);
          }
        }
      }
      for (const [child, rankList] of linked) visit(child, rankList, reached);
    }
  }
  for (const [key, spellId] of Object.entries(ids)) {
    const spell = spells.get(spellId);
    if (!spell) throw Error(`Sort de la Bellaphone introuvable : ${spellId}`);
    graph.roots[key] = spell.spellLevels.Array.map(rankId => {
      const reached = new Set();
      visit(spellId, [rankId], reached);
      return [...reached];
    });
  }
  // Keep the remaining ranks of every discovered spell for a full versioned audit.
  const audited = new Set();
  for (;;) {
    const spellId = Object.keys(graph.spells).map(Number).find(id => !audited.has(id));
    if (spellId === undefined) break;
    audited.add(spellId);
    visit(spellId, spells.get(spellId).spellLevels.Array, new Set());
  }
  return graph;
}

async function getGraph(version, directory, ids) {
  const [spells, levels, definitions, states, language] = await Promise.all(['spells.json', 'spell_levels.json', 'effects.json', 'spell_states.json', 'fr.json'].map(name => download(version, name, directory)));
  const graph = collect(records(spells), records(levels), ids);
  graph.schema = 3;
  graph.source = `${repository}/tag/${version}`;
  graph.names = Object.fromEntries(Object.values(graph.spells).map(spell => [spell.id, { name: language.entries[spell.nameId] || spell.adminName || `Sort ${spell.id}`, description: language.entries[spell.descriptionId] || '' }]));
  const definitionsById = records(definitions);
  const stateById = records(states);
  const usedActions = new Set(Object.values(graph.levels).flatMap(rank => effects(rank).map(effect => effect.actionId)));
  const usedStates = new Set();
  for (const rank of Object.values(graph.levels)) {
    for (const effect of effects(rank)) {
      if ([950, 951].includes(effect.actionId)) usedStates.add(effect.value);
      for (const match of effect.targetMask.matchAll(/(?:^|[, *])[eE](\d+)/g)) usedStates.add(Number(match[1]));
    }
  }
  graph.definitions = Object.fromEntries([...usedActions].filter(id => definitionsById.has(id)).map(id => {
    const definition = definitionsById.get(id);
    return [id, { ...definition, label: language.entries[definition.descriptionId] || `Effet ${id}` }];
  }));
  graph.states = Object.fromEntries([...usedStates].filter(id => stateById.has(id)).map(id => {
    const state = stateById.get(id);
    return [id, { ...state, label: language.entries[state.nameId] || `État ${id}` }];
  }));
  return graph;
}

async function getJson(url) {
  return JSON.parse((await exec(curl, ['-fsSL', '--retry', '2', '--max-time', '30', url], { maxBuffer: 8_000_000 })).stdout);
}

async function verifyLive(graph, version) {
  const api = 'https://api.dofusdb.fr/';
  if (await getJson(api + 'version') !== version) return false;
  const ids = Object.keys(graph.levels);
  const live = new Map();
  for (let i = 0; i < ids.length; i += 30) {
    const url = new URL(api + 'spell-levels');
    for (const id of ids.slice(i, i + 30)) url.searchParams.append('id[$in][]', id);
    url.searchParams.set('$limit', '50');
    const page = await getJson(url.href);
    for (const record of page.data || []) live.set(record.id, record);
  }
  if (live.size !== ids.length || await getJson(api + 'version') !== version) throw Error('Couverture ou version DofusDB modifiée pendant la vérification des effets indirects.');
  const effectFields = ['actionId','baseEffectId','diceNum','diceSide','value','duration','dispellable','delay','targetMask','triggers','effectTriggerDuration','random','group','modificator','effectElement','targetId','order'];
  const zoneFields = ['shape','param1','param2','damageDecreaseStepPercent','maxDamageDecreaseApplyCount'];
  const normalize = effect => [...effectFields.map(field => effect[field]), ...zoneFields.map(field => effect.zoneDescr[field]), Boolean(effect.zoneDescr.includeCarried), Boolean(effect.zoneDescr.isStopAtTarget), Boolean(effect.zoneDescr.onlyAffectIfInSightLine)];
  const rankFields = ['spellId','grade','apCost','minRange','range','criticalHitProbability','minCastInterval','minPlayerLevel','maxCastPerTurn','maxCastPerTarget','maxGlobalCastPerTurn','maxGlobalCastPerTarget','maxStack','initialCooldown','globalCooldown','statesCriterion'];
  for (const rank of Object.values(graph.levels)) {
    const row = live.get(rank.id);
    if(rankFields.some(field=>rank[field]!==row[field]))throw Error(`Écart client/DofusDB sur les conditions du sort ${rank.spellId}, rang ${rank.grade}.`);
    if(Boolean(rank.m_flags&64)!==Boolean(row.rangeCanBeBoosted))throw Error(`Type de portée divergent : ${rank.spellId}, rang ${rank.grade}.`);
    for (const column of ['effects','criticalEffect']) {
      if (JSON.stringify(rank[column].Array.map(normalize)) !== JSON.stringify(row[column].map(normalize))) throw Error(`Écart client/DofusDB sur les effets du sort ${rank.spellId}, rang ${rank.grade}.`);
    }
  }
  console.log(`${ids.length} rangs directs et secondaires recoupés avec DofusDB ${version}.`);
  return true;
}

function auraLines(graph, spellId) {
  const aura = graph.spells[auraSpells[spellId]];
  if (!aura) return [];
  const rank = graph.levels[aura.spellLevels.Array[0]];
  return rank.effects.Array.filter(effect => auraLabels[effect.actionId]).map(effect => {
    const target = effect.targetMask === 'c' ? 'Lanceur' : effect.targetMask.startsWith('g,') ? 'Alliés' : 'Ennemis';
    const value = effect.actionId === 786 ? effect.value : effect.diceNum;
    return `Aura · ${target} : ${auraLabels[effect.actionId](value)} (${dispellable[effect.dispellable] || 'dissipation inconnue'})`;
  });
}

function changedFields(before, after, key = '') {
  if (before === after) return [];
  if (before === undefined || after === undefined) return [key ? `${key}.$presence` : '$presence'];
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(field => field !== 'effectUid').flatMap(field => changedFields(before[field], after[field], key ? `${key}.${field}` : field));
  }
  return [key || '$presence'];
}

function indirectSignatures(graph, root, ranks) {
  return ranks.map(reached => {
    const groups = {};
    for (const id of reached) {
      const rank = graph.levels[id];
      if (rank.spellId === root) continue;
      const label = graph.spells[rank.spellId]?.adminName || 'Effet secondaire';
      const aura = Object.values(auraSpells).includes(rank.spellId);
      const detail = aura ? structuredClone(rank) : rank;
      if (aura) for (const effect of detail.effects.Array) {
        if (!auraLabels[effect.actionId]) continue;
        delete effect.diceNum;
        delete effect.value;
        delete effect.dispellable;
      }
      const definitions = effects(rank).map(effect => graph.definitions[effect.actionId]);
      (groups[label] ||= []).push({ rank: detail, spell: graph.spells[rank.spellId], definition: definitions });
    }
    return Object.fromEntries(Object.entries(groups).map(([label, records]) => [label, createHash('sha256').update(JSON.stringify(records, (key, value) => key === 'effectUid' ? undefined : value)).digest('hex')]));
  });
}

function verifiedSecondaryValues(graphs, rootIds) {
  const candidates=new Map();
  for(let i=1;i<graphs.length;i++){
    const before=graphs[i-1],after=graphs[i];
    for(const rank of Object.values(after.levels)){
      const previous=before.levels[rank.id];
      if(!previous||rootIds.has(rank.spellId)||Object.values(auraSpells).includes(rank.spellId))continue;
      for(const column of ['effects','criticalEffect']){
        if(previous[column].Array.length!==rank[column].Array.length)continue;
        for(const [index,effect] of rank[column].Array.entries()){
          const old=previous[column].Array[index];
          const from=formattedEffect(old),to=formattedEffect(effect);
          if(!from||!to||from===to||old.actionId!==effect.actionId)continue;
          // A numeric value is attributable only when the action, target and trigger are identical.
          if(changedFields(old,effect).some(field=>!['diceNum','diceSide','duration'].includes(field)))continue;
          candidates.set(`${rank.id}:${column}:${index}`,{rankId:rank.id,column,index,actionId:effect.actionId,reference:effect});
        }
      }
    }
  }
  return [...candidates.values()].filter(candidate=>graphs.every(graph=>{
    const effect=graph.levels[candidate.rankId]?.[candidate.column].Array[candidate.index];
    return effect&&formattedEffect(effect)&&changedFields(candidate.reference,effect).every(field=>['diceNum','diceSide','duration'].includes(field));
  }));
}

function executedRanks(graph, rankId) {
  const visited=new Set();
  const castActions=new Set([1160,792,2160,2960]);
  function visit(id){
    if(visited.has(id)||!graph.levels[id])return;
    visited.add(id);
    for(const effect of effects(graph.levels[id])){
      if(!castActions.has(effect.actionId))continue;
      const spell=graph.spells[effect.diceNum];
      if(!spell)continue;
      const ranks=spell.spellLevels.Array.filter(child=>graph.levels[child]?.grade===effect.diceSide);
      for(const child of ranks.length?ranks:spell.spellLevels.Array.length===1?spell.spellLevels.Array:[])visit(child);
    }
  }
  visit(rankId);
  return visited;
}

function secondaryValues(graph, rootRank, candidates) {
  const reached=executedRanks(graph,rootRank);
  const values={normal:[],critical:[]};
  for(const candidate of candidates){
    if(!reached.has(candidate.rankId))continue;
    const rank=graph.levels[candidate.rankId];
    const effect=rank[candidate.column].Array[candidate.index];
    if(!effect||effect.actionId!==candidate.actionId)continue;
    const text=formattedEffect(effect);
    if(!text)continue;
    const name=graph.spells[rank.spellId].adminName||graph.names[rank.spellId]?.name||'Effet déclenché';
    const target=candidate.column==='criticalEffect'?'critical':'normal';
    values[target].push(`${name} : ${text}`);
  }
  return values;
}

async function main() {
  const html = await fs.readFile('site/index.html', 'utf8');
  const archive = JSON.parse(html.match(marker)[1]);
  const { ids } = JSON.parse(await fs.readFile('data/verified-dofusdb.json', 'utf8'));
  const supplied = process.argv[2];
  const directory = supplied || await fs.mkdtemp(path.join(os.tmpdir(), 'bellaphone-indirect-'));
  try {
    const snapshots = archive.snapshots.filter(snapshot => snapshot.version === '3.8' || /^\d+\.\d+\.\d+\.\d+$/.test(snapshot.version));
    const graphs = [];
    let previousLatestGraph;
    for (const snapshot of snapshots) {
      const sourceVersion = snapshot.version === '3.8' ? '3.8.2.5' : snapshot.version;
      const file = `site/effets-indirects/${sourceVersion}.json`;
      let graph;
      if (snapshot === snapshots.at(-1)) {
        previousLatestGraph=await fs.readFile(file,'utf8').then(JSON.parse).catch(error=>{
          if(error.code!=='ENOENT')throw error;
          return null;
        });
        graph = await getGraph(sourceVersion, directory, ids);
      }
      else graph = await fs.readFile(file, 'utf8').then(JSON.parse).catch(async error => {
        if (error.code !== 'ENOENT') throw error;
        return getGraph(sourceVersion, directory, ids);
      });
      if (graph.schema !== 3) graph = await getGraph(sourceVersion, directory, ids);
      graphs.push(graph);
    }
    if (snapshots.length) {
      const currentVersion = await getJson('https://api.dofusdb.fr/version');
      const release = await getJson('https://api.dofusdu.de/dofus3/v1/meta/version');
      if (currentVersion === release.version && release.release === 'main') {
        if (currentVersion === snapshots.at(-1).version) {
          const currentGraph=graphs.at(-1);
          let reason='';
          try{await verifyLive(currentGraph,currentVersion);}
          catch(error){
            if(!previousLatestGraph||!/^Écart client\/DofusDB|^Type de portée divergent/.test(error.message))throw error;
            reason=error.message;
          }
          if(previousLatestGraph&&previousLatestGraph.schema===currentGraph.schema&&['spells','levels','states','definitions','names'].some(section=>changedFields(previousLatestGraph[section],currentGraph[section]).length))reason||='Données du client modifiées sans nouvelle version.';
          if(reason&&previousLatestGraph){
            const date=new Intl.DateTimeFormat('fr-CA',{timeZone:'Europe/Paris',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
            let pending=archive.patches.find(row=>row.version===currentVersion&&row.date===date&&row.status==='pending'&&row.reason==='same-version');
            if(!pending){pending={version:currentVersion,date,url:'https://www.dofus.com/fr/mmorpg/actualites/maj',status:'pending',reason:'same-version',review:[]};archive.patches.push(pending);}
            pending.review=[...new Set([...(pending.review||[]),reason])];
            graphs[graphs.length-1]=previousLatestGraph;
            console.log('Relevé précédent conservé : '+reason);
          }
        }
        else {
          const pending = archive.patches.find(row => row.version === currentVersion && row.status === 'pending');
          if (pending) {
            const graph = await getGraph(currentVersion, directory, ids);
            await verifyLive(graph, currentVersion);
            pending.indirectAudit = `effets-indirects/${currentVersion}.json`;
            await fs.mkdir('site/effets-indirects',{recursive:true});
            await fs.writeFile(`site/${pending.indirectAudit}`,JSON.stringify(graph)+'\n');
            const previous = graphs.at(-1);
            const modified = Object.entries(graph.levels).filter(([id, rank]) => changedFields(previous.levels[id], rank).length).map(([id]) => Number(id));
            const affected = Object.entries(graph.roots).filter(([, ranks]) => ranks.some(rank => rank.some(id => modified.includes(id)))).map(([key]) => snapshots.at(-1).spells.find(spell => spell.id === key)?.name || key);
            pending.review = [...new Set([...(pending.review || []), ...affected.map(name => `${name} · effets et dépendances à vérifier`)])];
          }
        }
      }else if(previousLatestGraph)graphs[graphs.length-1]=previousLatestGraph;
    }
    // Collect changes over every captured version, then display both sides on their existing snapshots.
    const secondaryCandidates=verifiedSecondaryValues(graphs,new Set(Object.values(ids)));
    const changes = new Map();
    for (let i = 1; i < graphs.length; i++) {
      const before = graphs[i - 1];
      const after = graphs[i];
      let modified = 0;
      for (const rankId of new Set([...Object.keys(before.levels), ...Object.keys(after.levels)])) {
        const rank = after.levels[rankId] || before.levels[rankId];
        const spellId = rank.spellId;
        if (Object.values(ids).includes(spellId)) continue;
        const fields = changedFields(before.levels[rankId], after.levels[rankId]);
        if (!fields.length) continue;
        modified++;
        for (const field of fields) {
          if (Object.values(auraSpells).includes(spellId) && /^(effects\.Array\.[012]\.(diceNum|value|dispellable))$/.test(field)) continue;
          changes.set(`${rankId}:${field}`, { rankId: Number(rankId), spellId, field });
        }
      }
      for (const section of ['spells','names','definitions','states']) {
        for (const id of new Set([...Object.keys(before[section]), ...Object.keys(after[section])])) {
          const fields = changedFields(before[section][id], after[section][id]);
          if (!fields.length) continue;
          modified++;
          for (const field of fields) changes.set(`${section}:${id}:${field}`, { section, id: Number(id), field });
        }
      }
      const auraModified = Object.values(auraSpells).some(id => JSON.stringify(before.spells[id]?.spellLevels.Array.map(rank => before.levels[rank])) !== JSON.stringify(after.spells[id]?.spellLevels.Array.map(rank => after.levels[rank])));
      if (modified || auraModified) {
        const patch = archive.patches.find(row => row.status !== 'pending' && row.version === snapshots[i].version && row.date === snapshots[i].date);
        if (patch) {
          if (patch.status === 'unchanged') patch.status = 'verified';
          patch.indirectSource = graphs[i].source;
          if (patch.version === '3.8.4.9') patch.url = 'https://www.dofus.com/fr/mmorpg/actualites/maj/1773361-eveil-bellaphones/correctifs/1773532-patch-notes-3-8-4-9-15-12-2026';
        }
      }
    }
    for (const [i, snapshot] of snapshots.entries()) {
      const graph = graphs[i];
      snapshot.indirectSummary = {};
      snapshot.rankMetadata = {};
      for (const spell of snapshot.spells) {
        const root = ids[spell.id];
        snapshot.rankMetadata[spell.id] = (graph.roots[spell.id] || []).map(reached => {
          const rank=graph.levels[reached[0]];
          const secondary=secondaryValues(graph,rank.id,secondaryCandidates);
          return {rangeType:rank.m_flags&64?'Modifiable':'Fixe',initialCooldown:rank.initialCooldown,secondary};
        });
        snapshot.indirectSummary[spell.id] = indirectSignatures(graph, root, graph.roots[spell.id] || []);
        for (const [gradeIndex, grade] of spell.grades.entries()) {
          for (const column of [2, 3]) grade[column] = grade[column].filter(line => !line.startsWith(prefix) && !line.startsWith('Aura · '));
          grade[2].push(...auraLines(graph, root));
        }
      }
      console.log(`${snapshot.version} : ${Object.keys(graph.roots).length} sorts du catalogue, ${Object.keys(graph.spells).length} sorts avec dépendances, ${Object.keys(graph.levels).length} rangs.`);
      await fs.mkdir('site/effets-indirects', { recursive: true });
      const sourceVersion = snapshot.version === '3.8' ? '3.8.2.5' : snapshot.version;
      await fs.writeFile(`site/effets-indirects/${sourceVersion}.json`, JSON.stringify(graph) + '\n');
      snapshot.indirectAudit = `effets-indirects/${sourceVersion}.json`;
      snapshot.indirectVersion = sourceVersion;
    }
    for(let i=1;i<snapshots.length;i++){
      const patch=archive.patches.find(row=>row.status!=='pending'&&row.version===snapshots[i].version&&row.date===snapshots[i].date);
      if(patch?.status==='unchanged'&&gameplayChanges(snapshots[i-1],snapshots[i]).length)patch.status='verified';
    }
    console.log(`${changes.size} paramètres indirects modifiés entre les relevés.`);
    const next = html.replace(marker, () => '<script type="application/json" id="patch-archive">' + JSON.stringify(archive).replace(/</g, '\\u003c') + '</script>');
    if (next !== html) await fs.writeFile('site/index.html', next);
  } finally {
    if (!supplied) {
      for (const file of await fs.readdir(directory)) await fs.unlink(path.join(directory, file));
      await fs.rmdir(directory);
    }
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
