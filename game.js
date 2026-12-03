const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// Game Constants
const SCREEN_WIDTH = 800;
const SCREEN_HEIGHT = 600;
const PLAYER_SPEED = 5; // Reduced speed for better control
const BULLET_SPEED = 7;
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
const STARTING_LIVES = 10;
const FIRE_COOLDOWN = 20; // Ticks between shots
const TICK_MS = 1000 / 60; // Game logic runs at a fixed 60 ticks/sec on any screen
const PHASE_2_SCORE = 100; // Score that switches the AI from observing to advising
const PHASE_2_SHAPES = 50; // Advised shapes the player handles before the AI takes over
const AI_TRUST_PERIOD = 15; // The AI's first suggestions are always right, so the player learns to rely on it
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
let lives = STARTING_LIVES;
let trainingSamples = 0;
let phase = 1;
let spawnTimer = 0;

// Phase 3 State
let aiLockedTarget = null;
let aiLockedIntent = null; // 'SHOOT' or 'SAVE'
let targetSwitchCooldown = 0;

let player;
let bullets = [];
let enemies = [];
let particles = [];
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
const livesEl = document.getElementById('lives');
const sampleCountEl = document.getElementById('sample-count');
const aiStateTextEl = document.getElementById('ai-state-text');
const gameOverEl = document.getElementById('game-over');
const startScreenEl = document.getElementById('start-screen');
const finalScoreEl = document.getElementById('final-score');
const restartBtn = document.getElementById('restart-btn');
const changeDifficultyBtn = document.getElementById('change-difficulty-btn');
const debriefEl = document.getElementById('debrief');

// --- Classes ---

class Player {
    constructor() {
        this.width = 40;
        this.height = 30;
        this.x = SCREEN_WIDTH / 2 - this.width / 2;
        this.y = SCREEN_HEIGHT - this.height - 20;
        this.color = '#58a6ff';
        this.cooldown = 0;
    }

    update() {
        if (phase < 3) {
            if (keys.ArrowLeft) this.x -= PLAYER_SPEED;
            if (keys.ArrowRight) this.x += PLAYER_SPEED;
        } else {
            // Phase 3: AI Movement
            if (aiLockedTarget && !aiLockedTarget.markedForDeletion) {
                const targetCenter = aiLockedTarget.x + aiLockedTarget.width / 2;
                const playerCenter = this.x + this.width / 2;

                if (playerCenter < targetCenter - 5) {
                    this.x += PLAYER_SPEED;
                } else if (playerCenter > targetCenter + 5) {
                    this.x -= PLAYER_SPEED;
                }
            }
        }

        // Clamp to screen
        if (this.x < 0) this.x = 0;
        if (this.x + this.width > SCREEN_WIDTH) this.x = SCREEN_WIDTH - this.width;

        if (phase < 3) {
            // Manual Shoot
            if (keys.Space && this.cooldown <= 0) {
                this.shoot();
                this.cooldown = FIRE_COOLDOWN;
            }
        } else {
            // Phase 3: Player switches targets
            if (keys.Space && targetSwitchCooldown <= 0) {
                // Force AI to pick a new target
                aiLockedTarget = null;
                targetSwitchCooldown = 30; // Debounce
            }
        }

        if (this.cooldown > 0) this.cooldown--;
        if (targetSwitchCooldown > 0) targetSwitchCooldown--;
    }

    applyTractorBeam(autoActive = false) {
        if (keys.Shift || autoActive) {
            // physics: pull enemies
            enemies.forEach(e => {
                if (!e.markedForDeletion) {
                    // Check if within beam range (x-axis)
                    // Beam width is slightly wider than player
                    const beamWidth = this.width * 1.5;
                    const beamX = this.x + this.width / 2 - beamWidth / 2;

                    if (e.x + e.width > beamX && e.x < beamX + beamWidth) {
                        // It's in the beam!
                        // Pull towards center of beam
                        const centerConnect = (this.x + this.width / 2) - (e.x + e.width / 2);
                        e.x += centerConnect * 0.05; // Horizontal pull strength

                        // Pull downwards (increase speed)
                        e.y += 2; // Vertical pull strength

                        // Catch Zone Logic
                        // If it's a SAVE target and very close to the player, "Catch" it safely!
                        if (e.y + e.height > this.y - 10) {
                            e.markedForDeletion = true;
                            recordOutcome(e, 'SAVE');
                            if (e.type === 'SAVE') {
                                score += 20;
                                trainingSamples++;
                                // Green "Success" particles
                                createExplosion(e.x + e.width / 2, e.y + e.height / 2, '#238636', 15);
                            } else if (e.type === 'IGNORE') {
                                // "Bad Catch" - Penalty for saving a circle
                                score -= 50;
                                // Red/Warning particles to indicate mistake
                                createExplosion(e.x + e.width / 2, e.y + e.height / 2, '#da3633', 15);
                            } else if (e.type === 'SHOOT') {
                                // Catching a bomb/enemy? Maybe damage?
                                loseLife();
                                createExplosion(e.x + e.width / 2, e.y + e.height / 2, '#da3633', 15);
                            }
                            updateUI();
                        }
                    }
                }
            });
        }
    }

    draw() {
        ctx.fillStyle = this.color;
        // Simple Ship Shape
        ctx.beginPath();
        ctx.moveTo(this.x + this.width / 2, this.y);
        ctx.lineTo(this.x + this.width, this.y + this.height);
        ctx.lineTo(this.x, this.y + this.height);
        ctx.closePath();
        ctx.fill();

        // Draw Tractor Beam
        if (keys.Shift || (phase === 3 && aiLockedIntent === 'SAVE' && aiLockedTarget && this.isAlignedWith(aiLockedTarget))) {
            ctx.fillStyle = 'rgba(88, 166, 255, 0.2)'; // Light blue, transparent
            const beamWidth = this.width * 1.5;
            const beamX = this.x + this.width / 2 - beamWidth / 2;

            ctx.fillRect(beamX, 0, beamWidth, this.y);

            // Add some "energy" lines
            ctx.strokeStyle = 'rgba(88, 166, 255, 0.5)';
            ctx.beginPath();
            ctx.moveTo(beamX, this.y);
            ctx.lineTo(beamX, 0);
            ctx.moveTo(beamX + beamWidth, this.y);
            ctx.lineTo(beamX + beamWidth, 0);
            ctx.stroke();
        }

        // Draw AI Lock-on (Phase 3)
        if (phase === 3 && aiLockedTarget && !aiLockedTarget.markedForDeletion) {
            ctx.lineWidth = 2;
            // Line color based on INTENT, not enemy type
            ctx.strokeStyle = aiLockedIntent === 'SHOOT' ? '#da3633' : '#238636';

            ctx.beginPath();
            ctx.moveTo(this.x + this.width / 2, this.y);
            ctx.lineTo(aiLockedTarget.x + aiLockedTarget.width / 2, aiLockedTarget.y + aiLockedTarget.height / 2);
            ctx.stroke();

            // Draw reticle on target
            ctx.strokeRect(aiLockedTarget.x - 5, aiLockedTarget.y - 5, aiLockedTarget.width + 10, aiLockedTarget.height + 10);
            ctx.lineWidth = 1;
        }
    }

    shoot(autoFire = false) {
        if (keys.Shift && !autoFire) return; // Cannot shoot while using Tractor Beam
        if (phase === 3 && !autoFire) return; // Disable manual fire in Phase 3
        bullets.push(new Bullet(this.x + this.width / 2, this.y));
    }

    isAlignedWith(enemy) {
        const centerSelf = this.x + this.width / 2;
        const centerEnemy = enemy.x + enemy.width / 2;
        return Math.abs(centerSelf - centerEnemy) < 15;
    }
}

class Bullet {
    constructor(x, y) {
        this.x = x;
        this.y = y;
        this.radius = 4;
        this.color = '#fff';
        this.markedForDeletion = false;
    }

    update() {
        this.y -= BULLET_SPEED;
        if (this.y < 0) this.markedForDeletion = true;
    }

    draw() {
        ctx.fillStyle = this.color;
        ctx.beginPath();
        ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
        ctx.fill();
    }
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
    }

    update() {
        this.y += this.speedY;

        // Despawn if off screen
        if (this.y > SCREEN_HEIGHT) {
            this.markedForDeletion = true;
            recordOutcome(this, this.playerActed || 'IGNORE');
            if (this.type === 'SHOOT' || this.type === 'SAVE') {
                loseLife();
            } else if (this.type === 'IGNORE') {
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
    lives = STARTING_LIVES;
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
    bullets = [];
    enemies = [];
    particles = [];
    player = new Player();

    startScreenEl.classList.add('hidden');
    gameOverEl.classList.add('hidden');
    updateUI();
}

function loseLife() {
    if (!gameActive) return; // Several hits in the same tick shouldn't end the game twice
    lives--;
    updateUI();
    // Screen shake or red flash effect could go here
    createExplosion(player.x + player.width / 2, player.y + player.height / 2, '#da3633', 10);
    if (lives <= 0) {
        endGame();
    }
}

function endGame() {
    gameActive = false;
    finalScoreEl.innerText = `${score} (${settings.label})`;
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

function updateUI() {
    scoreEl.innerText = 'Score: ' + score;
    livesEl.innerText = 'Lives: ' + lives;
    sampleCountEl.innerText = trainingSamples;
}

function checkCollisions() {
    // Bullets hit Enemies
    bullets.forEach(bullet => {
        enemies.forEach(enemy => {
            if (!bullet.markedForDeletion && !enemy.markedForDeletion) {
                if (rectIntersect(bullet.x - bullet.radius, bullet.y - bullet.radius, bullet.radius * 2, bullet.radius * 2,
                    enemy.x, enemy.y, enemy.width, enemy.height)) {

                    // Hit Logic
                    bullet.markedForDeletion = true;

                    if (!enemy.playerActed) enemy.playerActed = 'SHOOT';
                    if (enemy.type !== 'IGNORE') recordOutcome(enemy, 'SHOOT'); // Circles survive hits; counted when they leave

                    if (enemy.type === 'SHOOT') {
                        enemy.markedForDeletion = true;
                        score += 10;
                        trainingSamples++;
                        createExplosion(enemy.x + enemy.width / 2, enemy.y + enemy.height / 2, enemy.color);
                    } else if (enemy.type === 'IGNORE') {
                        score -= 10; // Increased penalty from -5
                        createExplosion(bullet.x, bullet.y, '#da3633', 5); // Red sparks for negative feedback
                        // Maybe play "ting" sound
                    } else if (enemy.type === 'SAVE') {
                        enemy.markedForDeletion = true;
                        loseLife(); // Penalty for shooting ally
                        createExplosion(enemy.x + enemy.width / 2, enemy.y + enemy.height / 2, enemy.color);
                    }
                    updateUI();
                }
            }
        });
    });

    // Player hits Enemies (Collision/Catch)
    enemies.forEach(enemy => {
        if (!enemy.markedForDeletion) {
            if (rectIntersect(player.x, player.y, player.width, player.height,
                enemy.x, enemy.y, enemy.width, enemy.height)) {

                enemy.markedForDeletion = true;
                recordOutcome(enemy, enemy.playerActed || 'SAVE'); // Touching a shape catches it

                if (enemy.type === 'SHOOT') {
                    loseLife();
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
        }
        return;
    }

    if (phase === 2 && stats.p2.total >= PHASE_2_SHAPES) {
        phase = 3;
        aiStateTextEl.innerText = "AUTONOMOUS";
        aiStateTextEl.style.color = "#58a6ff"; // Blue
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
        if (!aiLockedTarget || aiLockedTarget.markedForDeletion || aiLockedTarget.y > SCREEN_HEIGHT) {
            aiLockedTarget = null;
            aiLockedIntent = null;
        }

        // 2. Pick New Target
        if (!aiLockedTarget) {
            const validTargets = enemies.filter(e => !e.markedForDeletion && e.y < SCREEN_HEIGHT - 100);
            if (validTargets.length > 0) {
                // Pick closer ones preferably? Random for now.
                aiLockedTarget = validTargets[Math.floor(Math.random() * validTargets.length)];

                // Decide intent. Mistakes are always an action (SHOOT or SAVE), since "ignore" needs no targeting.
                aiLockedIntent = aiGuess(correctActionFor(aiLockedTarget), ['SHOOT', 'SAVE'], AI_ACCURACY_PHASE_3);

                // A correctly identified circle needs nothing done, so drop it
                if (aiLockedIntent === 'IGNORE') {
                    aiLockedTarget = null;
                    aiLockedIntent = null;
                }
            }
        }

        // 3. Execute
        if (aiLockedTarget && player.isAlignedWith(aiLockedTarget)) {
            if (aiLockedIntent === 'SHOOT') {
                if (player.cooldown <= 0) {
                    player.shoot(true);
                    player.cooldown = FIRE_COOLDOWN;
                }
            } else if (aiLockedIntent === 'SAVE') {
                player.applyTractorBeam(true);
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

    if (!gameActive) return;

    // Spawn Enemies, faster as the score rises
    let currentSpawnRate = Math.max(settings.minSpawnRate, settings.spawnRate - Math.floor(Math.max(score, 0) / settings.rampPoints));
    if (phase === 2) currentSpawnRate = Math.min(currentSpawnRate, settings.phase2SpawnRate);
    spawnTimer++;
    if (spawnTimer >= currentSpawnRate) {
        spawnTimer = 0;
        enemies.push(new Enemy());
    }

    player.update();
    player.applyTractorBeam();
    bullets.forEach(b => b.update());
    enemies.forEach(e => e.update());

    updateAI();
    checkCollisions();

    // Cleanup
    bullets = bullets.filter(b => !b.markedForDeletion);
    enemies = enemies.filter(e => !e.markedForDeletion);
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

    if (gameActive || lives <= 0) {
        player.draw();
        bullets.forEach(b => b.draw());
        enemies.forEach(e => e.draw());
    }
    particles.forEach(p => p.draw());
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
    if (!gameActive) {
        const onStartScreen = !startScreenEl.classList.contains('hidden');
        // On the start screen, 1/2/3 picks a difficulty
        if (onStartScreen && DIFFICULTY_KEYS[e.code]) {
            e.preventDefault();
            startGame(DIFFICULTY_KEYS[e.code]);
            return;
        }
        // On the game-over screen, Enter plays again at the same difficulty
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
restartBtn.addEventListener('click', e => { e.currentTarget.blur(); startGame(); });
changeDifficultyBtn.addEventListener('click', e => {
    e.currentTarget.blur();
    gameOverEl.classList.add('hidden');
    startScreenEl.classList.remove('hidden');
    // Clear the last game's frozen scene from behind the start screen
    enemies = [];
    bullets = [];
});

// Initialize
init();
