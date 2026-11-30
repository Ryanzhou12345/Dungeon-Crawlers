(function (global) {
  'use strict';

  const WIDTH = 440;
  const HEIGHT = 480;
  const FIELD = { left: 19, right: 421, top: 78, bottom: 450 };
  const STEP = 1 / 60;
  const TAU = Math.PI * 2;
  const INPUTS = ['up', 'down', 'left', 'right', 'fire'];
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const noop = function () {};

  // Swept collision tests return the FIRST intersection along a segment.
  function segmentRect(x, y, dx, dy, rect, padding) {
    const lows = [rect.x - padding, rect.y - padding];
    const highs = [rect.x + rect.w + padding, rect.y + rect.h + padding];
    const starts = [x, y];
    const deltas = [dx, dy];
    let enter = 0;
    let exit = 1;
    for (let axis = 0; axis < 2; axis += 1) {
      if (Math.abs(deltas[axis]) < 0.00001) {
        if (starts[axis] < lows[axis] || starts[axis] > highs[axis]) return null;
      } else {
        let a = (lows[axis] - starts[axis]) / deltas[axis];
        let b = (highs[axis] - starts[axis]) / deltas[axis];
        if (a > b) [a, b] = [b, a];
        enter = Math.max(enter, a);
        exit = Math.min(exit, b);
        if (enter > exit) return null;
      }
    }
    return enter;
  }

  function segmentCircle(x, y, dx, dy, target, radius) {
    const ox = x - target.x;
    const oy = y - target.y;
    const c = ox * ox + oy * oy - radius * radius;
    if (c <= 0) return 0;
    const a = dx * dx + dy * dy;
    if (a < 0.000001) return null;
    const b = ox * dx + oy * dy;
    const discriminant = b * b - a * c;
    if (discriminant < 0) return null;
    const t = (-b - Math.sqrt(discriminant)) / a;
    return t >= 0 && t <= 1 ? t : null;
  }

  class UndercoverGame {
    constructor(canvas, options = {}) {
      if (!canvas || typeof canvas.getContext !== 'function') {
        throw new TypeError('UndercoverGame requires a canvas element.');
      }
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      if (!this.ctx) throw new Error('A 2D canvas context is required.');
      options = options || {};
      this._callbacks = {
        onUpdate: typeof options.onUpdate === 'function' ? options.onUpdate : noop,
        onEnd: typeof options.onEnd === 'function' ? options.onEnd : noop,
        onMessage: typeof options.onMessage === 'function' ? options.onMessage : noop
      };
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      this.ctx.imageSmoothingEnabled = false;
      this._raf = null;
      this._tick = this._tick.bind(this);
      this._phase = 'idle';
      this._paused = false;
      this._runId = 0;
      this._input = Object.create(null);
      // These four small footprints are the only solid scenery. Roads stay open.
      this._obstacles = [
        { x: 83, y: 164, w: 27, h: 23, type: 'crate' },
        { x: 330, y: 164, w: 27, h: 23, type: 'planter' },
        { x: 83, y: 350, w: 27, h: 23, type: 'planter' },
        { x: 330, y: 350, w: 27, h: 23, type: 'crate' }
      ];
      const doc = canvas.ownerDocument || global.document;
      this._terrain = doc.createElement('canvas');
      this._terrain.width = WIDTH;
      this._terrain.height = HEIGHT;
      this._paintTerrain();
      this._buildNavigation();
      this._reset(1);
      this._render();
    }

    start(missionNumber = 1) {
      if (this._phase === 'destroyed') return false;
      this._cancelFrame();
      this._runId += 1;
      const number = Number(missionNumber);
      const mission = clamp(Number.isFinite(number) ? Math.floor(number) : 1, 1, 20);
      this.canvas.width = WIDTH;
      this.canvas.height = HEIGHT;
      this.ctx.imageSmoothingEnabled = false;
      this._reset(mission);
      this._phase = 'playing';
      this._paused = false;
      this._spawnWave();
      this._render();
      this._schedule();
      this._emitUpdate();
      this._message(mission === 1
        ? 'Hold fire to aim automatically. Find the green impostors!'
        : mission === 20
          ? 'Final stand. Keep moving, use cover, and save your dash.'
          : 'Green disguises hide trouble. Scan to reveal and stun.');
      return true;
    }

    pause() {
      if (this._phase !== 'playing' || this._paused) return false;
      this._paused = true;
      this._clearInput();
      this._cancelFrame();
      this._lastTime = null;
      return true;
    }

    resume() {
      if (this._phase !== 'playing' || !this._paused) return false;
      this._paused = false;
      this._lastTime = null;
      this._schedule();
      return true;
    }

    destroy() {
      if (this._phase === 'destroyed') return;
      this._phase = 'destroyed';
      this._runId += 1;
      this._cancelFrame();
      this._clearInput();
      this._callbacks = { onUpdate: noop, onEnd: noop, onMessage: noop };
      this._enemies.length = 0;
      this._bullets.length = 0;
      this._particles.length = 0;
      this._pickups.length = 0;
      this._trails.length = 0;
      this._rings.length = 0;
      this._terrain = null;
      this._highlightCanvas = null;
    }

    setInput(key, pressed) {
      if (!INPUTS.includes(key)) return false;
      this._input[key] = Boolean(pressed) && this._phase === 'playing' && !this._paused;
      return true;
    }

    ability(name) {
      if (this._phase !== 'playing' || this._paused) return false;
      if (name === 'scan' && this._scanCooldown <= 0) {
        this._scanCooldown = 6;
        this._runStats.scans += 1;
        const hidden = this._enemies.filter(enemy => enemy.hp > 0 && !enemy.revealed).length;
        if (hidden > 0) this._considerHighlight(10 + hidden, 'Their cover was blown.', `Your scan revealed ${hidden} hidden monster${hidden === 1 ? '' : 's'}.`);
        for (const enemy of this._enemies) {
          this._reveal(enemy);
          enemy.stun = Math.max(enemy.stun, 1.65);
        }
        this._rings.push({ x: this._player.x, y: this._player.y, life: 1.05, max: 1.05, scan: true });
        this._message('Scan pulse! All visible impostors revealed and stunned.');
        return true;
      }
      if (name === 'dash' && this._dashCooldown <= 0) {
        this._runStats.dashes += 1;
        const direction = this._inputDirection();
        const player = this._player;
        player.dashX = direction.x || direction.y ? direction.x : player.moveX;
        player.dashY = direction.x || direction.y ? direction.y : player.moveY;
        player.dash = 0.24;
        player.invulnerable = Math.max(player.invulnerable, 0.34);
        this._dashCooldown = 3;
        this._trailTimer = 0;
        this._burst(player.x, player.y, '#a7eef0', 8);
        return true;
      }
      return false;
    }

    _reset(mission) {
      this._mission = mission;
      this._seed = (Date.now() ^ (mission * 982451653)) >>> 0;
      this._total = 4 + Math.floor((mission - 1) * 1.7)
        + (mission >= 10 ? Math.floor((mission - 9) * 0.65) : 0)
        + (mission === 20 ? 17 : 0);
      this._waveSize = mission === 20 ? 14 : Math.min(12, 4 + Math.floor((mission - 1) * 0.45));
      this._kills = 0;
      this._spawned = 0;
      this._wave = 0;
      this._waveDelay = -1;
      this._elapsed = 0;
      this._scanCooldown = 0;
      this._dashCooldown = 0;
      this._runStats = { shots: 0, hits: 0, damageTaken: 0, healthRestored: 0, scans: 0, dashes: 0, bestStreak: 0 };
      this._recentKills = [];
      this._highlightCanvas = this.canvas.ownerDocument.createElement('canvas');
      this._highlightCanvas.width = WIDTH;
      this._highlightCanvas.height = HEIGHT;
      this._highlight = { rank: 0, title: 'You entered the town.', detail: 'Every run starts with a first step.', elapsed: 0 };
      this._highlightPending = true;
      this._shotTimer = 0;
      this._trailTimer = 0;
      this._updateTimer = 0;
      this._navigationTimer = 0;
      this._supplyTimer = 12;
      this._accumulator = 0;
      this._lastTime = null;
      this._shake = 0;
      this._firstReveal = false;
      this._enemies = [];
      this._bullets = [];
      this._particles = [];
      this._rings = [];
      this._trails = [];
      this._pickups = [{ x: 220, y: 201, life: Infinity, phase: 0 }];
      this._player = {
        x: 220, y: 304, r: 10, health: 100, vx: 0, vy: 0,
        moveX: 0, moveY: -1, aim: -Math.PI / 2, walk: 0,
        dash: 0, dashX: 0, dashY: -1, invulnerable: 0, flash: 0, muzzle: 0
      };
      this._clearInput();
      this._refreshNavigation();
    }

    _random() {
      this._seed = (Math.imul(this._seed, 1664525) + 1013904223) >>> 0;
      return this._seed / 4294967296;
    }

    _clearInput() {
      for (const key of INPUTS) this._input[key] = false;
    }

    _inputDirection() {
      let x = Number(this._input.right) - Number(this._input.left);
      let y = Number(this._input.down) - Number(this._input.up);
      const length = Math.hypot(x, y);
      if (length) { x /= length; y /= length; }
      return { x, y };
    }

    _schedule() {
      if (this._raf === null && this._phase === 'playing' && !this._paused) {
        this._raf = global.requestAnimationFrame(this._tick);
      }
    }

    _cancelFrame() {
      if (this._raf !== null) global.cancelAnimationFrame(this._raf);
      this._raf = null;
    }

    _tick(timestamp) {
      this._raf = null;
      if (this._phase !== 'playing' || this._paused) return;
      const run = this._runId;
      // Schedule first: callbacks may safely pause, restart, or destroy the engine.
      this._schedule();
      if (this._lastTime === null) this._lastTime = timestamp;
      const delta = clamp((timestamp - this._lastTime) / 1000, 0, 0.12);
      this._lastTime = timestamp;
      this._accumulator += delta;
      while (this._accumulator + 0.000001 >= STEP) {
        this._accumulator -= STEP;
        this._step(STEP);
        if (run !== this._runId || this._phase !== 'playing' || this._paused) break;
      }
      if (run !== this._runId || this._phase === 'destroyed') return;
      this._render();
      if (this._phase === 'playing' && this._updateTimer >= 0.1) {
        this._updateTimer %= 0.1;
        this._emitUpdate();
      }
    }

    _step(dt) {
      this._elapsed += dt;
      this._updateTimer += dt;
      this._scanCooldown = Math.max(0, this._scanCooldown - dt);
      this._dashCooldown = Math.max(0, this._dashCooldown - dt);
      this._shake = Math.max(0, this._shake - dt * 15);
      const player = this._player;
      player.invulnerable = Math.max(0, player.invulnerable - dt);
      player.flash = Math.max(0, player.flash - dt);
      player.muzzle = Math.max(0, player.muzzle - dt);
      const direction = this._inputDirection();
      if (direction.x || direction.y) {
        player.moveX = direction.x;
        player.moveY = direction.y;
      }
      const dashing = player.dash > 0;
      const vx = dashing ? player.dashX * 535 : direction.x * 146;
      const vy = dashing ? player.dashY * 535 : direction.y * 146;
      const oldX = player.x;
      const oldY = player.y;
      this._move(player, vx * dt, vy * dt);
      player.vx = (player.x - oldX) / dt;
      player.vy = (player.y - oldY) / dt;
      player.walk += Math.hypot(player.vx, player.vy) * dt * 0.09;
      player.dash = Math.max(0, player.dash - dt);
      if (dashing) {
        this._trailTimer -= dt;
        if (this._trailTimer <= 0) {
          this._trails.push({ x: player.x, y: player.y, life: 0.24, max: 0.24 });
          this._trailTimer = 0.035;
        }
      }

      this._navigationTimer -= dt;
      if (this._navigationTimer <= 0) {
        this._refreshNavigation();
        this._navigationTimer = 0.24;
      }
      for (const enemy of this._enemies) this._updateEnemy(enemy, dt);
      if (player.health <= 0) { this._finish(false); return; }

      this._shotTimer = Math.max(0, this._shotTimer - dt);
      const target = this._nearestTarget();
      if (target) {
        const aim = this._intercept(player, target, 405);
        player.aim = Math.atan2(aim.y - player.y, aim.x - player.x);
      } else if (direction.x || direction.y) {
        player.aim = Math.atan2(direction.y, direction.x);
      }
      if (this._input.fire && this._shotTimer <= 0) {
        this._firePlayer();
        this._shotTimer = 0.19;
      }
      this._updateBullets(dt);
      if (player.health <= 0) { this._finish(false); return; }
      if (this._kills >= this._total) { this._finish(true); return; }
      this._enemies = this._enemies.filter(enemy => enemy.hp > 0);

      if (!this._enemies.length && this._spawned < this._total) {
        if (this._waveDelay < 0) {
          this._waveDelay = 1.5;
          // No offscreen leftover shots ambush the player between waves.
          this._bullets = this._bullets.filter(bullet => bullet.friendly);
          this._dropPickup(220, 266, true);
          this._message('Street cleared. Catch your breath — more impostors incoming!');
        }
        this._waveDelay -= dt;
        if (this._waveDelay <= 0) this._spawnWave();
      }
      this._updatePickups(dt);
      this._updateEffects(dt);
    }

    _spawnWave() {
      this._wave += 1;
      this._waveDelay = -1;
      const count = Math.min(this._waveSize, this._total - this._spawned);
      const anchors = [
        [53, 107], [387, 107], [53, 415], [387, 415],
        [163, 102], [277, 102], [45, 254], [395, 254],
        [157, 430], [283, 430], [47, 320], [393, 206]
      ];
      for (let i = 0; i < count; i += 1) {
        const serial = this._spawned++;
        const boss = (this._mission === 10 || this._mission === 15 || this._mission === 20)
          && serial === this._total - 1;
        const shooter = !boss && this._mission >= 4
          && serial % (this._mission >= 15 ? 2 : this._mission >= 8 ? 3 : 4) === 0;
        let best = null;
        let bestScore = -Infinity;
        for (let j = 0; j < anchors.length; j += 1) {
          const anchor = anchors[(j + i * 3 + this._wave) % anchors.length];
          const candidate = { x: anchor[0] + (this._random() - 0.5) * 12, y: anchor[1] + (this._random() - 0.5) * 10 };
          const fromPlayer = distance(candidate, this._player);
          const spacing = this._enemies.reduce((minimum, enemy) => Math.min(minimum, distance(candidate, enemy)), 150);
          const score = Math.min(fromPlayer, 180) + Math.min(spacing, 90) * 1.5;
          if (score > bestScore && this._free(candidate.x, candidate.y, boss ? 17 : 10)) {
            best = candidate;
            bestScore = score;
          }
        }
        const position = best || { x: 220, y: 104 };
        const hp = boss ? (this._mission === 20 ? 1600 : 220 + this._mission * 13)
          : 28 + this._mission * 3 + (shooter ? 5 : 0) + (this._mission === 20 ? 25 : 0);
        this._enemies.push({
          x: position.x, y: position.y, r: boss ? 17 : 10,
          vx: 0, vy: 0, hp, maxHp: hp, boss, shooter,
          revealed: boss, stun: 0, flash: 0, spawn: 0.95,
          speed: (boss ? 69 : 30 + this._mission * 3.6 + this._random() * 9) + (this._mission === 20 ? 20 : 0),
          shot: 1 + this._random() * 1.1, windup: 0, shotAngle: 0,
          volley: 0, walk: this._random() * TAU, side: serial % 2 ? 1 : -1
        });
      }
      this._navigationTimer = 0;
      if (this._enemies.some(enemy => enemy.boss)) {
        this._message('A captain appeared! Dash through shots; scan interrupts attacks.');
      }
    }

    _updateEnemy(enemy, dt) {
      if (enemy.hp <= 0) return;
      enemy.flash = Math.max(0, enemy.flash - dt);
      enemy.stun = Math.max(0, enemy.stun - dt);
      enemy.spawn = Math.max(0, enemy.spawn - dt);
      enemy.vx = 0;
      enemy.vy = 0;
      if (enemy.spawn > 0 || enemy.stun > 0) {
        // Scanning cancels a telegraphed shot, not merely its animation.
        if (enemy.stun > 0) enemy.windup = 0;
        return;
      }
      const player = this._player;
      const gap = distance(enemy, player);
      if (!enemy.revealed && gap < (enemy.shooter ? 180 : 108)) this._reveal(enemy);
      const visible = this._wallTime(enemy.x, enemy.y, player.x - enemy.x, player.y - enemy.y, 2) === null;
      let goal = player;
      if (!this._canReachPlayer(enemy.x, enemy.y, enemy.r)) {
        let bestCost = Infinity;
        for (let i = 0; i < this._nodes.length; i += 1) {
          const node = this._nodes[i];
          const leg = distance(enemy, node);
          // Advance past a reached corner instead of choosing that same node forever.
          if (leg < 2.5) continue;
          const cost = leg + this._nodeCosts[i];
          if (cost < bestCost && this._wallTime(enemy.x, enemy.y, node.x - enemy.x, node.y - enemy.y, enemy.r + 1) === null) {
            goal = node;
            bestCost = cost;
          }
        }
      }
      let mx = goal.x - enemy.x;
      let my = goal.y - enemy.y;
      let length = Math.hypot(mx, my) || 1;
      mx /= length;
      my /= length;
      if (enemy.shooter && enemy.revealed && visible && gap < 188) {
        const retreat = gap < 119 ? -0.68 : 0.12;
        const tx = mx;
        mx = mx * retreat - my * 0.5 * enemy.side;
        my = my * retreat + tx * 0.5 * enemy.side;
      }
      // Gentle separation keeps a crowd readable without pushing anyone through cover.
      for (const other of this._enemies) {
        if (other === enemy || other.hp <= 0 || other.spawn > 0) continue;
        const separation = distance(enemy, other);
        if (separation > 0.01 && separation < enemy.r + other.r + 6) {
          mx += (enemy.x - other.x) / separation * 0.7;
          my += (enemy.y - other.y) / separation * 0.7;
        }
      }
      length = Math.max(1, Math.hypot(mx, my));
      const speed = enemy.speed * (enemy.revealed ? 1 : 0.56) * (enemy.windup > 0 ? 0.35 : 1);
      const oldX = enemy.x;
      const oldY = enemy.y;
      this._move(enemy, mx / length * speed * dt, my / length * speed * dt);
      enemy.vx = (enemy.x - oldX) / dt;
      enemy.vy = (enemy.y - oldY) / dt;
      enemy.walk += Math.hypot(enemy.vx, enemy.vy) * dt * 0.11;
      if (enemy.revealed && (enemy.shooter || enemy.boss)) {
        if (enemy.windup > 0) {
          enemy.windup = Math.max(0, enemy.windup - dt);
          if (enemy.windup === 0) this._fireEnemy(enemy);
        } else {
          enemy.shot -= dt;
          if (enemy.shot <= 0 && visible && gap < 360) {
            const aim = this._intercept(enemy, player, 135 + this._mission * 3);
            enemy.shotAngle = Math.atan2(aim.y - enemy.y, aim.x - enemy.x);
            enemy.windup = enemy.boss ? 0.56 : 0.44;
            enemy.shot = enemy.boss ? 1.35 : Math.max(1.2, 2.65 - this._mission * 0.063) + this._random() * 0.45;
          }
        }
      }
      if (distance(enemy, player) < enemy.r + player.r + 1) {
        this._reveal(enemy);
        this._hurt(enemy.boss ? 24 : 8 + Math.floor(this._mission * 0.55), enemy.x, enemy.y);
      }
    }

    _reveal(enemy) {
      if (enemy.revealed) return;
      enemy.revealed = true;
      enemy.flash = 0.18;
      this._burst(enemy.x, enemy.y - 8, '#bbec77', 8);
      this._rings.push({ x: enemy.x, y: enemy.y, life: 0.34, max: 0.34, scan: false });
      if (!this._firstReveal) {
        this._firstReveal = true;
        this._message('Disguise broken! Yellow shots stop the monsters.');
      }
    }

    _nearestTarget() {
      let nearest = null;
      let best = Infinity;
      for (const enemy of this._enemies) {
        if (enemy.hp <= 0 || enemy.spawn > 0) continue;
        // Prefer the nearest hittable target rather than wasting shots on a crate.
        const blocked = this._wallTime(this._player.x, this._player.y,
          enemy.x - this._player.x, enemy.y - this._player.y, 3) !== null;
        const score = distance(this._player, enemy) + (blocked ? 1000 : 0);
        if (score < best) { nearest = enemy; best = score; }
      }
      return nearest;
    }

    _intercept(source, target, speed) {
      const x = target.x - source.x;
      const y = target.y - source.y;
      const vx = target.vx || 0;
      const vy = target.vy || 0;
      const a = vx * vx + vy * vy - speed * speed;
      const b = 2 * (x * vx + y * vy);
      const c = x * x + y * y;
      const disc = b * b - 4 * a * c;
      let time = Math.sqrt(c) / speed;
      if (disc >= 0 && Math.abs(a) > 0.0001) {
        const t1 = (-b - Math.sqrt(disc)) / (2 * a);
        const t2 = (-b + Math.sqrt(disc)) / (2 * a);
        const positive = [t1, t2].filter(t => t > 0);
        if (positive.length) time = Math.min(...positive);
      }
      time = clamp(time, 0, 0.5);
      const predicted = {
        x: clamp(target.x + vx * time, FIELD.left + target.r, FIELD.right - target.r),
        y: clamp(target.y + vy * time, FIELD.top + target.r, FIELD.bottom - target.r)
      };
      return this._wallTime(source.x, source.y, predicted.x - source.x, predicted.y - source.y, 3) === null
        ? predicted : target;
    }

    _firePlayer() {
      this._runStats.shots += 1;
      const player = this._player;
      const damage = 23 + Math.floor(this._mission / 5);
      // Start at the logical player center: close enemies cannot be skipped by a muzzle offset.
      this._bullets.push({
        x: player.x, y: player.y, vx: Math.cos(player.aim) * 405,
        vy: Math.sin(player.aim) * 405, r: 3, friendly: true, damage, life: 1.55
      });
      player.muzzle = 0.075;
    }

    _fireEnemy(enemy) {
      const speed = 128 + this._mission * 3.3;
      const angles = [enemy.shotAngle];
      if (enemy.boss) {
        angles.push(enemy.shotAngle - 0.25, enemy.shotAngle + 0.25);
        if (this._mission === 20 && enemy.volley % 2 === 0) {
          for (let i = 0; i < 8; i += 1) angles.push(i * TAU / 8 + enemy.volley * 0.19);
        }
      } else if (this._mission >= 16) {
        angles.push(enemy.shotAngle - 0.17, enemy.shotAngle + 0.17);
      }
      enemy.volley += 1;
      for (const angle of angles) {
        this._bullets.push({
          x: enemy.x, y: enemy.y, vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed, r: enemy.boss ? 4 : 3.5,
          friendly: false, damage: enemy.boss ? 17 : 7 + Math.floor(this._mission * 0.4), life: 3.5
        });
      }
      this._burst(enemy.x, enemy.y - 7, '#ffcf8a', 4);
    }

    _updateBullets(dt) {
      const survivors = [];
      for (const bullet of this._bullets) {
        bullet.life -= dt;
        if (bullet.life <= 0) continue;
        const dx = bullet.vx * dt;
        const dy = bullet.vy * dt;
        const wall = this._wallTime(bullet.x, bullet.y, dx, dy, bullet.r);
        let hitTime = wall === null ? Infinity : wall;
        let target = null;
        const targets = bullet.friendly ? this._enemies : [this._player];
        for (const actor of targets) {
          if (bullet.friendly && (actor.hp <= 0 || actor.spawn > 0)) continue;
          const t = segmentCircle(bullet.x, bullet.y, dx, dy, actor, actor.r + bullet.r);
          if (t !== null && t < hitTime) { hitTime = t; target = actor; }
        }
        if (hitTime !== Infinity) {
          const x = bullet.x + dx * hitTime;
          const y = bullet.y + dy * hitTime;
          this._burst(x, y, bullet.friendly ? '#fff0a0' : '#ffd1a0', 4);
          if (target && bullet.friendly) {
            this._runStats.hits += 1;
            this._reveal(target);
            target.hp = Math.max(0, target.hp - bullet.damage);
            target.flash = 0.12;
            target.stun = Math.max(target.stun, target.boss ? 0.025 : 0.085);
            if (target.hp === 0) this._kill(target);
          } else if (target) {
            this._hurt(bullet.damage, bullet.x - dx, bullet.y - dy);
          }
          continue;
        }
        bullet.x += dx;
        bullet.y += dy;
        if (bullet.x > 8 && bullet.x < WIDTH - 8 && bullet.y > 64 && bullet.y < HEIGHT - 15) survivors.push(bullet);
      }
      this._bullets = survivors;
    }

    _hurt(amount, sourceX, sourceY) {
      const player = this._player;
      if (player.invulnerable > 0 || player.health <= 0) return;
      this._runStats.damageTaken += Math.min(player.health, amount);
      player.health = Math.max(0, player.health - amount);
      player.invulnerable = 0.9;
      player.flash = 0.2;
      this._shake = 2.8;
      const dx = player.x - sourceX;
      const dy = player.y - sourceY;
      const length = Math.hypot(dx, dy) || 1;
      this._move(player, dx / length * 13, dy / length * 13);
      this._burst(player.x, player.y - 7, '#f8dfb0', 9);
    }

    _kill(enemy) {
      this._kills += 1;
      this._recentKills = this._recentKills.filter(time => this._elapsed - time <= 3);
      this._recentKills.push(this._elapsed);
      const streak = this._recentKills.length;
      this._runStats.bestStreak = Math.max(this._runStats.bestStreak, streak);
      if (enemy.boss) {
        this._considerHighlight(1000, 'You brought down the captain.', `The boss fell with ${Math.ceil(this._player.health)} health to spare.`);
      } else if (streak >= 2) {
        this._considerHighlight(100 + streak, `${streak} monsters in three seconds.`, 'Your quickest burst of monster clearing this run.');
      } else {
        this._considerHighlight(30, 'Your first monster went down.', `One less impostor, with ${Math.ceil(this._player.health)} health left.`);
      }
      this._burst(enemy.x, enemy.y - 7, '#aada70', enemy.boss ? 28 : 15);
      this._rings.push({ x: enemy.x, y: enemy.y, life: 0.3, max: 0.3, scan: false });
      if (enemy.boss || this._kills % 3 === 0 || this._random() < 0.12) {
        this._dropPickup(enemy.x, enemy.y, false);
      }
    }

    _dropPickup(x, y, guaranteed) {
      if (this._pickups.length >= 6 || (!guaranteed && this._pickups.length >= 4)) return;
      if (!this._free(x, y, 8)) { x = 220; y = 266; }
      if (this._pickups.some(pickup => Math.hypot(pickup.x - x, pickup.y - y) < 22)) return;
      this._pickups.push({ x, y, life: 24, phase: this._random() * TAU });
      this._burst(x, y, '#deff95', 7);
    }

    _updatePickups(dt) {
      this._supplyTimer -= dt;
      if (this._supplyTimer <= 0) {
        this._supplyTimer = 15;
        if (this._player.health < 78 && this._pickups.length < 3) {
          const spots = [{ x: 220, y: 200 }, { x: 145, y: 280 }, { x: 294, y: 300 }];
          const spot = spots[Math.floor(this._random() * spots.length)];
          this._dropPickup(spot.x, spot.y, true);
        }
      }
      this._pickups = this._pickups.filter(pickup => {
        pickup.life -= dt;
        if (pickup.life <= 0) return false;
        if (this._player.health < 100 && distance(pickup, this._player) < this._player.r + 12) {
          const healing = Math.min(25, 100 - this._player.health);
          const before = this._player.health;
          this._player.health += healing;
          this._runStats.healthRestored += healing;
          if (before <= 25) this._considerHighlight(80, 'You found health just in time.', `A pickup brought you from ${before} to ${this._player.health} health.`);
          this._burst(pickup.x, pickup.y - 8, '#c5ff82', 12);
          this._message('First aid found. +' + healing + ' health.');
          return false;
        }
        return true;
      });
    }

    _free(x, y, radius) {
      if (x < FIELD.left + radius || x > FIELD.right - radius
        || y < FIELD.top + radius || y > FIELD.bottom - radius) return false;
      return !this._obstacles.some(rect => {
        const dx = x - clamp(x, rect.x, rect.x + rect.w);
        const dy = y - clamp(y, rect.y, rect.y + rect.h);
        return dx * dx + dy * dy < radius * radius;
      });
    }

    _move(actor, dx, dy) {
      // Small substeps also keep a fast dash from tunneling through scenery.
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 4));
      for (let i = 0; i < steps; i += 1) {
        const x = clamp(actor.x + dx / steps, FIELD.left + actor.r, FIELD.right - actor.r);
        if (this._free(x, actor.y, actor.r)) actor.x = x;
        const y = clamp(actor.y + dy / steps, FIELD.top + actor.r, FIELD.bottom - actor.r);
        if (this._free(actor.x, y, actor.r)) actor.y = y;
      }
    }

    _canReachPlayer(x, y, radius) {
      return this._wallTime(x, y, this._player.x - x, this._player.y - y, radius + 1) === null;
    }

    _wallTime(x, y, dx, dy, radius) {
      let first = null;
      for (const rect of this._obstacles) {
        const t = segmentRect(x, y, dx, dy, rect, radius);
        if (t !== null && (first === null || t < first)) first = t;
      }
      return first;
    }

    _buildNavigation() {
      // A tiny visibility graph lets even the boss walk around solid decorations.
      this._nodes = [];
      for (const rect of this._obstacles) {
        for (const x of [rect.x - 21, rect.x + rect.w + 21]) {
          for (const y of [rect.y - 21, rect.y + rect.h + 21]) this._nodes.push({ x, y });
        }
      }
      this._edges = this._nodes.map((node, i) => this._nodes.map((other, j) => {
        return i !== j && this._wallTime(node.x, node.y, other.x - node.x, other.y - node.y, 19) === null
          ? distance(node, other) : Infinity;
      }));
    }

    _refreshNavigation() {
      const player = this._player;
      this._nodeCosts = this._nodes.map(node => {
        return this._wallTime(node.x, node.y, player.x - node.x, player.y - node.y, 19) === null
          ? distance(node, player) : Infinity;
      });
      const visited = new Set();
      for (let n = 0; n < this._nodes.length; n += 1) {
        let index = -1;
        let cost = Infinity;
        for (let i = 0; i < this._nodes.length; i += 1) {
          if (!visited.has(i) && this._nodeCosts[i] < cost) { index = i; cost = this._nodeCosts[i]; }
        }
        if (index < 0) break;
        visited.add(index);
        for (let i = 0; i < this._nodes.length; i += 1) {
          this._nodeCosts[i] = Math.min(this._nodeCosts[i], cost + this._edges[index][i]);
        }
      }
    }

    _burst(x, y, color, count) {
      for (let i = 0; i < count && this._particles.length < 230; i += 1) {
        const angle = this._random() * TAU;
        const speed = 15 + this._random() * 65;
        const life = 0.2 + this._random() * 0.3;
        this._particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 13, life, max: life, color, size: this._random() < 0.65 ? 2 : 3 });
      }
    }

    _updateEffects(dt) {
      for (const particle of this._particles) {
        particle.life -= dt;
        particle.x += particle.vx * dt;
        particle.y += particle.vy * dt;
        particle.vy += 50 * dt;
      }
      this._particles = this._particles.filter(particle => particle.life > 0);
      for (const ring of this._rings) ring.life -= dt;
      this._rings = this._rings.filter(ring => ring.life > 0);
      for (const trail of this._trails) trail.life -= dt;
      this._trails = this._trails.filter(trail => trail.life > 0);
    }

    _snapshot() {
      return {
        health: clamp(this._player.health, 0, 100), kills: this._kills, total: this._total,
        scanCooldown: Math.ceil(this._scanCooldown * 10) / 10,
        dashCooldown: Math.ceil(this._dashCooldown * 10) / 10,
        elapsed: Math.round(this._elapsed * 100) / 100
      };
    }

    _emitUpdate() { this._call('onUpdate', this._snapshot()); }
    _message(message) { this._call('onMessage', message); }

    _call(name, value) {
      try { this._callbacks[name](value); }
      catch (error) {
        // A host UI callback must not strand an active animation loop.
        if (global.console) global.console.error('UndercoverGame ' + name + ' callback:', error);
      }
    }

    _considerHighlight(rank, title, detail) {
      if (rank <= this._highlight.rank) return;
      this._highlight = { rank, title, detail, elapsed: this._elapsed };
      this._highlightPending = true;
    }

    _finish(won) {
      if (this._phase !== 'playing') return;
      this._phase = 'ended';
      this._cancelFrame();
      this._clearInput();
      if (won) {
        if (this._runStats.damageTaken === 0) {
          this._considerHighlight(200, 'You cleared it without a scratch.', 'Not a single hit taken from start to finish.');
        }
        this._enemies = [];
        this._bullets = [];
        this._burst(this._player.x, this._player.y - 18, '#ffe294', 28);
      }
      this._render();
      const snapshot = this._snapshot();
      const result = {
        won, health: snapshot.health, kills: snapshot.kills, total: snapshot.total, elapsed: snapshot.elapsed,
        stats: { ...this._runStats },
        highlight: {
          title: this._highlight.title, detail: this._highlight.detail, elapsed: this._highlight.elapsed,
          image: this._highlightCanvas.toDataURL('image/webp', 0.85)
        }
      };
      this._emitUpdate();
      this._call('onEnd', result);
    }

    _paintTerrain() {
      const ctx = this._terrain.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      let seed = 8317;
      const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      const rect = (color, x, y, w, h) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
      rect('#d5b77e', 0, 0, WIDTH, HEIGHT);
      const tiles = ['#e7cc99', '#e3c591', '#ead1a2', '#e5c996', '#e0c18b'];
      for (let y = 61; y < 467; y += 24) {
        for (let x = -12; x < WIDTH; x += 24) {
          rect('#cbb184', x, y, 24, 24);
          rect(tiles[Math.floor(random() * tiles.length)], x + 1, y + 1, 23, 23);
          rect('rgba(255,246,211,0.28)', x + 2, y + 2, 21, 1);
          if (random() < 0.24) rect('#d6b984', x + 5, y + 17, 3, 1);
        }
      }
      // Cream cross-streets frame a generous, obstacle-free central plaza.
      for (let y = 65; y < 465; y += 18) {
        rect('#f0dcaf', 198, y, 20, 17);
        rect('#eddaac', 220, y, 20, 17);
      }
      for (let x = 25; x < 419; x += 20) {
        rect('#eed9aa', x, 245, 19, 18);
        rect('#f0dcaf', x, 265, 19, 18);
      }
      ctx.strokeStyle = 'rgba(183,147,91,0.28)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(220, 265, 53, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.arc(220, 265, 48, 0, TAU); ctx.stroke();
      ctx.save(); ctx.translate(220, 265); ctx.rotate(Math.PI / 4);
      rect('rgba(196,160,99,0.18)', -13, -13, 26, 26);
      rect('rgba(251,231,185,0.6)', -8, -8, 16, 16); ctx.restore();
      for (let x = 16; x < 428; x += 16) {
        rect('#c1ac87', x, 64, 15, 9);
        rect('#f2dfb7', x, 65, 15, 3);
        rect('#bfa784', x, 454, 15, 10);
        rect('#ecd5a7', x, 455, 15, 3);
      }
      rect('#809654', 0, 67, 17, 390);
      rect('#829451', 424, 67, 16, 390);
      rect('#a7ac66', 0, 464, WIDTH, 16);
      for (let i = 0; i < 300; i += 1) {
        const bottom = i > 230;
        const x = bottom ? Math.floor(random() * WIDTH) : Math.floor(random() * 15) + (i % 2 ? 425 : 0);
        const y = bottom ? 465 + Math.floor(random() * 15) : 71 + Math.floor(random() * 380);
        rect(i % 3 ? '#b2bb75' : '#607d46', x, y, 2, 4);
        if (i % 23 === 0) { rect('#ffe2a0', x - 1, y, 4, 2); rect('#e9a56d', x, y - 1, 2, 4); }
      }
      const building = (x, width, roof, wall) => {
        rect('rgba(100,74,49,0.17)', x + 5, 14, width + 3, 49);
        rect('#b89b71', x, 12, width, 43);
        rect(wall, x + 3, 14, width - 6, 38);
        rect('#b59264', x + 8, 49, width - 16, 4);
        rect('#876346', x + width / 2 - 9, 29, 18, 24);
        rect('#526d68', x + width / 2 - 6, 31, 12, 20);
        rect('#eac98c', x + width / 2 + 3, 42, 2, 2);
        for (const wx of [x + 12, x + width - 27]) {
          rect('#c29b64', wx - 2, 28, 17, 18);
          rect('#779396', wx, 29, 13, 13);
          rect('#b5d6c8', wx + 2, 30, 4, 6);
          rect('#f4e0b0', wx + 6, 29, 2, 14);
          rect('#f4e0b0', wx, 35, 13, 2);
          rect('#bc7750', wx - 2, 44, 17, 3);
        }
        rect('#9e553b', x - 5, 18, width + 10, 7);
        rect(roof, x - 4, 0, width + 8, 20);
        for (let ry = 3; ry < 21; ry += 6) {
          rect('#af6543', x - 4, ry + 4, width + 8, 2);
          for (let rx = x - 2 + (ry % 2) * 4; rx < x + width + 4; rx += 12) {
            rect('#f0aa68', rx, ry, 8, 1);
            rect('#b96943', rx + 9, ry, 1, 5);
          }
        }
      };
      building(30, 105, '#da8750', '#f3dfae');
      building(166, 108, '#cf7348', '#e6ce99');
      building(306, 105, '#e09858', '#f0ddae');
      // Boundary trees are decorative and outside the walkable area.
      const tree = (x, y, size) => {
        ctx.fillStyle = 'rgba(77,83,47,0.17)';
        ctx.beginPath(); ctx.ellipse(x + 5, y + 5, size * 0.8, 8, 0, 0, TAU); ctx.fill();
        rect('#8c7347', x - 3, y - 13, 6, 20);
        rect('#b39159', x - 1, y - 12, 2, 18);
        rect('#496e48', x - size + 4, y - size * 2 + 6, size * 2 - 8, size * 1.5);
        rect('#5d834d', x - size, y - size * 2 + 12, size * 2, size);
        rect('#749550', x - size + 3, y - size * 2, size * 2 - 6, size);
        rect('#8fa95c', x - size + 7, y - size * 2 + 3, size - 1, 5);
        rect('#aec273', x - 6, y - size * 2 + 3, 7, 3);
        rect('#668a4b', x + 2, y - size + 2, size - 3, 5);
      };
      tree(4, 139, 19); tree(437, 150, 20);
      tree(3, 333, 17); tree(440, 332, 18);
      tree(28, 493, 22); tree(406, 495, 24);
      for (const x of [151, 288]) {
        rect('#8d8060', x, 49, 3, 17);
        rect('#ab9670', x - 3, 64, 9, 3);
        rect('#685f4e', x - 4, 43, 11, 9);
        rect('#ffe5a1', x - 2, 44, 7, 6);
        rect('#72634d', x - 5, 41, 13, 3);
      }
      const glow = ctx.createRadialGradient(213, 227, 65, 220, 255, 340);
      glow.addColorStop(0, 'rgba(255,244,205,0.07)');
      glow.addColorStop(1, 'rgba(83,62,34,0.16)');
      ctx.fillStyle = glow; ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }

    _render() {
      if (!this._terrain) return;
      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#c8ad7c'; ctx.fillRect(0, 0, WIDTH, HEIGHT);
      if (this._shake > 0) ctx.translate(Math.sin(this._elapsed * 95) * this._shake, Math.cos(this._elapsed * 79) * this._shake * 0.6);
      ctx.drawImage(this._terrain, 0, 0);
      for (const trail of this._trails) {
        ctx.globalAlpha = trail.life / trail.max * 0.32;
        ctx.fillStyle = '#a1e8e9';
        ctx.fillRect(Math.round(trail.x) - 8, Math.round(trail.y) - 23, 16, 24);
        ctx.fillRect(Math.round(trail.x) - 6, Math.round(trail.y) - 28, 16, 6);
      }
      ctx.globalAlpha = 1;
      for (const pickup of this._pickups) this._drawPickup(ctx, pickup);
      for (const enemy of this._enemies) {
        if (enemy.hp <= 0 || enemy.spawn <= 0) continue;
        ctx.strokeStyle = 'rgba(107,146,69,0.55)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(enemy.x, enemy.y, 17 + enemy.spawn * 9, 8 + enemy.spawn * 4, 0, 0, TAU); ctx.stroke();
        ctx.fillStyle = 'rgba(202,231,131,0.12)'; ctx.fill();
      }
      const actors = this._obstacles.map(obstacle => ({ y: obstacle.y + obstacle.h, obstacle }));
      for (const enemy of this._enemies) if (enemy.hp > 0) actors.push({ y: enemy.y, enemy });
      actors.push({ y: this._player.y, player: true });
      actors.sort((a, b) => a.y - b.y);
      for (const actor of actors) {
        if (actor.obstacle) this._drawObstacle(ctx, actor.obstacle);
        else if (actor.enemy) this._drawEnemy(ctx, actor.enemy);
        else this._drawPlayer(ctx);
      }
      for (const bullet of this._bullets) {
        const angle = Math.atan2(bullet.vy, bullet.vx);
        ctx.save(); ctx.translate(Math.round(bullet.x), Math.round(bullet.y)); ctx.rotate(angle);
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = bullet.friendly ? '#fff2a5' : '#faab6e';
        ctx.fillRect(-13, -4, 19, 8);
        ctx.globalAlpha = 1;
        ctx.fillStyle = bullet.friendly ? '#ba883d' : '#9c593f';
        ctx.fillRect(-6, -3, 11, 6);
        ctx.fillStyle = bullet.friendly ? '#ffe276' : '#ee955e';
        ctx.fillRect(-7, -2, 11, 4);
        ctx.fillStyle = bullet.friendly ? '#fff6c2' : '#ffe2a3';
        ctx.fillRect(-1, -1, 5, 2); ctx.restore();
      }
      for (const ring of this._rings) {
        const progress = 1 - ring.life / ring.max;
        const radius = ring.scan ? 12 + progress * 580 : 8 + progress * 24;
        ctx.globalAlpha = ring.life / ring.max;
        ctx.strokeStyle = ring.scan ? '#a1f4d8' : '#c0e786';
        ctx.lineWidth = ring.scan ? 3 : 2;
        ctx.beginPath(); ctx.arc(ring.x, ring.y, radius, 0, TAU); ctx.stroke();
        if (ring.scan) {
          ctx.fillStyle = 'rgba(158,248,213,0.045)'; ctx.fill();
          ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(ring.x, ring.y, radius + 9, 0, TAU); ctx.stroke();
        }
      }
      for (const particle of this._particles) {
        ctx.globalAlpha = particle.life / particle.max;
        ctx.fillStyle = particle.color;
        ctx.fillRect(Math.round(particle.x), Math.round(particle.y), particle.size, particle.size);
      }
      ctx.globalAlpha = 1;
      if (this._phase === 'ended') {
        const won = this._player.health > 0;
        ctx.fillStyle = won ? 'rgba(244,227,168,0.12)' : 'rgba(70,62,60,0.26)';
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        if (won) {
          ctx.strokeStyle = '#fcf0b0'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.ellipse(this._player.x, this._player.y + 2, 24, 11, 0, 0, TAU); ctx.stroke();
        }
      }
      ctx.restore();
      if (this._highlightPending) {
        this._highlightCanvas.getContext('2d').drawImage(this.canvas, 0, 0);
        this._highlightPending = false;
      }
    }

    _shadow(ctx, x, y, width) {
      ctx.fillStyle = 'rgba(87,73,46,0.2)';
      ctx.beginPath(); ctx.ellipse(x + 2, y + 3, width, width * 0.4, 0, 0, TAU); ctx.fill();
    }

    _drawObstacle(ctx, obstacle) {
      const x = obstacle.x;
      const y = obstacle.y;
      const w = obstacle.w;
      const h = obstacle.h;
      const rect = (color, rx, ry, rw, rh) => { ctx.fillStyle = color; ctx.fillRect(rx, ry, rw, rh); };
      rect('rgba(103,77,43,0.2)', x + 3, y + 5, w + 4, h + 1);
      if (obstacle.type === 'crate') {
        rect('#86623c', x, y - 8, w, h + 8);
        rect('#b98950', x + 2, y - 6, w - 4, h + 3);
        rect('#d1a166', x + 3, y - 7, w - 6, 7);
        rect('#edc487', x + 3, y - 7, w - 6, 2);
        rect('#947042', x + 3, y + 2, w - 6, 2);
        rect('#947042', x + 3, y + 10, w - 6, 2);
        rect('#e0b275', x + 4, y - 2, 4, h);
        rect('#d6a568', x + w - 8, y - 2, 4, h);
        for (const ox of [5, w - 7]) for (const oy of [-1, h - 5]) rect('#74573a', x + ox, y + oy, 2, 2);
      } else {
        rect('#9e7952', x, y - 1, w, h + 1);
        rect('#c0996a', x + 2, y + 1, w - 4, h - 3);
        rect('#ddba87', x - 2, y - 5, w + 4, 7);
        rect('#6f7544', x + 2, y - 5, w - 4, 3);
        rect('#58804b', x + 1, y - 14, w - 2, 10);
        rect('#7e9c52', x + 4, y - 18, w - 8, 12);
        rect('#a1b468', x + 6, y - 18, 9, 4);
        rect('#f0c66e', x + 5, y - 11, 4, 4);
        rect('#e9a16c', x + 18, y - 15, 4, 4);
        rect('#eedbac', x + 10, y + 5, 8, 2);
      }
    }

    _drawPickup(ctx, pickup) {
      if (pickup.life < 3 && Math.floor(this._elapsed * 8) % 2) return;
      const x = Math.round(pickup.x);
      const y = Math.round(pickup.y - 4 + Math.sin(this._elapsed * 3.5 + pickup.phase) * 2);
      this._shadow(ctx, pickup.x, pickup.y, 9);
      ctx.fillStyle = 'rgba(181,237,111,0.2)';
      ctx.beginPath(); ctx.arc(x, y - 2, 15 + Math.sin(this._elapsed * 3) * 2, 0, TAU); ctx.fill();
      ctx.fillStyle = '#647d3b'; ctx.fillRect(x - 8, y - 10, 16, 17);
      ctx.fillStyle = '#f4edc6'; ctx.fillRect(x - 7, y - 9, 14, 14);
      ctx.fillStyle = '#fcf7df'; ctx.fillRect(x - 6, y - 9, 12, 3);
      ctx.fillStyle = '#729b37'; ctx.fillRect(x - 2, y - 7, 4, 10); ctx.fillRect(x - 5, y - 4, 10, 4);
      ctx.fillStyle = '#a9de57'; ctx.fillRect(x - 1, y - 7, 2, 9); ctx.fillRect(x - 5, y - 3, 10, 2);
    }

    _drawPlayer(ctx) {
      const player = this._player;
      const x = Math.round(player.x);
      const y = Math.round(player.y);
      this._shadow(ctx, x, y, 11);
      ctx.save(); ctx.translate(x, y);
      if (player.invulnerable > 0) {
        ctx.strokeStyle = player.dash > 0 ? '#b4f4ee' : 'rgba(215,248,233,0.65)';
        ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(0, -9, 15, 21, 0, 0, TAU); ctx.stroke();
        if (Math.floor(this._elapsed * 18) % 2 && player.dash <= 0) ctx.globalAlpha = 0.6;
      }
      const moving = Math.hypot(player.vx, player.vy) > 1;
      const foot = moving ? Math.round(Math.sin(player.walk) * 2) : 0;
      const rect = (color, rx, ry, w, h) => { ctx.fillStyle = color; ctx.fillRect(rx, ry, w, h); };
      rect('#344959', -7, -5 + foot, 5, 8); rect('#344959', 2, -5 - foot, 5, 8);
      rect('#283c46', -8, 1 + foot, 6, 3); rect('#283c46', 2, 1 - foot, 7, 3);
      rect('#c18b4e', -10, -18, 5, 12);
      rect('#2a5875', -8, -18, 16, 15);
      rect(player.flash > 0 ? '#e3f0d8' : '#448baa', -6, -18, 12, 12);
      rect('#78b9c7', -5, -17, 5, 7);
      rect('#ead7a4', -2, -16, 3, 9);
      rect('#d69659', -5, -20, 12, 4); rect('#efb46d', 4, -19, 4, 8);
      rect('#9f7957', -7, -28, 14, 10);
      rect('#efcf98', -6, -28, 13, 9);
      rect('#ffe1ab', -5, -26, 11, 3);
      const look = Math.cos(player.aim) > 0.15 ? 2 : Math.cos(player.aim) < -0.15 ? -2 : 0;
      rect('#38484c', -3 + look, -25, 3, 3); rect('#38484c', 3 + look, -25, 2, 3);
      rect('#c89b6d', 0, -20, 4, 1);
      rect('#28546f', -9, -32, 18, 7);
      rect('#3e88ad', -7, -34, 14, 7);
      rect('#6eb8cc', -5, -34, 9, 2);
      rect('#346b8c', -9, -28, 20, 3);
      rect('#e9cb81', -1, -32, 4, 3);
      // Gun and cream-colored hands point toward the auto-aim target.
      ctx.save(); ctx.rotate(player.aim);
      rect('#efce98', 6, -3, 6, 5);
      rect('#314b50', 10, -3, 11, 6);
      rect('#6c8580', 11, -3, 8, 2);
      rect('#d5b878', 19, -2, 3, 4);
      if (player.muzzle > 0) {
        rect('#ffdd70', 24, -4, 6, 8); rect('#fff4b6', 22, -2, 11, 4);
      }
      ctx.restore(); ctx.restore();
    }

    _drawEnemy(ctx, enemy) {
      const x = Math.round(enemy.x);
      const y = Math.round(enemy.y);
      const scale = enemy.boss ? 1.55 : 1;
      this._shadow(ctx, x, y, enemy.boss ? 18 : 10);
      ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
      if (enemy.spawn > 0) ctx.globalAlpha = 0.28 + (1 - enemy.spawn) * 0.45;
      const foot = enemy.stun > 0 || enemy.spawn > 0 ? 0 : Math.round(Math.sin(enemy.walk) * 2);
      const rect = (color, rx, ry, w, h) => { ctx.fillStyle = color; ctx.fillRect(rx, ry, w, h); };
      if (!enemy.revealed) {
        rect('#4b6250', -6, -5 + foot, 4, 8); rect('#4b6250', 2, -5 - foot, 4, 8);
        rect('#485243', -7, 1 + foot, 5, 3); rect('#485243', 2, 1 - foot, 6, 3);
        rect('#517946', -8, -19, 16, 16);
        rect('#7d9b58', -6, -18, 12, 12); rect('#adc079', -5, -17, 4, 9);
        rect('#d4d3a1', -1, -18, 3, 8); rect('#e8d8a8', -10, -11, 4, 6); rect('#e8d8a8', 6, -11, 4, 6);
        rect('#7f8056', -7, -29, 14, 11); rect('#e6d29f', -6, -27, 12, 9);
        rect('#75874e', -7, -29, 14, 5); rect('#465849', -3, -23, 2, 2); rect('#465849', 3, -23, 2, 2);
        rect('#a5b572', -8, -30, 16, 3); rect('#657c48', -9, -27, 18, 3);
        rect('#bddd8a', 4, -16, 2, 2);
      } else {
        const skin = enemy.flash > 0 ? '#e9f5b7' : enemy.boss ? '#83ad54' : '#9acb63';
        rect('#4c7042', -7, -7 + foot, 5, 10); rect('#4c7042', 2, -7 - foot, 5, 10);
        rect('#668f47', -9, 1 + foot, 7, 3); rect('#668f47', 2, 1 - foot, 8, 3);
        rect('#496f47', -9, -21, 18, 16);
        rect(skin, -7, -21, 14, 14);
        rect('#badc80', -4, -18, 8, 7);
        rect('#759a4e', -12, -18 + foot, 5, 11); rect('#759a4e', 7, -18 - foot, 5, 11);
        rect('#c6df88', -12, -9 + foot, 5, 3); rect('#c6df88', 7, -9 - foot, 5, 3);
        rect('#577943', -10, -29, 20, 11);
        rect(skin, -8, -30, 16, 12);
        rect('#b8dd83', -6, -31, 10, 4);
        rect('#729949', -11, -29, 4, 5); rect('#729949', 7, -29, 4, 5);
        rect('#d0dfa0', -10, -33, 3, 5); rect('#d0dfa0', 7, -33, 3, 5);
        rect('#314e39', -6, -25, 5, 4); rect('#314e39', 2, -25, 5, 4);
        rect('#fff1ba', -5, -25, 3, 2); rect('#fff1ba', 3, -25, 3, 2);
        rect('#47623d', -4, -19, 8, 3); rect('#e9e6b2', -3, -19, 2, 2); rect('#e9e6b2', 2, -19, 2, 2);
        if (enemy.shooter) {
          rect('#aa7449', -6, -16, 12, 7); rect('#edb06d', -4, -16, 8, 3);
          ctx.save(); ctx.rotate(enemy.windup > 0 ? enemy.shotAngle : Math.atan2(this._player.y - y, this._player.x - x));
          rect('#665945', 7, -4, 11, 7); rect('#df9c57', 12, -3, 7, 5);
          rect('#fce09a', 17, -2, 3, 3); ctx.restore();
        }
        if (enemy.boss) {
          rect('#425e48', -10, -18, 6, 9); rect('#425e48', 4, -18, 6, 9);
          rect('#b5904f', -7, -33, 14, 4);
          rect('#e7c877', -7, -37, 3, 5); rect('#e7c877', -1, -38, 3, 6); rect('#e7c877', 5, -37, 3, 5);
          rect('#edcb7a', -3, -16, 6, 6); rect('#78924d', -1, -14, 2, 2);
        }
      }
      if (enemy.stun > 0) {
        const turn = this._elapsed * 4;
        for (let i = 0; i < 3; i += 1) {
          const sx = Math.round(Math.cos(turn + i * TAU / 3) * 12);
          const sy = Math.round(-37 + Math.sin(turn + i * TAU / 3) * 4);
          rect('#dff7a4', sx - 2, sy, 5, 2); rect('#dff7a4', sx, sy - 2, 2, 6);
        }
      }
      if (enemy.hp < enemy.maxHp || enemy.boss) {
        rect('rgba(64,75,46,0.7)', -12, -43, 24, 3);
        rect(enemy.boss ? '#e7b26c' : '#b1db75', -11, -42, 22 * Math.max(0, enemy.hp / enemy.maxHp), 1);
      }
      ctx.restore();
      if (enemy.windup > 0 && enemy.stun <= 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(204,112,60,0.38)'; ctx.lineWidth = 1;
        ctx.setLineDash([4, 5]);
        ctx.beginPath(); ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(enemy.shotAngle) * 100, y + Math.sin(enemy.shotAngle) * 100); ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = '#ffe0a0'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y - 12, 17 + Math.sin(this._elapsed * 25) * 2, 0, TAU); ctx.stroke();
        ctx.restore();
      }
    }
  }

  global.UndercoverGame = UndercoverGame;
})(window);
