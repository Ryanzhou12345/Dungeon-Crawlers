(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const missions = [
    ['The outskirts', 'An unfamiliar face', 'EASY'],
    ['Quiet streets', 'Something feels off', 'EASY'],
    ['The back alleys', 'Keep your eyes open', 'NORMAL'],
    ['After hours', 'They’re still awake', 'NORMAL'],
    ['Market square', 'A crowded afternoon', 'NORMAL'],
    ['Wrong turn', 'A less friendly shortcut', 'NORMAL'],
    ['Greenhouse', 'More than plants', 'HARD'],
    ['The old station', 'Nobody is leaving', 'HARD'],
    ['Night shift', 'The town won’t sleep', 'HARD'],
    ['Main street', 'Nowhere to hide', 'HARD'],
    ['Bad company', 'A growing problem', 'HARD'],
    ['Crossfire', 'Watch every corner', 'VERY HARD'],
    ['The underpass', 'Something down below', 'VERY HARD'],
    ['Red alert', 'The secret is out', 'VERY HARD'],
    ['No way home', 'Still moving forward', 'VERY HARD'],
    ['The hive', 'Too close for comfort', 'EXTREME'],
    ['Overrun', 'They’re everywhere', 'EXTREME'],
    ['Ground zero', 'Where it all began', 'EXTREME'],
    ['One more night', 'Almost at the end', 'EXTREME'],
    ['The last stand', 'The odds are not good', 'NEARLY IMPOSSIBLE']
  ];
  const storageKey = 'undercover-save-v1';
  let progress = { cleared: 0, sound: false, records: {} };
  let storageAvailable = true;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (saved && Number.isInteger(saved.cleared) && saved.cleared >= 0 && saved.cleared <= 20) {
      progress.cleared = saved.cleared;
      progress.sound = saved.sound === true;
      for (let mission = 1; mission <= 20; mission++) {
        const record = saved.records?.[mission];
        if (!record || !Number.isSafeInteger(record.runs) || record.runs < 1) continue;
        if (![record.kills, record.streak].every(value => Number.isInteger(value) && value >= 0 && value <= 60)) continue;
        if (record.fastest !== null && !(Number.isFinite(record.fastest) && record.fastest > 0)) continue;
        if (record.health !== null && !(Number.isFinite(record.health) && record.health >= 0 && record.health <= 100)) continue;
        progress.records[mission] = { runs: record.runs, kills: record.kills, streak: record.streak, fastest: record.fastest, health: record.health };
      }
    }
  } catch {
    storageAvailable = false;
  }

  let game = null;
  let currentMission = 1;
  let gameState = 'closed';
  let lastHealth = 100;
  let lastKills = 0;
  let toastTimer;
  let messageTimer;
  let audioContext;
  let fireTimer;
  const heldPointers = new Map();
  const heldKeys = new Set();

  function saveProgress() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(progress));
    } catch {
      storageAvailable = false;
      toast('Storage is unavailable. Your progress will last until this page closes.');
    }
  }

  function toast(message) {
    clearTimeout(toastTimer);
    $('#toast').textContent = message;
    $('#toast').hidden = false;
    toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3600);
  }

  function playTone(type) {
    if (!progress.sound) return;
    try {
      audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioContext.state === 'suspended') audioContext.resume();
      const tones = {
        shoot: [170, 75, .055, .022], hit: [115, 40, .15, .035],
        kill: [360, 640, .09, .035], scan: [200, 850, .28, .028],
        dash: [450, 90, .12, .03], start: [350, 700, .18, .04],
        win: [520, 1040, .45, .045], lose: [200, 65, .45, .035],
        toggle: [480, 600, .09, .035]
      };
      const [from, to, duration, volume] = tones[type] || tones.toggle;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = type === 'scan' ? 'sine' : 'square';
      oscillator.frequency.setValueAtTime(from, audioContext.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(to, audioContext.currentTime + duration);
      gain.gain.setValueAtTime(volume, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(.001, audioContext.currentTime + duration);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start();
      oscillator.stop(audioContext.currentTime + duration);
    } catch {
      progress.sound = false;
      updateSoundButtons();
      toast('Sound isn’t available in this browser. You can still play.');
    }
  }

  function updateSoundButtons() {
    $$('.sound-toggle').forEach((button) => {
      button.innerHTML = icon(progress.sound ? 'sound' : 'mute');
      button.setAttribute('aria-label', `Turn sound ${progress.sound ? 'off' : 'on'}`);
      button.setAttribute('aria-pressed', String(progress.sound));
    });
  }

  $$('.sound-toggle').forEach((button) => button.addEventListener('click', () => {
    progress.sound = !progress.sound;
    updateSoundButtons();
    saveProgress();
    if (progress.sound) playTone('toggle');
  }));
  updateSoundButtons();

  function drawMissionScene(canvas, index) {
    const ctx = canvas.getContext('2d');
    const width = 280;
    const height = 140;
    canvas.width = width;
    canvas.height = height;
    ctx.imageSmoothingEnabled = false;
    const palettes = [
      ['#d9ddb9', '#bdc698', '#ece1b8', '#82975a', '#b5bf79', '#cfc09a'],
      ['#dcdcc3', '#c2c5ab', '#e7dabe', '#8b9973', '#b9c092', '#cfc4a9'],
      ['#d6d7c9', '#b7bcb0', '#e0dccc', '#84907c', '#a6b099', '#b8bcb0'],
      ['#cbcfbf', '#aab29f', '#d9d8c7', '#7d8d70', '#9ea88b', '#b4b8a4']
    ];
    const [ground, grass, wall, tree, leaves, road] = palettes[index];
    const rect = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
    rect(0, 0, width, height, ground);
    for (let i = 0; i < 70; i++) {
      const x = (i * 37 + index * 13) % width;
      const y = (i * 19 + 8) % height;
      rect(x, y, 2 + i % 3, 2, grass);
    }
    rect(0, 82, width, 39, road);
    rect(110, 0, 48, height, road);
    rect(0, 80, width, 3, '#ebe4cf');
    rect(107, 0, 3, 80, '#ebe4cf');
    for (let i = 0; i < 12; i++) {
      rect(i * 27, 84, 1, 35, '#c3bda5');
      rect(113, i * 18, 43, 1, '#c3bda5');
    }
    function building(x, y, w, h, roof) {
      rect(x + 5, y + 8, w + 3, h, '#8e927840');
      rect(x, y + 10, w, h - 10, wall);
      rect(x + w - 7, y + 12, 7, h - 12, '#b8ae92');
      rect(x - 3, y + 5, w + 6, 13, roof);
      rect(x + 2, y, w - 4, 8, roof);
      rect(x, y + 16, w, 3, '#988f70');
      rect(x + 10, y + 27, 12, 15, '#6a7766');
      rect(x + 11, y + 28, 9, 4, '#d7dcc0');
      rect(x + w - 22, y + 28, 12, h - 28, '#8b8b72');
      rect(x + w - 20, y + 31, 8, h - 31, '#626c5a');
      rect(x - 2, y + h, w + 4, 4, '#e3dbc1');
    }
    function treeSprite(x, y, size = 1) {
      rect(x - 3, y + 16 * size, 26 * size, 7 * size, '#78816830');
      rect(x + 9 * size, y + 9 * size, 5 * size, 15 * size, '#9d946d');
      rect(x + 3 * size, y - 5 * size, 20 * size, 25 * size, tree);
      rect(x - 2 * size, y + 1 * size, 30 * size, 13 * size, tree);
      rect(x + 1 * size, y - 7 * size, 19 * size, 18 * size, leaves);
      rect(x - 4 * size, y, 24 * size, 7 * size, leaves);
      rect(x + 5 * size, y - 4 * size, 7 * size, 3 * size, '#c2ca95');
    }
    if (index === 0) {
      building(24, 20, 65, 53, '#b4a178');
      building(182, -10, 70, 58, '#b6a883');
      treeSprite(176, 55, 1.1);
      treeSprite(249, 111, 1.4);
      treeSprite(8, 110, 1.2);
      rect(197, 61, 28, 3, '#a29773');
      for (let x = 197; x < 227; x += 6) rect(x, 56, 3, 17, '#aaa17b');
    } else if (index === 1) {
      building(16, -4, 78, 69, '#b6a185');
      building(177, 4, 76, 66, '#b1a487');
      treeSprite(17, 107, 1.4);
      treeSprite(247, 89, 1.3);
      rect(196, 110, 27, 11, '#a7aa8c');
      rect(192, 106, 35, 7, '#8e9d7b');
    } else if (index === 2) {
      building(7, -16, 92, 84, '#999d8f');
      building(181, -10, 103, 81, '#a6aa9c');
      rect(195, 98, 17, 15, '#8e9b82');
      rect(194, 95, 19, 4, '#707f6b');
      rect(21, 99, 23, 21, '#aaa58b');
      rect(24, 102, 17, 15, '#bdb79b');
      treeSprite(238, 120, 1.2);
    } else {
      building(3, -12, 92, 78, '#919985');
      building(180, -14, 100, 83, '#a2a58d');
      treeSprite(20, 108, 1.4);
      treeSprite(259, 98, 1.2);
      rect(168, 70, 3, 41, '#6d7864');
      rect(162, 67, 15, 5, '#747f69');
      rect(164, 72, 11, 7, '#e3d7a7');
    }
    rect(130, 99, 12, 4, '#70795640');
    rect(132, 78, 8, 6, '#788676');
    rect(130, 81, 12, 3, '#65766b');
    rect(132, 85, 8, 6, '#cebfa0');
    rect(130, 91, 12, 9, '#7b8c7e');
    rect(132, 100, 3, 5, '#727b69');
    rect(138, 100, 3, 5, '#727b69');
  }

  function renderPreviews() {
    $('#mission-previews').innerHTML = missions.slice(0, 4).map(([name, description], index) => {
      const cleared = index < progress.cleared;
      const unlocked = index <= progress.cleared;
      return `<button class="mission-card ${unlocked ? '' : 'locked'}" data-mission-preview="${index + 1}" aria-label="Mission ${index + 1}: ${name}. ${cleared ? 'Cleared, replay available' : unlocked ? 'Ready to play' : 'Locked'}"><div class="mission-image"><canvas aria-hidden="true" data-scene="${index}"></canvas><span class="mission-badge ${unlocked ? 'unlocked' : ''}">${icon(cleared ? 'check' : unlocked ? 'play' : 'lock')}${cleared ? 'CLEARED' : unlocked ? 'READY TO PLAY' : 'LOCKED'}</span>${!unlocked ? `<span class="image-lock">${icon('lock')}</span>` : ''}</div><div class="mission-info"><div class="mission-title-line"><h3>${name}</h3><span>0${index + 1}</span></div><div class="mission-meta"><span>${description}</span><span class="difficulty" aria-label="Difficulty ${index + 1} out of 4">${[0, 1, 2, 3].map((level) => `<i class="${level <= index ? 'filled' : ''}"></i>`).join('')}</span></div></div></button>`;
    }).join('');
    $$('[data-scene]').forEach((canvas) => drawMissionScene(canvas, Number(canvas.dataset.scene)));
    $$('[data-mission-preview]').forEach((button) => button.addEventListener('click', () => {
      const number = Number(button.dataset.missionPreview);
      if (number > progress.cleared + 1) toast(`Clear mission ${number - 1} to unlock ${missions[number - 1][0]}.`);
      else openMissions();
    }));
  }

  function renderAssignments() {
    $('#saved-count').textContent = `${progress.cleared} / 20 cleared`;
    $('#all-missions').innerHTML = missions.map(([name, , difficulty], index) => {
      const cleared = index < progress.cleared;
      const available = index === progress.cleared;
      const locked = index > progress.cleared;
      return `<button class="assignment ${cleared ? 'cleared' : available ? 'available' : ''}" data-mission="${index + 1}" ${locked ? 'disabled' : ''} aria-label="Mission ${index + 1}: ${name}, ${cleared ? 'cleared' : available ? 'available' : 'locked'}, ${difficulty.toLowerCase()}"><span class="assignment-number">${String(index + 1).padStart(2, '0')}</span>${icon(cleared ? 'check' : available ? 'arrow' : 'lock')}<span class="assignment-name">${name}</span><span class="assignment-status">${cleared ? 'CLEARED · REPLAY' : difficulty}</span></button>`;
    }).join('');
    $$('[data-mission]').forEach((button) => button.addEventListener('click', () => startMission(Number(button.dataset.mission))));
    $('#save-status').textContent = storageAvailable ? 'Progress is saved on this device. No account needed.' : 'Storage is unavailable. Progress is kept only while this page is open.';
  }

  function openMissions() {
    renderAssignments();
    if (!$('#mission-dialog').open) $('#mission-dialog').showModal();
  }

  $$('.open-game').forEach((button) => button.addEventListener('click', openMissions));
  $$('[data-close]').forEach((button) => button.addEventListener('click', () => $(`#${button.dataset.close}`).close()));
  $$('dialog').forEach((dialog) => dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  }));
  $('#mission-dialog .brand').addEventListener('click', () => $('#mission-dialog').close());
  $('#guide-button').addEventListener('click', () => $('#guide-dialog').showModal());

  function showGameMessage(message) {
    clearTimeout(messageTimer);
    $('#game-message').textContent = message;
    $('#game-message').classList.add('visible');
    messageTimer = setTimeout(() => $('#game-message').classList.remove('visible'), 3800);
  }

  function updateHUD(snapshot) {
    const health = Math.max(0, Math.ceil(snapshot.health));
    $('#health-value').textContent = health;
    $('#health-fill').style.width = `${health}%`;
    $('#health-fill').style.background = health < 30 ? '#b56b50' : '#8caa5c';
    $('#monster-count').textContent = `${snapshot.kills} / ${snapshot.total}`;
    for (const ability of ['scan', 'dash']) {
      const button = $(`#${ability}-button`);
      const cooldown = Math.ceil(snapshot[`${ability}Cooldown`] || 0);
      button.disabled = cooldown > 0;
      button.querySelector('span').textContent = cooldown > 0 ? `${cooldown}s` : ability.toUpperCase();
    }
    if (snapshot.health < lastHealth) playTone('hit');
    if (snapshot.kills > lastKills) playTone('kill');
    lastHealth = snapshot.health;
    lastKills = snapshot.kills;
  }

  function startMission(number) {
    if (number < 1 || number > 20 || number > progress.cleared + 1) return;
    $$('dialog[open]').forEach((dialog) => dialog.close());
    clearInputs();
    if (game) game.destroy();
    currentMission = number;
    lastHealth = 100;
    lastKills = 0;
    $('#game-mission-number').textContent = `MISSION ${String(number).padStart(2, '0')} / 20`;
    $('#game-mission-name').textContent = missions[number - 1][0];
    $('#game-screen').hidden = false;
    $('#game-screen').classList.remove('showing-recap');
    $('#game-overlay').hidden = true;
    $('#run-recap').hidden = true;
    $('#run-recap').replaceChildren();
    $('#game-back').setAttribute('aria-label', 'Pause game and view options');
    $('#pause-button').disabled = false;
    document.body.classList.add('playing');
    $('#home').inert = true;
    $('.site-header').inert = true;
    $('.site-footer').inert = true;
    gameState = 'playing';
    game = new window.UndercoverGame($('#game-canvas'), { onUpdate: updateHUD, onEnd: endMission, onMessage: showGameMessage });
    game.start(number);
    playTone('start');
    showGameMessage(number === 1 ? 'Hold FIRE to shoot. Your pilot aims for you.' : number === 20 ? 'Your toughest assignment. Keep moving.' : 'Clear every monster. Watch your health.');
    $('#pause-button').focus({ preventScroll: true });
  }

  function setOverlay({ symbol, eyebrow, title, description, actions }) {
    $('#overlay-symbol').innerHTML = icon(symbol);
    $('#overlay-eyebrow').textContent = eyebrow;
    $('#overlay-title').textContent = title;
    $('#overlay-description').textContent = description;
    const container = $('#overlay-actions');
    container.replaceChildren();
    let pressedAction = null;
    actions.forEach(({ label, action, secondary }) => {
      const button = document.createElement('button');
      button.className = secondary ? 'text-button' : 'button button-yellow';
      button.textContent = label;
      button.addEventListener('pointerdown', () => { pressedAction = button; });
      button.addEventListener('click', (event) => {
        // A thumb released after the controls disappear must not skip the recap.
        if (event.detail > 0 && pressedAction !== button) return;
        pressedAction = null;
        action();
      });
      container.append(button);
    });
    $('#game-overlay').hidden = false;
    if (gameState === 'ended') $('#overlay-title').focus({ preventScroll: true });
    else container.querySelector('button')?.focus({ preventScroll: true });
    $('#game-overlay').scrollTop = 0;
  }

  function pauseGame() {
    if (!game || gameState !== 'playing') return;
    gameState = 'paused';
    clearInputs();
    game.pause();
    setOverlay({
      symbol: 'pause', eyebrow: 'TAKE YOUR TIME', title: 'On a little break.',
      description: 'The monsters aren’t going anywhere. Unfinished missions restart when you leave.',
      actions: [
        { label: 'Keep playing', action: resumeGame },
        { label: 'Restart mission', action: () => startMission(currentMission), secondary: true },
        { label: 'Back to missions', action: () => leaveGame(true), secondary: true }
      ]
    });
  }

  function resumeGame() {
    if (gameState !== 'paused') return;
    $('#game-overlay').hidden = true;
    gameState = 'playing';
    game.resume();
    $('#pause-button').focus({ preventScroll: true });
  }

  function formatTime(seconds) {
    const hundredths = Math.round(seconds * 100);
    if (hundredths < 6000) return `${(hundredths / 100).toFixed(2)}s`;
    return `${Math.floor(hundredths / 6000)}:${((hundredths % 6000) / 100).toFixed(2).padStart(5, '0')}`;
  }

  function recordRun(result) {
    const previous = progress.records[currentMission];
    const records = [];
    if (previous) {
      if (result.kills > previous.kills) records.push(`Most monsters cleared: ${previous.kills} → ${result.kills}.`);
      if (result.stats.bestStreak > previous.streak) records.push(`Best three-second streak: ${previous.streak} → ${result.stats.bestStreak}.`);
      if (result.won && previous.fastest !== null && result.elapsed < previous.fastest) {
        records.push(`Fastest clear: ${formatTime(previous.fastest)} → ${formatTime(result.elapsed)}.`);
      }
      if (result.won && previous.health !== null && result.health > previous.health) {
        records.push(`Most health at finish: ${previous.health} → ${result.health}.`);
      }
    }
    progress.records[currentMission] = {
      runs: (previous?.runs || 0) + 1,
      kills: Math.max(previous?.kills || 0, result.kills),
      streak: Math.max(previous?.streak || 0, result.stats.bestStreak),
      fastest: result.won ? Math.min(previous?.fastest ?? Infinity, result.elapsed) : previous?.fastest ?? null,
      health: result.won ? Math.max(previous?.health ?? 0, result.health) : previous?.health ?? null
    };
    return { previous, records };
  }

  function renderRecap(result, comparison) {
    const recap = $('#run-recap');
    recap.replaceChildren();
    const firstClear = result.won && comparison.previous?.fastest == null;
    const banner = document.createElement('div');
    banner.className = `record-banner${comparison.records.length ? ' new-record' : ''}`;
    const heading = document.createElement('h3');
    heading.textContent = comparison.records.length ? 'New personal best!' : firstClear ? 'Your first clear of this mission!' : !comparison.previous ? 'Your first run is recorded.' : 'Your mission records';
    banner.append(heading);
    if (comparison.records.length) {
      const list = document.createElement('ul');
      for (const text of comparison.records) {
        const item = document.createElement('li');
        item.textContent = text;
        list.append(item);
      }
      banner.append(list);
    } else {
      const note = document.createElement('p');
      note.textContent = firstClear ? 'You’ve set a time to beat on your next visit.' : !comparison.previous ? 'Your next run will be compared with this one.' : 'No new record this time. Your best results are still saved below.';
      banner.append(note);
    }
    recap.append(banner);

    const moment = document.createElement('figure');
    moment.className = 'run-highlight';
    const image = document.createElement('img');
    image.src = result.highlight.image;
    image.alt = `Moment from this run: ${result.highlight.title}`;
    image.width = 440;
    image.height = 480;
    const caption = document.createElement('figcaption');
    const label = document.createElement('span');
    label.className = 'eyebrow';
    label.textContent = `BEST MOMENT · ${formatTime(result.highlight.elapsed)}`;
    const title = document.createElement('h3');
    title.textContent = result.highlight.title;
    const detail = document.createElement('p');
    detail.textContent = result.highlight.detail;
    caption.append(label, title, detail);
    moment.append(image, caption);
    recap.append(moment);

    const stats = document.createElement('dl');
    stats.className = 'run-stats';
    const accuracy = result.stats.shots ? `${Math.round(result.stats.hits / result.stats.shots * 100)}%` : 'No shots';
    for (const [labelText, value] of [
      ['Monsters cleared', `${result.kills} / ${result.total}`], ['Time played', formatTime(result.elapsed)],
      ['Health left', `${Math.ceil(result.health)} / 100`], ['Shot accuracy', accuracy],
      ['Best 3s streak', result.stats.bestStreak], ['Health restored', `+${result.stats.healthRestored}`]
    ]) {
      const cell = document.createElement('div');
      const label = document.createElement('dt');
      label.textContent = labelText;
      const number = document.createElement('dd');
      number.textContent = value;
      cell.append(label, number);
      stats.append(cell);
    }
    recap.append(stats);
    const details = document.createElement('p');
    details.className = 'run-details';
    details.textContent = `${result.stats.hits} of ${result.stats.shots} shots hit · ${result.stats.damageTaken} damage taken · ${result.stats.scans} scans · ${result.stats.dashes} dashes`;
    recap.append(details);

    const best = progress.records[currentMission];
    const personal = document.createElement('p');
    personal.className = 'personal-records';
    personal.textContent = `Mission ${String(currentMission).padStart(2, '0')} bests: ${best.kills} cleared · ${best.streak} in 3s${best.fastest !== null ? ` · ${formatTime(best.fastest)} fastest clear · ${best.health} health at finish` : ' · No clear yet'}.`;
    const storageNote = document.createElement('p');
    storageNote.className = 'recap-save-note';
    storageNote.textContent = storageAvailable ? 'Records stay on this device. Each mission has its own bests.' : 'Storage is unavailable. These records last only until this page closes.';
    recap.append(personal, storageNote);
    recap.hidden = false;
  }

  function endMission(result) {
    gameState = 'ended';
    clearInputs();
    clearTimeout(messageTimer);
    $('#game-message').classList.remove('visible');
    const comparison = recordRun(result);
    if (result.won && currentMission === progress.cleared + 1) {
      progress.cleared = currentMission;
      renderPreviews();
    }
    saveProgress();
    playTone(result.won || comparison.records.length ? 'win' : 'lose');
    $('#game-screen').classList.add('showing-recap');
    $('#game-back').setAttribute('aria-label', 'Back to missions');
    $('#pause-button').disabled = true;
    renderRecap(result, comparison);
    const finalVictory = result.won && currentMission === 20;
    const actions = [];
    if (result.won && currentMission < 20) actions.push({ label: 'Next mission', action: () => startMission(currentMission + 1) });
    else actions.push({ label: finalVictory ? 'Play it again' : 'Try again', action: () => startMission(currentMission) });
    if (result.won && currentMission < 20) actions.push({ label: 'Replay this mission', action: () => startMission(currentMission), secondary: true });
    actions.push({ label: 'Back to missions', action: () => leaveGame(true), secondary: true });
    setOverlay({
      symbol: result.won ? 'flag' : 'heart',
      eyebrow: finalVictory ? '20 / 20 MISSIONS CLEARED' : `MISSION ${String(currentMission).padStart(2, '0')} · RUN RECAP`,
      title: finalVictory ? 'A very unlikely hero.' : result.won ? 'A little safer now.' : 'Not this time.',
      description: finalVictory ? 'You cleared the whole town, including its toughest captain.' : result.won ? 'Assignment complete. Here’s how your run went.' : 'Your run is over, but your progress is worth a look.',
      actions
    });
  }

  function leaveGame(showMissions) {
    clearInputs();
    if (game) game.destroy();
    game = null;
    gameState = 'closed';
    $('#game-screen').hidden = true;
    document.body.classList.remove('playing');
    $('#home').inert = false;
    $('.site-header').inert = false;
    $('.site-footer').inert = false;
    if (showMissions) openMissions();
    else $('.open-game').focus({ preventScroll: true });
  }

  $('#pause-button').addEventListener('click', pauseGame);
  $('#game-back').addEventListener('click', () => gameState === 'ended' ? leaveGame(true) : pauseGame());
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
  window.addEventListener('blur', pauseGame);

  function applyInputs() {
    const values = new Set([...heldPointers.values(), ...heldKeys]);
    for (const key of ['up', 'down', 'left', 'right', 'fire']) game?.setInput(key, gameState === 'playing' && values.has(key));
    $$('.direction').forEach((button) => button.classList.toggle('pressed', values.has(button.dataset.direction)));
    $('#fire-button').classList.toggle('pressed', values.has('fire'));
    if (values.has('fire') && gameState === 'playing') {
      if (!fireTimer) {
        playTone('shoot');
        fireTimer = setInterval(() => { if (gameState === 'playing') playTone('shoot'); }, 190);
      }
    } else {
      clearInterval(fireTimer);
      fireTimer = null;
    }
  }

  function clearInputs() {
    heldPointers.clear();
    heldKeys.clear();
    applyInputs();
  }

  function bindHold(button, action) {
    button.addEventListener('pointerdown', (event) => {
      if (gameState !== 'playing' || (event.pointerType === 'mouse' && event.button !== 0)) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      heldPointers.set(event.pointerId, action);
      applyInputs();
    });
    const release = (event) => {
      heldPointers.delete(event.pointerId);
      applyInputs();
    };
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
    button.addEventListener('contextmenu', (event) => event.preventDefault());
  }
  $$('.direction').forEach((button) => {
    bindHold(button, button.dataset.direction);
    button.addEventListener('pointermove', (event) => {
      if (!heldPointers.has(event.pointerId)) return;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-direction]');
      heldPointers.set(event.pointerId, target ? target.dataset.direction : '');
      applyInputs();
    });
  });
  bindHold($('#fire-button'), 'fire');
  for (const ability of ['scan', 'dash']) {
    $(`#${ability}-button`).addEventListener('click', () => {
      if (gameState !== 'playing') return;
      game.ability(ability);
      playTone(ability);
    });
  }

  const keyActions = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right', ' ': 'fire' };
  window.addEventListener('keydown', (event) => {
    if (gameState === 'closed') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (gameState === 'playing') pauseGame();
      else if (gameState === 'paused') resumeGame();
      return;
    }
    const key = keyActions[event.key];
    if (key && gameState === 'playing') {
      event.preventDefault();
      heldKeys.add(key);
      applyInputs();
    }
  });
  window.addEventListener('keyup', (event) => {
    const key = keyActions[event.key];
    if (key) { heldKeys.delete(key); applyInputs(); }
  });
  $('#game-screen').addEventListener('contextmenu', (event) => event.preventDefault());
  renderPreviews();
})();
