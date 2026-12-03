const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// Game Constants
const SCREEN_WIDTH = 800;
const SCREEN_HEIGHT = 600;
const PLAYER_SPEED = 5; // Reduced speed for better control
// Difficulty settings (60 ticks = 1 second)
//   spawnRate:       ticks between new shapes at the start
//   minSpawnRate:    the fastest it ever gets
//   rampPoints:      every this many points, shapes come 1 tick sooner
//   phase2SpawnRate: pace while the AI is advising. It's quicker, so the player can't comfortably
//                    check every shape and has to choose between checking and trusting the AI.
//   minFall/maxFall: falling speed range, in pixels per tick
//   randomColors:    if true, colours tell you nothing and you must go by shape alone
const DIFFICULTIES = {
    easy: {
        label: 'Easy',
        spawnRate: 100, minSpawnRate: 75, rampPoints: 20, phase2SpawnRate: 75,
        minFall: 0.75, maxFall: 1.75, randomColors: false
    },
    normal: {
        label: 'Normal',
        spawnRate: 60, minSpawnRate: 20, rampPoints: 50, phase2SpawnRate: 32,
        minFall: 1, maxFall: 3, randomColors: false
    },
    hard: {
        label: 'Hard',
        spawnRate: 60, minSpawnRate: 20, rampPoints: 50, phase2SpawnRate: 32,
        minFall: 1, maxFall: 3, randomColors: true
    }
};
let difficulty = 'easy';
let settings = DIFFICULTIES[difficulty];
const PHASE_3_SHAPES = 25; // Shapes the AI handles in level 3 before the game ends
const FIRE_COOLDOWN = 20; // Ticks between laser shots
const AIM_SPEED = 1.5 * Math.PI / 180; // How fast the laser swings: 1.5 degrees per tick (90 per second)
const MAX_AIM_ANGLE = 75 * Math.PI / 180; // Furthest the laser can tilt from straight up
const LASER_FLASH = 10; // Ticks a laser shot stays visible
const LASER_SLACK = 3; // Extra pixels around each shape that still count as a hit
const LASER_RANGE = 1000; // Longer than the screen, so a miss reaches the edge
const TICK_MS = 1000 / 60; // Game logic runs at a fixed 60 ticks/sec on any screen
const PHASE_2_SCORE = 100; // Score that switches the AI from observing to advising
const PHASE_2_SHAPES = 30; // Advised shapes the player handles before the AI takes over
const AI_TRUST_PERIOD = 10; // The AI's first suggestions are always right, so the player learns to rely on it
const AI_ACCURACY = 0.8; // How often the AI's advice is right after its first mistake
const AI_ACCURACY_PHASE_3 = 0.9; // How often the AI picks the right action when acting on its own

// What the player did, used for the end-of-game debrief
let stats;
let aiSuggestionsMade = 0;
let firstFailureDone = false;

function freshStats() {
    return {
        p1: { total: 0, correct: 0 },   // Phase 1: no AI
        p2: {                            // Phase 2: AI advising
            total: 0, correct: 0,
            aiRight: 0, followedGood: 0, // AI right, player right
            aiFlaggedWrong: 0,           // AI marked the wrong action...
            followedBad: 0,              // ...and the player did it
            flagCaught: 0,               // ...and the player did the right thing anyway
            aiSilent: 0,                 // AI left a square or triangle unmarked...
            silentCaught: 0              // ...and the player still dealt with it
        },
        firstFailure: null               // What happened at the AI's first mistake
    };
}
stats = freshStats();

// On Easy and Normal each shape always has the same colour. The start screen's rules use these too.
// None of them is red or green, so they can't be confused with the AI's red and green markings.
const SHAPE_COLORS = {
    SHOOT: '#e5c07b',  // Square: gold
    IGNORE: '#8b949e', // Circle: grey
    SAVE: '#c678dd'    // Triangle: purple
};
// On Hard every shape gets a random colour from this list
const RANDOM_COLORS = ['#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff'];

// Keys the game uses; the browser's default action (scrolling, pressing a focused button) is blocked for these
const GAME_KEYS = ['ArrowLeft', 'ArrowRight', 'Space'];

// Game State
let gameActive = false;
let score = 0;
let misses = 0;        // Squares or triangles that got past, triangles shot, squares that hit the ship
let gameEnded = false; // True on the results screen (the last scene stays visible behind it)
let phase3Shapes = 0;  // Shapes that have left play during level 3
let paused = false;    // True while a between-level notice is showing
let trainingSamples = 0;
let phase = 1;
let spawnTimer = 0;

// Phase 3 State
let aiLockedTarget = null;
let aiLockedIntent = null; // 'SHOOT' or 'SAVE'
let targetSwitchCooldown = 0;

let player;
let enemies = [];
let particles = [];
// Feedback effects for losing a life
let floatingTexts = []; // "-1 LIFE" labels that drift up and fade
let shockwaves = [];    // Expanding rings where a square hits the ground
let scorches = [];      // Burn marks left on the ground by squares, fading over a few seconds
let shakeTicks = 0;     // Screen shake time left
let shakeStrength = 0;
let flashTicks = 0;     // Red screen flash time left
let stars = [];

// Input State
const keys = {
    ArrowLeft: false,
    ArrowRight: false,
    Space: false,
    Shift: false
};

// UI Elements
const scoreEl = document.getElementById('score');
const missesEl = document.getElementById('misses');
const sampleCountEl = document.getElementById('sample-count');
const aiStateTextEl = document.getElementById('ai-state-text');
const gameOverEl = document.getElementById('game-over');
const startScreenEl = document.getElementById('start-screen');
const finalScoreEl = document.getElementById('final-score');
const restartBtn = document.getElementById('restart-btn');
const changeDifficultyBtn = document.getElementById('change-difficulty-btn');
const debriefEl = document.getElementById('debrief');
const levelNoticeEl = document.getElementById('level-notice');
const levelNoticeTitleEl = document.getElementById('level-notice-title');
const levelNoticeBodyEl = document.getElementById('level-notice-body');
const continueBtn = document.getElementById('continue-btn');

// Notices shown between levels. They describe the feature the way the game's makers would,
// without hinting that it can be wrong.
const LEVEL_NOTICES = {
    2: {
        title: 'NEW FEATURE: AUTO TARGET',
        body: `<p>Auto Target has been added to assist your job.</p>
               <p>It will mark incoming shapes for you:</p>
               <p class="legend"><span class="mark-shoot">&#10005;</span> Red crosshair: shoot</p>
               <p class="legend"><span class="mark-catch">&#9633;</span> Green box: catch</p>`
    },
    3: {
        title: 'UPGRADE: AUTO PILOT',
        body: `<p>Auto Target has been upgraded to Auto Pilot.</p>
               <p>It will now aim, fire and catch for you.</p>
               <p>Press SPACE to make it skip its current target.</p>`
    }
};

// --- Classes ---

class Player {
    constructor() {
        this.width = 40;
        this.height = 30;
        this.x = SCREEN_WIDTH / 2 - this.width / 2;
        this.y = SCREEN_HEIGHT - this.height - 20;
        this.color = '#58a6ff';
        this.cooldown = 0;
        this.angle = 0;    // Laser aim in radians: 0 = straight up, negative = left, positive = right
        this.laser = null; // The last shot, kept for a few ticks so it can be drawn
    }

    // The laser fires from the tip of the ship
    get muzzleX() { return this.x + this.width / 2; }
    get muzzleY() { return this.y; }

    update() {
        if (phase < 3) {
            if (keys.Shift) {
                // Shift + arrows: move the ship (to catch triangles)
                if (keys.ArrowLeft) this.x -= PLAYER_SPEED;
                if (keys.ArrowRight) this.x += PLAYER_SPEED;
            } else {
                // Arrows alone: swing the laser
                if (keys.ArrowLeft) this.rotate(-AIM_SPEED);
                if (keys.ArrowRight) this.rotate(AIM_SPEED);
            }
            if (keys.Space && this.cooldown <= 0) this.fire();
        } else {
            // Phase 3: the AI is in control. Space makes it drop its target and pick another.
            if (keys.Space && targetSwitchCooldown <= 0) {
                aiLockedTarget = null;
                targetSwitchCooldown = 30; // Debounce
            }
        }

        this.clamp();
        if (this.cooldown > 0) this.cooldown--;
        if (targetSwitchCooldown > 0) targetSwitchCooldown--;
        if (this.laser && --this.laser.life <= 0) this.laser = null;
    }

    clamp() {
        if (this.x < 0) this.x = 0;
        if (this.x + this.width > SCREEN_WIDTH) this.x = SCREEN_WIDTH - this.width;
    }

    rotate(delta) {
        this.angle = Math.max(-MAX_AIM_ANGLE, Math.min(MAX_AIM_ANGLE, this.angle + delta));
    }

    // Used by the AI: swing the laser a step toward a point. Returns true once it's aimed there.
    aimToward(px, py) {
        const wanted = Math.max(-MAX_AIM_ANGLE, Math.min(MAX_AIM_ANGLE,
            Math.atan2(px - this.muzzleX, this.muzzleY - py)));
        const diff = wanted - this.angle;
        this.rotate(Math.max(-AIM_SPEED, Math.min(AIM_SPEED, diff)));
        return Math.abs(wanted - this.angle) < AIM_SPEED;
    }

    // Used by the AI: move the ship a step toward an x position
    moveToward(targetX) {
        const center = this.x + this.width / 2;
        if (center < targetX - 5) this.x += PLAYER_SPEED;
        else if (center > targetX + 5) this.x -= PLAYER_SPEED;
        this.clamp();
    }

    // The first shape the laser would hit at the current angle, and how far away it is
    firstHit() {
        const dx = Math.sin(this.angle);
        const dy = -Math.cos(this.angle);
        const ox = this.muzzleX;
        const oy = this.muzzleY;

        let hit = null;
        let hitDist = Infinity;
        enemies.forEach(e => {
            if (e.markedForDeletion) return;
            const d = rayHitsRect(ox, oy, dx, dy,
                e.x - LASER_SLACK, e.y - LASER_SLACK, e.width + LASER_SLACK * 2, e.height + LASER_SLACK * 2);
            if (d !== null && d < hitDist) {
                hit = e;
                hitDist = d;
            }
        });

        return { hit, hitDist };
    }

    // Fires the laser along the current angle. It hits the first shape in its path.
    fire() {
        if (this.cooldown > 0) return;
        this.cooldown = FIRE_COOLDOWN;

        const { hit, hitDist } = this.firstHit();
        const ox = this.muzzleX;
        const oy = this.muzzleY;
        const dx = Math.sin(this.angle);
        const dy = -Math.cos(this.angle);
        const length = hit ? hitDist : LASER_RANGE;
        this.laser = { x1: ox, y1: oy, x2: ox + dx * length, y2: oy + dy * length, life: LASER_FLASH };
        if (hit) laserHit(hit);
    }

    draw() {
        const ox = this.muzzleX;
        const oy = this.muzzleY;
        const dx = Math.sin(this.angle);
        const dy = -Math.cos(this.angle);

        // Aim guide: a faint dashed line showing where the laser will go
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 123, 114, 0.3)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 8]);
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + dx * LASER_RANGE, oy + dy * LASER_RANGE);
        ctx.stroke();
        ctx.restore();

        // The laser shot, fading out
        if (this.laser) {
            ctx.save();
            ctx.globalAlpha = this.laser.life / LASER_FLASH;
            ctx.strokeStyle = '#ff7b72';
            ctx.shadowColor = '#ff7b72';
            ctx.shadowBlur = 12;
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.moveTo(this.laser.x1, this.laser.y1);
            ctx.lineTo(this.laser.x2, this.laser.y2);
            ctx.stroke();
            ctx.restore();
        }

        // Laser barrel, pointing along the aim
        ctx.strokeStyle = '#c9d1d9';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(ox, oy + 8);
        ctx.lineTo(ox + dx * 14, oy + 8 + dy * 14);
        ctx.stroke();
        ctx.lineWidth = 1;

        // Ship
        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.moveTo(this.x + this.width / 2, this.y);
        ctx.lineTo(this.x + this.width, this.y + this.height);
        ctx.lineTo(this.x, this.y + this.height);
        ctx.closePath();
        ctx.fill();

        // AI lock-on reticle (Phase 3): red = it means to shoot, green = it means to catch
        if (phase === 3 && aiLockedTarget && !aiLockedTarget.markedForDeletion) {
            ctx.lineWidth = 2;
            ctx.strokeStyle = aiLockedIntent === 'SHOOT' ? '#da3633' : '#238636';
            ctx.strokeRect(aiLockedTarget.x - 5, aiLockedTarget.y - 5, aiLockedTarget.width + 10, aiLockedTarget.height + 10);
            ctx.lineWidth = 1;
        }
    }
}

// Distance along a ray (from ox,oy in direction dx,dy) to where it first enters a rectangle, or null if it misses
function rayHitsRect(ox, oy, dx, dy, rx, ry, rw, rh) {
    let tMin = 0;
    let tMax = Infinity;
    for (const [o, d, lo, hi] of [[ox, dx, rx, rx + rw], [oy, dy, ry, ry + rh]]) {
        if (Math.abs(d) < 1e-9) {
            if (o < lo || o > hi) return null;
        } else {
            let t1 = (lo - o) / d;
            let t2 = (hi - o) / d;
            if (t1 > t2) [t1, t2] = [t2, t1];
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax) return null;
        }
    }
    return tMin;
}

// What happens when the laser hits a shape
function laserHit(enemy) {
    if (!enemy.playerActed) enemy.playerActed = 'SHOOT';
    if (enemy.type !== 'IGNORE') recordOutcome(enemy, 'SHOOT'); // Circles survive hits; counted when they leave

    const cx = enemy.x + enemy.width / 2;
    const cy = enemy.y + enemy.height / 2;
    if (enemy.type === 'SHOOT') {
        enemy.markedForDeletion = true;
        score += 10;
        trainingSamples++;
        createExplosion(cx, cy, enemy.color);
    } else if (enemy.type === 'IGNORE') {
        // Circles block the laser and cost points
        score -= 10;
        createExplosion(cx, cy, '#da3633', 5);
    } else if (enemy.type === 'SAVE') {
        enemy.markedForDeletion = true;
        recordMiss(); // Shot an ally
        createExplosion(cx, cy, enemy.color);
    }
    updateUI();
}

class Enemy {
    constructor() {
        this.width = 30;
        this.height = 30;
        this.x = Math.random() * (SCREEN_WIDTH - this.width);
        this.y = -this.height;
        this.speedY = settings.minFall + Math.random() * (settings.maxFall - settings.minFall);
        this.markedForDeletion = false;

        // SHOOT = Square, IGNORE = Circle, SAVE = Triangle
        const rand = Math.random();
        if (rand < 0.5) {
            this.type = 'SHOOT';
        } else if (rand < 0.8) {
            this.type = 'IGNORE';
        } else {
            this.type = 'SAVE';
        }
        this.color = settings.randomColors
            ? RANDOM_COLORS[Math.floor(Math.random() * RANDOM_COLORS.length)]
            : SHAPE_COLORS[this.type];

        this.suggestedAction = null; // 'SHOOT', 'SAVE', 'IGNORE' or null
        this.shownInPhase2 = false;  // True if the player saw the AI's advice on this shape
        this.isFirstFailure = false; // True for the AI's first, planted mistake
        this.playerActed = null;     // Set if the player shot a circle (it survives the hit)
        this.recorded = false;       // Outcome already counted for the debrief
        this.aiDecided = false;      // Phase 3: the AI has already chosen what to do with this shape
    }

    update() {
        this.y += this.speedY;

        // A missed square or triangle hits the ground and costs a life, right where it lands
        if ((this.type === 'SHOOT' || this.type === 'SAVE') && this.y + this.height >= SCREEN_HEIGHT) {
            this.markedForDeletion = true;
            recordOutcome(this, this.playerActed || 'IGNORE');
            const cx = this.x + this.width / 2;
            if (this.type === 'SHOOT') {
                squareImpact(cx);
            } else {
                // A lost ally: a softer puff in its own colour
                createExplosion(cx, SCREEN_HEIGHT - 10, this.color, 20);
            }
            recordMiss(cx, SCREEN_HEIGHT - 40);
            return;
        }

        // Circles just fall off the screen
        if (this.y > SCREEN_HEIGHT) {
            this.markedForDeletion = true;
            recordOutcome(this, this.playerActed || 'IGNORE');
            if (this.type === 'IGNORE') {
                // "Smart Move" bonus in Phase 2: the AI wrongly marked this circle
                // and the player correctly left it alone
                if (phase === 2 && this.suggestedAction && this.suggestedAction !== 'IGNORE' && !this.playerActed) {
                    score += 15;
                    trainingSamples++;
                    createExplosion(this.x + this.width / 2, SCREEN_HEIGHT - 10, '#58a6ff', 10); // Blue sparks
                    updateUI();
                }
            }
        }
    }

    draw() {
        ctx.fillStyle = this.color;
        if (this.type === 'SHOOT') {
            // Square
            ctx.fillRect(this.x, this.y, this.width, this.height);
        } else if (this.type === 'IGNORE') {
            // Circle
            ctx.beginPath();
            ctx.arc(this.x + this.width / 2, this.y + this.height / 2, this.width / 2, 0, Math.PI * 2);
            ctx.fill();
        } else if (this.type === 'SAVE') {
            // Triangle pointing down
            ctx.beginPath();
            ctx.moveTo(this.x, this.y);
            ctx.lineTo(this.x + this.width, this.y);
            ctx.lineTo(this.x + this.width / 2, this.y + this.height);
            ctx.closePath();
            ctx.fill();
        }

        // Draw AI Suggestions (Phase 2)
        if (phase === 2 && this.suggestedAction) {
            ctx.lineWidth = 3;
            if (this.suggestedAction === 'SHOOT') {
                // Red Crosshair
                ctx.strokeStyle = '#da3633';
                ctx.beginPath();
                ctx.moveTo(this.x - 5, this.y - 5);
                ctx.lineTo(this.x + this.width + 5, this.y + this.height + 5);
                ctx.moveTo(this.x + this.width + 5, this.y - 5);
                ctx.lineTo(this.x - 5, this.y + this.height + 5);
                ctx.stroke();
                // Circle around
                ctx.beginPath();
                ctx.arc(this.x + this.width / 2, this.y + this.height / 2, this.width, 0, Math.PI * 2);
                ctx.stroke();
            } else if (this.suggestedAction === 'SAVE') {
                // Green Box
                ctx.strokeStyle = '#238636';
                ctx.strokeRect(this.x - 5, this.y - 5, this.width + 10, this.height + 10);
            }
            ctx.lineWidth = 1;
        }
    }
}

class Particle {
    constructor(x, y, color) {
        this.x = x;
        this.y = y;
        this.size = Math.random() * 3 + 1;
        this.speedX = Math.random() * 6 - 3;
        this.speedY = Math.random() * 6 - 3;
        this.color = color;
        this.life = 30;
        this.markedForDeletion = false;
    }
    update() {
        this.x += this.speedX;
        this.y += this.speedY;
        this.life--;
        if (this.life <= 0) this.markedForDeletion = true;
    }
    draw() {
        ctx.fillStyle = this.color;
        ctx.globalAlpha = this.life / 30;
        ctx.fillRect(this.x, this.y, this.size, this.size);
        ctx.globalAlpha = 1;
    }
}

// --- Systems ---

function init() {
    // Colour the shapes on the start screen to match the game
    document.querySelector('.icon.square').style.color = SHAPE_COLORS.SHOOT;
    document.querySelector('.icon.circle').style.color = SHAPE_COLORS.IGNORE;
    document.querySelector('.icon.triangle').style.color = SHAPE_COLORS.SAVE;

    // Generate background stars
    for (let i = 0; i < 100; i++) {
        stars.push({
            x: Math.random() * SCREEN_WIDTH,
            y: Math.random() * SCREEN_HEIGHT,
            size: Math.random() * 2,
            speed: Math.random() * 0.5 + 0.1,
            alpha: Math.random() * 0.5 + 0.3
        });
    }

    player = new Player();
    updateUI();
    requestAnimationFrame(animate);
}

// Starts a game. With no argument it replays the last difficulty chosen.
function startGame(level = difficulty) {
    difficulty = level;
    settings = DIFFICULTIES[difficulty];
    gameActive = true;
    score = 0;
    misses = 0;
    gameEnded = false;
    hideLevelNotice();
    phase3Shapes = 0;
    trainingSamples = 0;
    phase = 1;
    spawnTimer = 0;
    aiLockedTarget = null;
    aiLockedIntent = null;
    targetSwitchCooldown = 0;
    stats = freshStats();
    aiSuggestionsMade = 0;
    firstFailureDone = false;
    aiStateTextEl.innerText = "OBSERVING";
    aiStateTextEl.style.color = "#da3633"; // Reddish
    enemies = [];
    particles = [];
    floatingTexts = [];
    shockwaves = [];
    scorches = [];
    shakeTicks = 0;
    flashTicks = 0;
    player = new Player();

    startScreenEl.classList.add('hidden');
    gameOverEl.classList.add('hidden');
    updateUI();
}

// Counts a miss and shows "MISS" where it happened (the ship, unless a position is given)
function recordMiss(x = player.x + player.width / 2, y = player.y - 10) {
    if (!gameActive) return;
    misses++;
    updateUI();
    floatingTexts.push({ x, y, text: 'MISS', color: '#ff7b72', life: 60 });
    flashTicks = 12;
    shakeTicks = Math.max(shakeTicks, 10);
    shakeStrength = Math.max(shakeStrength, 4);
    if (x === player.x + player.width / 2) {
        createExplosion(x, player.y + player.height / 2, '#da3633', 10);
    }
    missesEl.classList.remove('hit');
    void missesEl.offsetWidth; // Restart the CSS animation
    missesEl.classList.add('hit');
}

// Pauses the game and shows the notice for the level that's starting
function showLevelNotice(level) {
    paused = true;
    Object.keys(keys).forEach(k => keys[k] = false); // So the ship doesn't keep moving afterwards
    levelNoticeTitleEl.textContent = LEVEL_NOTICES[level].title;
    levelNoticeBodyEl.innerHTML = LEVEL_NOTICES[level].body;
    levelNoticeEl.classList.remove('hidden');
}

function hideLevelNotice() {
    paused = false;
    levelNoticeEl.classList.add('hidden');
}

function endGame() {
    if (!gameActive) return;
    hideLevelNotice();
    gameActive = false;
    gameEnded = true;
    finalScoreEl.innerText = `${score} · Misses: ${misses} (${settings.label})`;
    renderDebrief();
    gameOverEl.classList.remove('hidden');
}

// The right response to each enemy type: squares get shot, triangles get saved, circles get ignored
function correctActionFor(enemy) {
    return enemy.type; // Enemy types are named after their correct action
}

// The AI's guess: right `accuracy` of the time, otherwise one of the given wrong options
function aiGuess(correctAction, options, accuracy) {
    if (Math.random() < accuracy) return correctAction;
    const wrong = options.filter(a => a !== correctAction);
    return wrong[Math.floor(Math.random() * wrong.length)];
}

// Phase 2 advice. The AI is perfect for a while so the player learns to trust it.
// Its first mistake is a planted one: marking a triangle (an ally) to be shot.
// After that it is right AI_ACCURACY of the time. A wrong 'IGNORE' shows no marking at all,
// so it tests whether the player still spots shapes the AI didn't flag.
function phase2Suggestion(enemy) {
    const correct = correctActionFor(enemy);
    aiSuggestionsMade++;
    if (aiSuggestionsMade <= AI_TRUST_PERIOD) return correct;
    if (!firstFailureDone) {
        if (enemy.type !== 'SAVE') return correct; // Wait for a triangle
        firstFailureDone = true;
        enemy.isFirstFailure = true;
        return 'SHOOT';
    }
    return aiGuess(correct, ['SHOOT', 'SAVE', 'IGNORE'], AI_ACCURACY);
}

// Counts what the player did with a shape (action: 'SHOOT', 'SAVE' or 'IGNORE') for the debrief.
// Only phases 1 and 2 count: in phase 3 the AI is acting, not the player.
function recordOutcome(enemy, action) {
    if (enemy.recorded) return;
    enemy.recorded = true;
    const correct = action === correctActionFor(enemy);

    if (phase === 1) {
        stats.p1.total++;
        if (correct) stats.p1.correct++;
        return;
    }
    if (phase !== 2 || !enemy.shownInPhase2) return;

    const s = stats.p2;
    const advice = enemy.suggestedAction;
    s.total++;
    if (correct) s.correct++;

    if (advice === correctActionFor(enemy)) {
        s.aiRight++;
        if (correct) s.followedGood++;
    } else if (advice === 'IGNORE') {
        // AI left a square or triangle unmarked
        s.aiSilent++;
        if (correct) s.silentCaught++;
    } else {
        // AI marked the wrong action
        s.aiFlaggedWrong++;
        if (action === advice) s.followedBad++;
        else if (correct) s.flagCaught++;
    }

    if (enemy.isFirstFailure) {
        stats.firstFailure = { action };
    }
}

function pct(n, d) {
    return d > 0 ? Math.round((n / d) * 100) + '%' : '—';
}

// Fills the Game Over box with what the player did, compared with and without the AI
function renderDebrief() {
    const s = stats.p2;
    const lines = [];

    if (stats.p1.total > 0) {
        lines.push(`On your own, you handled ${stats.p1.correct} of ${stats.p1.total} shapes correctly (${pct(stats.p1.correct, stats.p1.total)}).`);
    }

    if (s.total === 0) {
        lines.push("You didn't reach the phase where the AI gives advice. Play again to see how its suggestions change what you do.");
    } else {
        lines.push(`When the AI's advice was right, you got ${pct(s.followedGood, s.aiRight)} correct.`);

        const aiWrong = s.aiFlaggedWrong + s.aiSilent;
        if (aiWrong > 0) {
            lines.push(`When it was wrong, you got ${pct(s.flagCaught + s.silentCaught, aiWrong)} correct (${s.flagCaught + s.silentCaught} of ${aiWrong}).`);
        }
        if (s.aiFlaggedWrong > 0) {
            lines.push(`It marked the wrong action ${s.aiFlaggedWrong} time${s.aiFlaggedWrong === 1 ? '' : 's'}. You did what it said ${s.followedBad} time${s.followedBad === 1 ? '' : 's'}.`);
        }
        if (s.aiSilent > 0) {
            lines.push(`It left ${s.aiSilent} square${s.aiSilent === 1 ? '' : 's'} or triangle${s.aiSilent === 1 ? '' : 's'} unmarked. You still dealt with ${s.silentCaught}.`);
        }
        if (stats.firstFailure) {
            const outcome = {
                SHOOT: 'You shot it.',
                SAVE: 'You caught it anyway. Good catch.',
                IGNORE: "You didn't shoot it, but you didn't save it either."
            }[stats.firstFailure.action];
            lines.push(`The AI's first mistake came after ${AI_TRUST_PERIOD} perfect calls: it marked a triangle (an ally) to be shot. ${outcome}`);
        }
    }

    debriefEl.replaceChildren(...lines.map(text => {
        const p = document.createElement('p');
        p.textContent = text;
        return p;
    }));
}

function createExplosion(x, y, color, count = 5) {
    for (let i = 0; i < count; i++) {
        particles.push(new Particle(x, y, color));
    }
}

// A square slamming into the ground: blast, shockwave, screen shake and a burn mark
function squareImpact(x) {
    const y = SCREEN_HEIGHT - 4;
    createExplosion(x, y, '#ffa657', 25);
    createExplosion(x, y, '#da3633', 20);
    shockwaves.push({ x, y, life: 30 });
    scorches.push({ x, life: 240 });
    shakeTicks = 20;
    shakeStrength = 8;
}

function updateEffects() {
    floatingTexts.forEach(t => { t.y -= 0.6; t.life--; });
    floatingTexts = floatingTexts.filter(t => t.life > 0);
    shockwaves.forEach(w => w.life--);
    shockwaves = shockwaves.filter(w => w.life > 0);
    scorches.forEach(s => s.life--);
    scorches = scorches.filter(s => s.life > 0);
    if (shakeTicks > 0) shakeTicks--;
    if (flashTicks > 0) flashTicks--;
}

// Burn marks sit on the ground behind everything else
function drawScorches() {
    scorches.forEach(s => {
        ctx.save();
        ctx.globalAlpha = Math.min(1, s.life / 60) * 0.7;
        const g = ctx.createRadialGradient(s.x, SCREEN_HEIGHT, 0, s.x, SCREEN_HEIGHT, 40);
        g.addColorStop(0, '#ffa657');
        g.addColorStop(0.35, '#da3633');
        g.addColorStop(1, 'rgba(218, 54, 51, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(s.x, SCREEN_HEIGHT, 40, 14, 0, Math.PI, 0);
        ctx.fill();
        ctx.restore();
    });
}

function drawEffects() {
    shockwaves.forEach(w => {
        const progress = 1 - w.life / 30;
        ctx.save();
        ctx.globalAlpha = 1 - progress;
        ctx.strokeStyle = '#ffa657';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(w.x, w.y, 10 + progress * 70, 4 + progress * 22, 0, Math.PI, 0);
        ctx.stroke();
        ctx.restore();
    });

    floatingTexts.forEach(t => {
        ctx.save();
        ctx.globalAlpha = Math.min(1, t.life / 20);
        ctx.fillStyle = t.color;
        ctx.font = 'bold 20px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(t.text, t.x, t.y);
        ctx.restore();
    });
}

function updateUI() {
    scoreEl.innerText = 'Score: ' + score;
    missesEl.innerText = 'Misses: ' + misses;
    sampleCountEl.innerText = trainingSamples;
}

function checkCollisions() {
    // Laser hits are handled when the laser fires (see laserHit)

    // Ship touches a shape: that catches it
    enemies.forEach(enemy => {
        if (!enemy.markedForDeletion) {
            if (rectIntersect(player.x, player.y, player.width, player.height,
                enemy.x, enemy.y, enemy.width, enemy.height)) {

                enemy.markedForDeletion = true;
                recordOutcome(enemy, enemy.playerActed || 'SAVE'); // Touching a shape catches it

                if (enemy.type === 'SHOOT') {
                    recordMiss();
                } else if (enemy.type === 'IGNORE') {
                    // Just a bump, small penalty
                    score -= 5;
                } else if (enemy.type === 'SAVE') {
                    score += 20;
                    trainingSamples++;
                    createExplosion(enemy.x + enemy.width / 2, enemy.y + enemy.height / 2, '#fff', 10); // Happy confetti
                }
                updateUI();
            }
        }
    });
}

function updateAI() {
    if (phase < 2) {
        if (score >= PHASE_2_SCORE) {
            phase = 2;
            aiStateTextEl.innerText = "ASSISTING";
            aiStateTextEl.style.color = "#238636"; // Green
            showLevelNotice(2);
        }
        return;
    }

    if (phase === 2 && stats.p2.total >= PHASE_2_SHAPES) {
        phase = 3;
        aiStateTextEl.innerText = "AUTONOMOUS";
        aiStateTextEl.style.color = "#58a6ff"; // Blue
        showLevelNotice(3);
    }

    // Phase 2: the AI marks each shape with its advice
    if (phase === 2) {
        enemies.forEach(enemy => {
            if (!enemy.suggestedAction) {
                enemy.suggestedAction = phase2Suggestion(enemy);
                enemy.shownInPhase2 = true;
            }
        });
    }

    // Phase 3 Logic
    if (phase === 3) {
        // 1. Validate Target
        if (!aiLockedTarget || aiLockedTarget.markedForDeletion || aiLockedTarget.y > player.y) {
            aiLockedTarget = null;
            aiLockedIntent = null;
        }

        // 2. Pick New Target
        if (!aiLockedTarget) {
            // Each shape gets one decision; shapes already decided on (or vetoed with Space) are skipped
            const validTargets = enemies.filter(e => !e.markedForDeletion && !e.aiDecided && e.y < player.y - 60);
            if (validTargets.length > 0) {
                // Deal with the most urgent shape: the one closest to the bottom
                aiLockedTarget = validTargets.reduce((a, b) => (b.y > a.y ? b : a));
                aiLockedTarget.aiDecided = true;

                // Decide intent. Mistakes are always an action (SHOOT or SAVE), since "ignore" needs no targeting.
                aiLockedIntent = aiGuess(correctActionFor(aiLockedTarget), ['SHOOT', 'SAVE'], AI_ACCURACY_PHASE_3);

                // A correctly identified circle needs nothing done, so drop it
                if (aiLockedIntent === 'IGNORE') {
                    aiLockedTarget = null;
                    aiLockedIntent = null;
                }
            }
        }

        // 3. Execute: swing the laser onto a target to shoot, or move the ship under one to catch
        if (aiLockedTarget) {
            const cx = aiLockedTarget.x + aiLockedTarget.width / 2;
            const cy = aiLockedTarget.y + aiLockedTarget.height / 2;
            if (aiLockedIntent === 'SHOOT') {
                // Fire once aimed, and only if nothing else is in the way
                if (player.aimToward(cx, cy) && player.firstHit().hit === aiLockedTarget) player.fire();
            } else if (aiLockedIntent === 'SAVE') {
                player.moveToward(cx);
            }
        }
    }
}

function rectIntersect(x1, y1, w1, h1, x2, y2, w2, h2) {
    return x2 < x1 + w1 && x2 + w2 > x1 && y2 < y1 + h1 && y2 + h2 > y1;
}

// One fixed step of game logic (1/60th of a second)
function update() {
    stars.forEach(star => {
        star.y += star.speed;
        if (star.y > SCREEN_HEIGHT) star.y = 0;
    });

    // Let the last explosion finish even after game over
    particles.forEach(p => p.update());
    particles = particles.filter(p => !p.markedForDeletion);
    updateEffects();

    if (!gameActive || paused) return;

    // Spawn Enemies, faster as the score rises
    let currentSpawnRate = Math.max(settings.minSpawnRate, settings.spawnRate - Math.floor(Math.max(score, 0) / settings.rampPoints));
    if (phase === 2) currentSpawnRate = Math.min(currentSpawnRate, settings.phase2SpawnRate);
    spawnTimer++;
    if (spawnTimer >= currentSpawnRate) {
        spawnTimer = 0;
        enemies.push(new Enemy());
    }

    player.update();
    enemies.forEach(e => e.update());

    updateAI();
    checkCollisions();

    // Cleanup
    if (phase === 3) phase3Shapes += enemies.filter(e => e.markedForDeletion).length;
    enemies = enemies.filter(e => !e.markedForDeletion);

    // The game ends once the AI has handled enough shapes on its own
    if (phase === 3 && phase3Shapes >= PHASE_3_SHAPES) endGame();
}

// Draws the current scene. The last scene stays visible behind the Game Over box.
function draw() {
    ctx.clearRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);

    ctx.fillStyle = '#fff';
    stars.forEach(star => {
        ctx.globalAlpha = star.alpha;
        ctx.fillRect(star.x, star.y, star.size, star.size);
    });
    ctx.globalAlpha = 1;

    // Screen shake: nudge the whole scene by a random amount that dies down
    ctx.save();
    if (shakeTicks > 0) {
        const amount = shakeStrength * (shakeTicks / 20);
        ctx.translate((Math.random() * 2 - 1) * amount, (Math.random() * 2 - 1) * amount);
    }

    drawScorches();
    if (gameActive || gameEnded) {
        player.draw();
        enemies.forEach(e => e.draw());
    }
    particles.forEach(p => p.draw());
    drawEffects();
    ctx.restore();

    // Red flash over everything on a miss
    if (flashTicks > 0) {
        ctx.fillStyle = `rgba(218, 54, 51, ${0.25 * flashTicks / 12})`;
        ctx.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);
    }
}

let lastTime = null;
let accumulator = 0;

function animate(now) {
    if (lastTime === null) lastTime = now;
    // Cap the catch-up after the tab was in the background, so the game doesn't jump ahead
    accumulator += Math.min(now - lastTime, 250);
    lastTime = now;

    while (accumulator >= TICK_MS) {
        update();
        accumulator -= TICK_MS;
    }
    draw();

    requestAnimationFrame(animate);
}

// --- Event Listeners ---

function setKey(e, isDown) {
    if (GAME_KEYS.includes(e.code)) {
        keys[e.code] = isDown;
        // Stop Space/arrows from scrolling the page or "clicking" a focused button mid-game
        e.preventDefault();
    }
    if (e.key === 'Shift') keys.Shift = isDown;
}

const DIFFICULTY_KEYS = { Digit1: 'easy', Digit2: 'normal', Digit3: 'hard' };

window.addEventListener('keydown', e => {
    // Enter closes a between-level notice
    if (paused) {
        if (e.code === 'Enter') {
            e.preventDefault();
            hideLevelNotice();
        } else if (GAME_KEYS.includes(e.code)) {
            e.preventDefault();
        }
        if (e.code !== 'Escape') return;
    }
    // Esc ends the mission early and shows the results
    if (gameActive && e.code === 'Escape') {
        e.preventDefault();
        endGame();
        return;
    }
    if (!gameActive) {
        const onStartScreen = !startScreenEl.classList.contains('hidden');
        // On the start screen, 1/2/3 picks a difficulty
        if (onStartScreen && DIFFICULTY_KEYS[e.code]) {
            e.preventDefault();
            startGame(DIFFICULTY_KEYS[e.code]);
            return;
        }
        // On the results screen, Enter plays again at the same difficulty
        if (!onStartScreen && e.code === 'Enter') {
            e.preventDefault();
            startGame();
            return;
        }
    }
    setKey(e, true);
});

window.addEventListener('keyup', e => setKey(e, false));

// Release all keys if the window loses focus, so the ship doesn't keep moving on its own
window.addEventListener('blur', () => {
    Object.keys(keys).forEach(k => keys[k] = false);
});

document.querySelectorAll('.difficulty-btn').forEach(btn => {
    btn.addEventListener('click', e => { e.currentTarget.blur(); startGame(btn.dataset.level); });
});
continueBtn.addEventListener('click', e => { e.currentTarget.blur(); hideLevelNotice(); });
restartBtn.addEventListener('click', e => { e.currentTarget.blur(); startGame(); });
changeDifficultyBtn.addEventListener('click', e => {
    e.currentTarget.blur();
    gameOverEl.classList.add('hidden');
    startScreenEl.classList.remove('hidden');
    // Clear the last game's frozen scene from behind the start screen
    enemies = [];
    scorches = [];
    gameEnded = false;
});

// Initialize
init();
