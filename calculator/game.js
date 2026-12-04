/* Shared runtime for evanle.dev arcade games.
   Handles theme, high scores, restart, and the lobby <-> game message channel. */

(() => {
  const root = document.documentElement;
  const slug = document.body.dataset.game || 'unknown';
  const title = document.body.dataset.title || slug;

  const BEST_KEY = `arcade.best.${slug}`;
  const PLAYS_KEY = `arcade.plays.${slug}`;
  const THEME_KEY = 'theme';

  const readNumber = (key) => {
    try {
      const value = Number.parseInt(localStorage.getItem(key) || '0', 10);
      return Number.isFinite(value) ? value : 0;
    } catch (error) {
      return 0;
    }
  };

  const writeNumber = (key, value) => {
    try {
      localStorage.setItem(key, String(value));
    } catch (error) {
      // Private browsing can block writes; the game still plays.
    }
  };

  let best = readNumber(BEST_KEY);
  let score = 0;

  const scoreEl = document.getElementById('score');
  const bestEl = document.getElementById('best');

  const send = (message) => {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  };

  const renderHud = () => {
    if (scoreEl) scoreEl.textContent = String(score);
    if (bestEl) bestEl.textContent = String(best);
  };

  const recordPlay = () => {
    writeNumber(PLAYS_KEY, readNumber(PLAYS_KEY) + 1);
  };

  /* ── theme ──────────────────────────────────────── */

  const applyTheme = (theme) => {
    if (theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
    } else {
      root.removeAttribute('data-theme');
    }
  };

  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark') applyTheme('dark');
    else if (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches) applyTheme('dark');
  } catch (error) {
    // Browsing with storage disabled should not block the game.
  }

  const themeButton = document.getElementById('theme-toggle');
  const labelTheme = () => {
    if (!themeButton) return;
    const isDark = root.getAttribute('data-theme') === 'dark';
    themeButton.textContent = isDark ? 'light' : 'dark';
    themeButton.setAttribute('aria-pressed', String(isDark));
    themeButton.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  };

  if (themeButton) {
    labelTheme();
    themeButton.addEventListener('click', () => {
      const isDark = root.getAttribute('data-theme') === 'dark';
      const next = isDark ? 'light' : 'dark';
      applyTheme(next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (error) {
        // The page still switches theme when storage is unavailable.
      }
      labelTheme();
      document.dispatchEvent(new CustomEvent('arcade:theme'));
    });
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'arcade:theme') return;
    applyTheme(data.theme === 'dark' ? 'dark' : 'light');
    labelTheme();
    document.dispatchEvent(new CustomEvent('arcade:theme'));
  });

  /* ── public API ─────────────────────────────────── */

  const colors = () => {
    const styles = getComputedStyle(root);
    return {
      ink: styles.getPropertyValue('--ink').trim() || '#000000',
      paper: styles.getPropertyValue('--paper').trim() || '#ffffff',
    };
  };

  const drawGlyphs = (ctx, glyphs, cell, originX = 0, originY = 0) => {
    ctx.textBaseline = 'top';
    ctx.fillStyle = colors().ink;
    glyphs.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        const char = row[x];
        if (char === ' ' || char === '·') continue;
        ctx.fillText(char, originX + x * cell, originY + y * cell);
      }
    });
  };

  const setupCanvas = (canvas, cols, rows, cell = 16) => {
    canvas.width = cols * cell;
    canvas.height = rows * cell;
    canvas.style.aspectRatio = `${cols} / ${rows}`;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const fontSize = Math.round(cell * 0.86);
    ctx.font = `${fontSize}px "IBM Plex Mono", "Courier New", monospace`;

    const clear = () => {
      ctx.fillStyle = colors().paper;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    };

    const redraw = () => {
      clear();
      if (typeof draw === 'function') draw();
    };

    let draw = null;

    clear();
    document.addEventListener('arcade:theme', () => {
      ctx.fillStyle = colors().ink;
      redraw();
    });

    return {
      ctx,
      cell,
      cols,
      rows,
      clear,
      redraw,
      setDraw(fn) {
        draw = fn;
        redraw();
      },
      glyphs(glyphs, originX = 0, originY = 0) {
        drawGlyphs(ctx, glyphs, cell, originX, originY);
      },
      text(value, x, y, options = {}) {
        ctx.fillStyle = options.color || colors().ink;
        ctx.font = options.font || `${Math.round(cell * 0.86)}px "IBM Plex Mono", "Courier New", monospace`;
        ctx.fillText(value, x * cell, y * cell);
      },
    };
  };

  const overlay = (stage, options = {}) => {
    const existing = stage.querySelector('.game-overlay');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.className = 'game-overlay';

    const heading = document.createElement('h2');
    heading.textContent = options.title || 'Game over';
    panel.append(heading);

    if (options.message) {
      const text = document.createElement('p');
      text.textContent = options.message;
      panel.append(text);
    }

    const actions = document.createElement('div');
    actions.className = 'game-overlay__actions';

    (options.buttons || [{ label: 'Play again' }]).forEach((button, index) => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = `game-btn${index === 0 ? ' game-btn--primary' : ''}`;
      element.textContent = button.label;
      element.addEventListener('click', () => {
        if (button.action) button.action();
      });
      actions.append(element);
    });

    panel.append(actions);
    stage.append(panel);
    const first = panel.querySelector('button');
    if (first) first.focus();
    return panel;
  };

  const clearOverlay = (stage) => {
    const panel = stage.querySelector('.game-overlay');
    if (panel) panel.remove();
  };

  window.Arcade = {
    slug,
    title,
    get score() {
      return score;
    },
    get best() {
      return best;
    },
    setScore(value) {
      const next = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
      if (next === score) return;
      score = next;
      if (score > best) {
        // eslint-disable-next-line no-param-reassign
        best = score;
        writeNumber(BEST_KEY, best);
      }
      renderHud();
      document.dispatchEvent(new CustomEvent('arcade:score', { detail: { score, best } }));
      send({ type: 'arcade:score', slug, title, score, best });
    },
    colors,
    setupCanvas,
    overlay,
    clearOverlay,
    recordPlay,
    ready: document.fonts ? document.fonts.ready : Promise.resolve(),
  };

  /* ── restart button ─────────────────────────────── */

  const restartButton = document.getElementById('restart');
  if (restartButton) {
    restartButton.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('arcade:restart'));
    });
  }

  renderHud();
  recordPlay();
  send({ type: 'arcade:opened', slug, title, best });
})();
