/* ==========================================================================
   Shared game engine for Brick Breaker and Space Shooter.

   It handles what every game needs: screens, score and high score, sound,
   keyboard, mouse and touch input, and the animation loop.
   Each game only describes its own rules and passes them to Arcade.start().
   ========================================================================== */
window.Arcade = (() => {
  "use strict";

  // Shared with Snake, so one mute setting covers every game.
  const MUTE_KEY = "neon-snake-muted";
  const RESTART_LOCK = 600;   // ms after game over before input can restart
  const TAP_SLOP = 10;        // px a finger may wobble and still count as a tap
  const DRAG_BOOST = 1.25;    // a short finger drag covers a bit more of the field
  const MOVE_KEYS = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right" };

  // Storage can be blocked (private mode, strict settings), so never let it break a game.
  function load(key) {
    try { return localStorage.getItem(key); }
    catch { return null; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, value); }
    catch { /* the value just won't persist */ }
  }

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  // ---- Sound: synthesized with the Web Audio API, so there are no audio files ----
  let audio = null;
  let muted = load(MUTE_KEY) === "1";

  // Browsers only allow audio to start from a key press, click or tap.
  function unlockAudio() {
    const AudioEngine = window.AudioContext || window.webkitAudioContext;
    if (muted || !AudioEngine) return;
    if (!audio) audio = new AudioEngine();
    if (audio.state !== "running") audio.resume().catch(() => {});
  }

  // One beep that slides between two pitches. Times are in seconds.
  function tone(from, to, length, delay = 0, type = "square", volume = .07) {
    if (muted || !audio) return;
    const start = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(to, start + length);
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(.001, start + length);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(start);
    osc.stop(start + length);
  }

  function melody(notes, spacing, type) {
    notes.forEach((note, i) => tone(note, note, spacing * 1.4, i * spacing, type));
  }

  const sounds = {
    start:   () => melody([330, 440, 660], .07),
    pause:   () => tone(440, 220, .12),
    bounce:  () => tone(300, 360, .05, 0, "triangle", .12),
    brick:   () => tone(520, 780, .07),
    shoot:   () => tone(880, 320, .06, 0, "square", .02),
    explode: () => tone(220, 55, .18, 0, "sawtooth"),
    lose:    () => melody([330, 247, 165], .11, "sawtooth"),
    level:   () => melody([523, 659, 784, 1047], .09),
    crash:   () => melody([392, 311, 262, 196], .13, "sawtooth"),
    record:  () => melody([523, 659, 784, 1047, 784, 1047], .1),
  };

  // ---- Graphics helpers ----
  // Draws a glowing shape once into its own canvas, which is cheap to reuse every frame.
  // Returns a function that stamps it at a position on the game canvas.
  function sprite(width, height, color, paint) {
    const pad = 8;      // room for the glow
    const scale = 3;    // keeps edges sharp on high-resolution screens
    const image = document.createElement("canvas");
    image.width = (width + pad * 2) * scale;
    image.height = (height + pad * 2) * scale;
    const brush = image.getContext("2d");
    brush.scale(scale, scale);
    brush.translate(pad, pad);
    brush.fillStyle = color;
    brush.shadowColor = color;
    brush.shadowBlur = 5 * scale;
    paint(brush);
    return (ctx, x, y) => ctx.drawImage(image, x - pad, y - pad, width + pad * 2, height + pad * 2);
  }

  // A sprite drawn from rows of text, where "x" is a lit pixel.
  function pixelSprite(rows, size, color) {
    return sprite(rows[0].length * size, rows.length * size, color, (brush) => {
      rows.forEach((row, y) => {
        [...row].forEach((dot, x) => {
          if (dot === "x") brush.fillRect(x * size, y * size, size, size);
        });
      });
    });
  }

  // Centered pixel-font text on the game canvas.
  function label(ctx, text, x, y, color = "#ffe600", size = 10) {
    ctx.font = size + 'px "Press Start 2P", monospace';
    ctx.textAlign = "center";
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  /*
   * Starts a game. Options:
   *   width, height  size of the playing field in game units
   *   storageKey     where the high score is saved
   *   intro          one line shown on the start screen
   *   create(game)   returns the game's rules:
   *                    reset()          set up a new round
   *                    update(seconds)  move everything forward
   *                    draw(ctx, time)  paint the field
   *                    moveTo(x)        the mouse points at x
   *                    dragBy(dx)       a finger dragged sideways by dx
   *                    action()         tap or Space; return true if it did something
   */
  function start({ width, height, storageKey, intro, create }) {
    const $ = (id) => document.getElementById(id);
    const canvas = $("game");
    const ctx = canvas.getContext("2d");
    const overlay = $("overlay");
    const pauseButton = $("pause");
    const soundButton = $("sound");

    let state = "ready";      // ready | playing | paused | over
    let score = 0;
    let best = Number(load(storageKey)) || 0;
    let newBest = false;
    let overAt = 0;
    let lastTime = 0;
    let pointer = null;

    // Everything a game's rules can use.
    const game = {
      width,
      height,
      keys: { left: false, right: false },
      sound: (name) => sounds[name](),
      setLevel: (level) => { $("level").textContent = level; },
      addScore(points) {
        score += points;
        if (score > best) {
          best = score;
          newBest = true;
          save(storageKey, String(best));
        }
        showScores();
      },
      end(won) {
        state = "over";
        overAt = performance.now();
        pauseButton.disabled = true;
        pauseButton.textContent = "PAUSE";
        showOverlay(won ? "YOU WIN!" : "GAME OVER", (newBest ? "NEW HIGH SCORE: " : "SCORE: ") + score);
        sounds[won || newBest ? "record" : "crash"]();
        if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(120);
      },
    };
    const rules = create(game);

    // ---- Screens ----
    function showScores() {
      $("score").textContent = String(score).padStart(4, "0");
      $("best").textContent = String(best).padStart(4, "0");
    }

    function showOverlay(title, message) {
      $("title").textContent = title;
      $("message").textContent = message;
      overlay.classList.toggle("over", state === "over");
      overlay.hidden = false;
    }

    function newRound() {
      score = 0;
      newBest = false;
      showScores();
      rules.reset();
    }

    function play() {
      if (state === "playing") return;
      if (state === "over") {
        if (performance.now() - overAt < RESTART_LOCK) return;
        newRound();
      }
      state = "playing";
      overlay.hidden = true;
      pauseButton.disabled = false;
      pauseButton.textContent = "PAUSE";
      sounds.start();
    }

    function pause() {
      if (state !== "playing") return;
      state = "paused";
      pauseButton.textContent = "RESUME";
      showOverlay("PAUSED", "");
    }

    function togglePause() {
      if (state !== "playing") {
        play();
        return;
      }
      pause();
      sounds.pause();
    }

    function showSound() {
      soundButton.textContent = muted ? "SOUND: OFF" : "SOUND: ON";
    }

    function toggleSound() {
      muted = !muted;
      save(MUTE_KEY, muted ? "1" : "0");
      showSound();
      unlockAudio();
      sounds.brick(); // confirms sound is back on (silent when muted)
    }

    // Capture phase: audio is unlocked before the game handles the same input.
    for (const type of ["keydown", "mousedown", "pointerup", "touchend"]) {
      document.addEventListener(type, unlockAudio, true);
    }

    // ---- Keyboard ----
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const move = MOVE_KEYS[e.code];
      if (move) {
        e.preventDefault();
        if (state !== "playing") {
          if (e.repeat) return; // a key held through game over shouldn't restart
          play();
        }
        game.keys[move] = state === "playing";
      } else if (["Space", "Enter", "KeyP", "Escape"].includes(e.code)) {
        // A focused button or link handles Enter by itself, and a button handles Space too.
        const control = e.target.closest?.("button, a");
        if (control && (e.code === "Enter" || (e.code === "Space" && control.tagName === "BUTTON"))) return;
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === "Escape") {
          if (state === "playing") togglePause();
        } else if (e.code === "KeyP" || state !== "playing" || !rules.action()) {
          togglePause();
        }
      } else if (e.code === "KeyM" && !e.repeat) {
        toggleSound();
      }
    });

    document.addEventListener("keyup", (e) => {
      const move = MOVE_KEYS[e.code];
      if (move) game.keys[move] = false;
    });

    // ---- Mouse and touch ----
    const toField = (pixels) => pixels * width / canvas.clientWidth;

    document.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0 || e.target.closest("button, a")) return;
      pointer = { id: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, moved: false };
    });

    document.addEventListener("pointermove", (e) => {
      const held = pointer && e.pointerId === pointer.id;
      if (held && Math.hypot(e.clientX - pointer.startX, e.clientY - pointer.startY) > TAP_SLOP) {
        pointer.moved = true;
      }
      if (state === "playing") {
        if (e.pointerType === "mouse") {
          rules.moveTo(toField(e.clientX - canvas.getBoundingClientRect().left));
        } else if (held) {
          // A finger steers by dragging anywhere, so it never has to cover the action.
          rules.dragBy(toField(e.clientX - pointer.x) * DRAG_BOOST);
        }
      }
      if (held) pointer.x = e.clientX;
    });

    document.addEventListener("pointerup", (e) => {
      if (!pointer || e.pointerId !== pointer.id) return;
      if (!pointer.moved) {
        if (overlay.hidden) rules.action();
        else if (overlay.contains(e.target)) play();
      }
      pointer = null;
    });

    document.addEventListener("pointercancel", () => { pointer = null; });

    pauseButton.addEventListener("click", () => {
      togglePause();
      pauseButton.blur();
    });

    soundButton.addEventListener("click", () => {
      toggleSound();
      soundButton.blur();
    });

    // Pause automatically when the player switches tabs or apps.
    function interrupt() {
      game.keys.left = game.keys.right = false;
      pause();
    }
    document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); });
    window.addEventListener("blur", interrupt);

    // ---- Animation loop ----
    function resize() {
      const ratio = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * ratio);
      const h = Math.round(canvas.clientHeight * ratio);
      if (w && h && (canvas.width !== w || canvas.height !== h)) {
        canvas.width = w;
        canvas.height = h;
      }
    }

    function frame(time) {
      // Cap the gap so a stalled tab doesn't make things jump.
      const seconds = Math.min((time - lastTime) / 1000, .05);
      lastTime = time;
      if (state === "playing") rules.update(seconds);
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      ctx.clearRect(0, 0, width, height);
      rules.draw(ctx, time);
      requestAnimationFrame(frame);
    }

    new ResizeObserver(resize).observe(canvas);
    window.addEventListener("resize", resize);

    showSound();
    newRound();
    showOverlay("READY?", intro);
    resize();
    requestAnimationFrame((time) => { lastTime = time; frame(time); });
  }

  return { start, sprite, pixelSprite, label, clamp };
})();
