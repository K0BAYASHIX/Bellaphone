const numericEffects = {
  98: value=>`${value} dommages Air`, 99: value=>`${value} dommages Feu`, 96: value=>`${value} dommages Eau`, 97: value=>`${value} dommages Terre`,
  92: value=>`${value} vol Terre`, 93: value=>`${value} vol Air`, 94: value=>`${value} vol Feu`,
  2822: value=>`${value} dommages du meilleur élément`,2828: value=>`${value} vol du meilleur élément`,
  3002: value=>`${value} soins du meilleur élément`,2998: value=>`${value} soins Eau`,
  1020: value=>`Bouclier : ${value}% du niveau`,138: value=>`${value} Puissance`,111: value=>`${value} PA`,
  115: value=>`${value}% Critique`,1076: value=>`${value}% Résistance`,752: value=>`${value} Fuite`,776: value=>`${value}% Érosion`,
  1159: value=>`Soins reçus x${value}%`,1079: value=>`-${value} PA`,1075: value=>`Durée des effets : -${value}`,
  1109: value=>`Soin : ${value}% des PV max`,1078: value=>`${value}% Vitalité`,1223: value=>`Dommages : ${value}% des dommages finaux subis`,
  2973: value=>`Soin : ${value}% des dommages occasionnés`,2807: value=>`${value}% Résistance distance`,
  89: value=>`Dommages Neutre : ${value}% PV du lanceur`,1092: value=>`Dommages Neutre : ${value}% PV érodés de la cible`,86: value=>`Dommages Terre : ${value}% PV du lanceur`,
  6: value=>`Attire de ${value} case${value==='1'?'':'s'}`,5: value=>`Repousse de ${value} case${value==='1'?'':'s'}`,
  1041: value=>`Recule de ${value} case${value==='1'?'':'s'}`,1042: value=>`Avance de ${value} case${value==='1'?'':'s'}`,
  432: value=>`+${value} Taille d'aura`,433: value=>`-${value} Taille d'aura`,2872: value=>`Seuil : ${value} PV`
};
function formattedEffect(effect){
 const id=effect.effectId??effect.actionId;
 const format=numericEffects[id];
 if(!format||!(effect.visibleInTooltip??Boolean(effect.m_flags&1)))return null;
 const value=id===432||id===433?String(effect.diceSide):effect.diceSide&&effect.diceSide!==effect.diceNum?`${effect.diceNum} à ${effect.diceSide}`:String(effect.diceNum);
 const duration=effect.duration===-1?' (infini)':effect.duration>0?` (${effect.duration} tour${effect.duration===1?'':'s'})`:'';
 return format(value)+duration;
}

module.exports={formattedEffect};
