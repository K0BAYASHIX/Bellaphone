const test=require('node:test');
const assert=require('node:assert/strict');
const {changes,compareVersions}=require('../site/history.js');
const {formattedEffect}=require('./effect-values.cjs');

const reference={
 version:'3.8.4.8',date:'2026-12-10',
 spells:[{id:'sort-bellaura-ocre',name:'Bellaura Ocre',description:'Description initiale',grades:[['(niv. 1)',['0 PA','Portée 0'],['État 7287 (infini)','Aura · Ennemis : −20% Fuite (indissipable)'],[]]]}],
 rankMetadata:{'sort-bellaura-ocre':[{rangeType:'Fixe',initialCooldown:0,secondary:{normal:[],critical:[]}}]}
};

test('ignore les paramètres internes et conserve les valeurs comparables',()=>{
 const next=structuredClone(reference);
 next.version='3.8.4.9';
 next.spells[0].description='Description reformulée';
 next.spells[0].grades[0][2]=['État 7299 (infini)','Aura · Ennemis : −20% Fuite (retiré à la mort)','Effet indirect · code interne'];
 assert.deepEqual(changes(reference,next),[]);
 assert.equal(compareVersions(reference,next).length,1);
});

test('affiche les modifications de PA, de portée et d’effets avec les deux valeurs',()=>{
 const next=structuredClone(reference);
 next.spells[0].grades[0][1][0]='1 PA';
 next.spells[0].grades[0][2][1]='Aura · Ennemis : −15% Fuite (indissipable)';
 next.rankMetadata['sort-bellaura-ocre'][0].rangeType='Modifiable';
 const rows=changes(reference,next)[0].ranks[0].rows.filter(row=>row.changed);
 assert.deepEqual(rows.map(row=>row.label),['Coût en PA','Type de portée','Effets']);
 assert.deepEqual(rows[0].before,['0 PA']);
 assert.deepEqual(rows[0].after,['1 PA']);
 assert.deepEqual(rows[2].removed,['Ennemis : −20% Fuite (indissipable)']);
 assert.deepEqual(rows[2].added,['Ennemis : −15% Fuite (indissipable)']);
});

test('conserve les effets secondaires chiffrés et ignore la taille interne de la carte',()=>{
 const old=structuredClone(reference),next=structuredClone(reference);
 old.rankMetadata['sort-bellaura-ocre'][0].secondary.normal=['Rebond : 34 à 38 dommages Air'];
 next.rankMetadata['sort-bellaura-ocre'][0].secondary.normal=['Rebond : 36 à 40 dommages Air'];
 const row=changes(old,next)[0].ranks[0].rows.find(item=>item.label==='Effets déclenchés');
 assert.deepEqual(row.removed,['Rebond : 34 à 38 dommages Air']);
 assert.deepEqual(row.added,['Rebond : 36 à 40 dommages Air']);
 old.spells=[{id:'sort-extension-du-territoire',name:'Extension du Territoire',grades:[['(niv. 1)',[],["+67 Taille d'aura (1 tour)"],[]]]}];
 next.spells=[{id:'sort-extension-du-territoire',name:'Extension du Territoire',grades:[['(niv. 1)',[],["+1000 Taille d'aura (1 tour)"],[]]]}];
 assert.deepEqual(changes(old,next),[]);
});

test('formate les dommages visibles provenant des deux sources',()=>{
 assert.equal(formattedEffect({effectId:98,visibleInTooltip:true,diceNum:7,diceSide:9,duration:0}),'7 à 9 dommages Air');
 assert.equal(formattedEffect({actionId:98,m_flags:79,diceNum:8,diceSide:10,duration:1}),'8 à 10 dommages Air (1 tour)');
 assert.equal(formattedEffect({actionId:98,m_flags:0,diceNum:8,diceSide:10,duration:0}),null);
});
