(function () {
  'use strict';

  const conditionFields = [
    ['Coût en PA', 'pa', /^\d+ PA$/],
    ['Portée', 'portee', /^Portée /],
    ['Relance', 'relance', /^Relance\s*:/],
    ['Coup critique', 'effets', /^Critique /],
    ['Lancers par tour', 'other', /lancers? par tour$/],
    ['Lancers par cible', 'other', /lancers? par cible$/],
    ['Ligne de vue', 'other', /ligne de vue$/i],
  ];

  function gameplayEffects(spell, values) {
    const namedStates={6:'Enraciné',7:'Pesanteur',97:'Indéplaçable'};
    return values.map(value=>value.replace(/^(État |Enlève l'état )(6|7|97)\b/,(_,prefix,id)=>prefix+namedStates[id])).filter(value => !/^Effet indirect · |^État \d+\b|^Enlève l'état \d+\b|^Réinitialise le compteur\b|^Enlève les effets du (?:rang du )?sort\b/i.test(value)).map(value => {
      if (spell.id === 'sort-extension-du-territoire' && /^\+(?:67|1000) Taille d'aura/.test(value)) {
        return value.replace(/^\+(?:67|1000) Taille d'aura/, 'Étend la Bellaura à tout le terrain');
      }
      return value.replace(/^Aura · /, '').replace(/\(retiré à la mort\)/g, '(indissipable)');
    });
  }

  const same = (before, after) => before.length === after.length && before.every((value, index) => value === after[index]);

  function projectRank(spell, index, metadata) {
    const grade = spell?.grades[index];
    if (!grade) return null;
    const rows = new Map();
    rows.set('Niveau d’obtention', { kind: 'other', values: [grade[0]] });
    for (const [label, kind, pattern] of conditionFields) {
      rows.set(label, { kind, values: grade[1].filter(value => pattern.test(value)) });
      if (label === 'Portée' && metadata?.rangeType) rows.set('Type de portée', { kind: 'portee', values: [metadata.rangeType] });
    }
    if (metadata?.initialCooldown !== undefined) rows.set('Relance initiale', {kind:'relance',values:[`${metadata.initialCooldown} tour${metadata.initialCooldown===1?'':'s'}`]});
    rows.set('Autres conditions', { kind: 'other', values: grade[1].filter(value => !conditionFields.some(([, , pattern]) => pattern.test(value))) });
    rows.set('Effets', { kind: 'effets', values: gameplayEffects(spell, grade[2]) });
    rows.set('Effets critiques', { kind: 'effets', values: gameplayEffects(spell, grade[3]) });
    if(metadata?.secondary?.normal?.length)rows.set('Effets déclenchés',{kind:'effets',values:metadata.secondary.normal});
    if(metadata?.secondary?.critical?.length)rows.set('Effets déclenchés critiques',{kind:'effets',values:metadata.secondary.critical});
    return rows;
  }

  function subtract(values, other) {
    const remaining = [...other];
    return values.filter(value => {
      const index = remaining.indexOf(value);
      if (index < 0) return true;
      remaining.splice(index, 1);
      return false;
    });
  }

  function compareRank(before, after, index, beforeMeta, afterMeta) {
    const left = projectRank(before, index, beforeMeta);
    const right = projectRank(after, index, afterMeta);
    return [...new Set([...(left?.keys() || []), ...(right?.keys() || [])])].map(label => {
      const a = left?.get(label)?.values || [];
      const b = right?.get(label)?.values || [];
      const kind = right?.get(label)?.kind || left?.get(label)?.kind;
      const unknown = ['Type de portée','Relance initiale'].includes(label) && (!a.length || !b.length);
      const changed = !unknown && (kind === 'effets' && /^Effets/.test(label) ? !same([...a].sort(), [...b].sort()) : !same(a, b));
      const removed = changed && /^Effets/.test(label) ? subtract(a, b) : a;
      const added = changed && /^Effets/.test(label) ? subtract(b, a) : b;
      return { label, kind, before: a, after: b, removed, added, changed };
    }).filter(row => (row.before.length || row.after.length) && !(row.label==='Relance initiale'&&!row.changed&&row.before[0]==='0 tours'&&row.after[0]==='0 tours'));
  }

  function compareVersions(before, after) {
    const left = new Map(before.spells.map(spell => [spell.id, spell]));
    const right = new Map(after.spells.map(spell => [spell.id, spell]));
    return [...new Set([...right.keys(), ...left.keys()])].map(id => {
      const a = left.get(id);
      const b = right.get(id);
      const ranks = Array.from({ length: Math.max(a?.grades.length || 0, b?.grades.length || 0) }, (_, index) => ({
        number: index + 1,
        rows: compareRank(a, b, index, before.rankMetadata?.[id]?.[index], after.rankMetadata?.[id]?.[index]),
      }));
      const changed = ranks.some(rank => rank.rows.some(row => row.changed));
      return { id, name: (b || a).name, ranks, changed };
    });
  }

  function changes(before, after) {
    return compareVersions(before, after).filter(spell => spell.changed);
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(text, handler, className) {
    const node = element('button', text, className);
    node.type = 'button';
    node.addEventListener('click', handler);
    return node;
  }

  function selectField(label, id) {
    const wrapper = element('label', label);
    const select = element('select');
    select.id = id;
    wrapper.append(select);
    return { wrapper, select };
  }

  const date = value => value.split('-').reverse().join('/');
  const normalize = value => value.toLocaleLowerCase('fr').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/œ/g, 'oe');

  function mount(history, archive) {
    const snapshots = [...archive.snapshots].sort((a, b) => a.date.localeCompare(b.date) || a.version.localeCompare(b.version, undefined, { numeric: true }));
    if (!snapshots.length) return;
    let beforeIndex = Math.max(0, snapshots.length - 2);
    let afterIndex = snapshots.length - 1;
    let selectedSpell = '';
    let selectedRank = '1';
    let mode = changes(snapshots[beforeIndex], snapshots[afterIndex]).length ? 'changes' : 'all';
    let query = '';
    let category = 'all';
    let favoritesOnly = false;
    let comparison = [];

    const sidebar = element('aside', undefined, 'history-box history-sidebar');
    sidebar.append(element('h2', 'Versions de la Bellaphone'));
    const timeline = element('ol', undefined, 'timeline');
    sidebar.append(timeline);
    const workspace = element('section', undefined, 'history-box history-workspace');
    const heading = element('h2', 'Comparatif des mises à jour');
    workspace.append(heading);
    const controls = element('div', undefined, 'history-version-controls');
    const before = selectField('Avant', 'compare-from');
    const after = selectField('Après', 'auto-compare-to');
    controls.append(before.wrapper, after.wrapper);
    for (const [index, snapshot] of snapshots.entries()) {
      const label = `${snapshot.version} · ${date(snapshot.date)}`;
      before.select.add(new Option(label, String(index)));
      after.select.add(new Option(label, String(index)));
    }
    workspace.append(controls);
    const status = element('p', '', 'history-comparison-status');
    status.id = 'compare-status';status.setAttribute('role', 'status');
    const modes = element('div', undefined, 'history-mode-switch');
    const changesButton = button('Sorts modifiés', () => setMode('changes'));
    const allButton = button('Tous les sorts', () => setMode('all'));
    modes.append(changesButton, allButton);
    const summaryBar=element('div',undefined,'history-summary-bar');
    summaryBar.append(status,modes);
    workspace.append(summaryBar);
    const filters = element('div', undefined, 'history-browser-filters');
    const search = element('input');
    search.type = 'search';search.placeholder = 'Rechercher un sort…';search.setAttribute('aria-label', 'Rechercher un sort');
    search.id = 'history-search';
    const favorite = button('★ Favoris', () => { favoritesOnly = !favoritesOnly; favorite.setAttribute('aria-pressed', String(favoritesOnly)); renderBody(); });
    favorite.setAttribute('aria-pressed', 'false');
    filters.append(search, favorite);
    const types = element('div', undefined, 'history-filters history-change-types');
    for (const [value, label] of [['all','Tous les changements'],['pa','PA'],['portee','Portée'],['relance','Relance'],['effets','Effets'],['other','Conditions']]) {
      const control = button(label, () => { category = value; renderBody(); });
      control.dataset.type = value;
      types.append(control);
    }
    workspace.append(filters, types);
    const body = element('div', undefined, 'history-comparison-body');
    body.id = 'diff-results';workspace.append(body);
    history.replaceChildren(sidebar, workspace);

    const icons = new Map([...document.querySelectorAll('#cards article')].map(card => [card.dataset.name, card.querySelector('.spell-card img')]));
    const iconFor = name => icons.get(name)?.cloneNode();
    const isFavorite = name => Boolean(window.bellaphoneFavorites?.has(name));

    function setMode(next) {
      mode = next;
      category = 'all';
      renderBody();
    }

    function selectVersions(a, b) {
      beforeIndex = Math.min(a, b);
      afterIndex = Math.max(a, b);
      if (beforeIndex === afterIndex && snapshots.length > 1) {
        if (afterIndex > 0) beforeIndex--;
        else afterIndex++;
      }
      before.select.value = String(beforeIndex);
      after.select.value = String(afterIndex);
      comparison = compareVersions(snapshots[beforeIndex], snapshots[afterIndex]);
      renderTimeline();
      renderBody();
    }

    function renderTimeline() {
      timeline.replaceChildren();
      const records = snapshots.map((snapshot, index) => ({ snapshot, index, patch: archive.patches.find(item => item.status !== 'pending' && item.version === snapshot.version && item.date === snapshot.date) }));
      for (const item of archive.patches.filter(patch => patch.status==='pending'||!snapshots.some(snapshot => snapshot.version === patch.version && snapshot.date === patch.date))) records.push({ patch: item, index: -1 });
      records.sort((a, b) => (b.snapshot?.date || b.patch.date).localeCompare(a.snapshot?.date || a.patch.date) || (b.snapshot?.version || b.patch.version).localeCompare(a.snapshot?.version || a.patch.version, undefined, { numeric: true }));
      for (const record of records) {
        const { snapshot, patch, index } = record;
        const item = element('li');
        const version = snapshot?.version || patch.version;
        const timestamp = snapshot?.date || patch.date;
        const count = index > 0 ? changes(snapshots[index - 1], snapshot).length : 0;
        const label = index === 0 ? `Référence${snapshot.observed ? ` · relevé ${date(snapshot.observed)}` : ''}` : index < 0 ? 'Relevé en attente' : count ? `${count} sort${count > 1 ? 's' : ''} modifié${count > 1 ? 's' : ''}` : 'Aucun changement confirmé';
        const face = index < 0 ? element('div', undefined, 'history-version-card pending') : button('', () => {
          mode = count ? 'changes' : 'all';category = 'all';query = '';search.value = '';
          selectVersions(index === 0 ? 0 : index - 1, index === 0 ? snapshots.length - 1 : index);
        }, 'history-version-card');
        if (index >= 0) {
          face.setAttribute('aria-pressed', String(index === afterIndex));
          if (index === beforeIndex) face.dataset.before = 'true';
        }
        const top = element('div', undefined, 'history-version-top');
        top.append(element('strong', `DOFUS ${version}`), element('time', date(timestamp)));
        face.append(top, element('small', label));
        item.append(face);
        const link = element('a', 'Notes Ankama', 'history-version-source');
        link.href = patch?.url || 'https://www.dofus.com/fr/mmorpg/actualites/maj/1773361-eveil-bellaphones';
        link.target = '_blank';link.rel = 'noopener';item.append(link);
        timeline.append(item);
      }
    }

    function makeTable(rank, changedOnly) {
      const table = element('table', undefined, 'comparison-table');
      const head = table.createTHead().insertRow();
      for (const text of ['Caractéristique', `Avant · ${snapshots[beforeIndex].version}`, `Après · ${snapshots[afterIndex].version}`]) {
        const cell = element('th', text);cell.scope = 'col';head.append(cell);
      }
      let rows = rank.rows.filter(row => !changedOnly || row.changed && (category === 'all' || category === row.kind));
      if(!changedOnly){
        const byLabel=new Map(rows.map(row=>[row.label,row]));
        const range=byLabel.get('Portée'),type=byLabel.get('Type de portée');
        const perTurn=byLabel.get('Lancers par tour'),perTarget=byLabel.get('Lancers par cible');
        const joined=(first,second,side)=>[...(first?.[side]||[]),...(second?.[side]||[])].join(' · ');
        rows=rows.filter(row=>row.label!=='Type de portée'||!range).filter(row=>row.label!=='Lancers par cible'||!perTurn).map(row=>{
          if(row===range&&type)return {...row,before:[joined(range,type,'before')],after:[joined(range,type,'after')],changed:range.changed||type.changed};
          if(row===perTurn&&perTarget){
            const format=side=>joined(perTurn,perTarget,side).replace(/ lancers? par /g,' / ');
            return {...row,label:'Limites de lancer',before:[format('before')],after:[format('after')],changed:perTurn.changed||perTarget.changed};
          }
          return row;
        });
      }
      const tbody = table.createTBody();
      for (const row of rows) {
        const tr = tbody.insertRow();
        if (row.changed) tr.className = 'gameplay-changed';
        const title = element('th', row.label);title.scope = 'row';tr.append(title);
        for (const values of [changedOnly ? row.removed : row.before, changedOnly ? row.added : row.after]) {
          const cell = tr.insertCell();
          cell.textContent = values.join('\n') || '—';
        }
      }
      return table;
    }

    function spellHeading(spell) {
      const title = element('h3', undefined, 'history-spell-title');
      const image = iconFor(spell.name);
      if (image) title.append(image);
      title.append(document.createTextNode(spell.name));
      if (isFavorite(spell.name)) title.append(element('span', '★', 'history-favorite-marker'));
      return title;
    }

    function renderChanged(filtered) {
      if (!filtered.length) {
        const empty = element('div', undefined, 'history-empty');
        empty.append(element('strong', comparison.some(spell => spell.changed) ? 'Aucun sort ne correspond aux filtres.' : 'Aucun changement de jeu confirmé pour ces versions.'), button('Comparer les valeurs', () => { query = '';search.value = '';favoritesOnly = false;favorite.setAttribute('aria-pressed','false');setMode('all'); }));
        body.append(empty);
        return;
      }
      for (const spell of filtered) {
        const section = element('article', undefined, 'history-change-card');
        const top = element('div', undefined, 'history-change-heading');
        top.append(spellHeading(spell), button('Toutes les valeurs', () => { selectedSpell = spell.id;selectedRank = 'all';setMode('all'); }));
        section.append(top);
        for (const rank of spell.ranks.filter(rank => rank.rows.some(row => row.changed && (category === 'all' || category === row.kind)))) {
          section.append(element('h4', `Rang ${rank.number}`), makeTable(rank, true));
        }
        body.append(section);
      }
    }

    function renderAll(filtered) {
      if (!filtered.length) { body.append(element('p', 'Aucun sort ne correspond à la recherche.', 'history-empty'));return; }
      if (!filtered.some(spell => spell.id === selectedSpell)) selectedSpell = filtered[0].id;
      const spell = filtered.find(item => item.id === selectedSpell);
      const grid = element('div', undefined, 'history-spell-browser');
      const list = element('div', undefined, 'history-spell-list');
      list.setAttribute('aria-label', 'Liste des sorts');
      if (selectedRank !== 'all' && !spell.ranks.some(rank => String(rank.number) === selectedRank)) selectedRank = '1';
      for (const item of filtered) {
        const control = button('', () => { selectedSpell = item.id;selectedRank = '1';renderBody(); });
        control.setAttribute('aria-pressed', String(item.id === selectedSpell));
        const image = iconFor(item.name);
        if (image) control.append(image);
        control.append(element('span', item.name));
        if (item.changed) control.append(element('small', 'Modifié', 'history-change-badge'));
        list.append(control);
      }
      const detail = element('section', undefined, 'history-spell-detail');
      detail.append(spellHeading(spell));
      const ranks = element('div', undefined, 'history-ranks');
      for (const [value,label] of [['all','Tous les rangs'],...spell.ranks.map(rank => [String(rank.number),`Rang ${rank.number}`])]) {
        const control = button(label, () => { selectedRank = value;renderBody(); });
        control.setAttribute('aria-pressed', String(selectedRank === value));
        ranks.append(control);
      }
      detail.append(ranks);
      for (const rank of spell.ranks.filter(rank => selectedRank === 'all' || String(rank.number) === selectedRank)) {
        if (spell.ranks.length > 1 && selectedRank==='all') detail.append(element('h4', `Rang ${rank.number}`));
        detail.append(makeTable(rank, false));
      }
      grid.append(list, detail);body.append(grid);
      const active=list.querySelector('[aria-pressed=true]');
      if(active)list.scrollTop=Math.max(0,active.offsetTop-list.offsetTop-list.clientHeight/2);
    }

    function renderBody() {
      const modified = comparison.filter(spell => spell.changed);
      const count = comparison.reduce((total, spell) => total + spell.ranks.length, 0);
      status.textContent = `${modified.length ? `${modified.length} sort${modified.length > 1 ? 's' : ''} modifié${modified.length > 1 ? 's' : ''}` : 'Aucun changement concret confirmé'} · ${comparison.length} sorts et ${count} rangs comparés`;
      changesButton.textContent = `Sorts modifiés (${modified.length})`;
      allButton.textContent = `Tous les sorts (${comparison.length})`;
      changesButton.setAttribute('aria-pressed', String(mode === 'changes'));
      allButton.setAttribute('aria-pressed', String(mode === 'all'));
      types.hidden = mode !== 'changes' || !modified.length;
      for (const control of types.children) control.setAttribute('aria-pressed', String(control.dataset.type === category));
      const filtered = (mode === 'changes' ? modified : comparison).filter(spell => normalize(spell.name).includes(normalize(query)) && (!favoritesOnly || isFavorite(spell.name)) && (mode === 'all' || category === 'all' || spell.ranks.some(rank => rank.rows.some(row => row.changed && row.kind === category))));
      body.replaceChildren();
      if (mode === 'changes') renderChanged(filtered);
      else renderAll(filtered);
    }

    before.select.addEventListener('change', () => selectVersions(Number(before.select.value), afterIndex));
    after.select.addEventListener('change', () => selectVersions(beforeIndex, Number(after.select.value)));
    search.addEventListener('input', () => { query = search.value;renderBody(); });
    document.addEventListener('bellaphone-favorites', renderBody);
    if (snapshots.length < 2) {before.select.disabled = true;after.select.disabled = true;}
    selectVersions(beforeIndex, afterIndex);
  }

  const api = { gameplayEffects, compareRank, compareVersions, changes, mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    window.BellaphoneHistory = api;
    window.bellaphoneGameplayChanges = changes;
  }
})();
