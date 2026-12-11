/* Load exactly one validated catalog entry into the player iframe. */

const PROXY_BASE = 'https://solver.evanle.dev/p/';

(() => {
  const games = Array.isArray(window.GAME_CATALOG) ? window.GAME_CATALOG : [];
  const slug = new URLSearchParams(window.location.search).get('tool');
  const game = games.find((entry) => entry.slug === slug);
  const frame = document.getElementById('game-frame');
  const loading = document.getElementById('player-loading');
  const error = document.getElementById('player-error');
  const source = document.getElementById('player-source');

  document.getElementById('fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.getElementById('player-main').requestFullscreen();
      }
    } catch (_) {
      // Some mobile browsers do not expose the Fullscreen API.
    }
  });

  if (!game) {
    loading.hidden = true;
    error.hidden = false;
    document.getElementById('player-error-message').textContent = 'No game matches this link.';
    document.getElementById('fullscreen').hidden = true;
    return;
  }

  document.getElementById('player-title').textContent = game.name;
  document.title = `${game.name} — Calculator`;

  if (game.local) {
    source.href = game.url;
    source.textContent = '[ direct ]';
    source.target = '_blank';
    source.rel = 'noopener';
  } else {
    source.href = game.url.replace(/\/game\.html$/, '/');
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
  }

  if (game.unofficial) {
    document.body.classList.add('has-notice');
    document.getElementById('polytrack-notice').hidden = false;
  }

  frame.addEventListener('load', () => {
    loading.hidden = true;
    frame.hidden = false;
    try {
      frame.focus();
    } catch (_) {
      // Focusing is a convenience; the game remains usable after a click.
    }
  }, { once: true });

  frame.addEventListener('error', () => {
    loading.hidden = true;
    error.hidden = false;
    document.getElementById('player-error-message').textContent =
      `${game.name} did not load. Use [ source ] to open its host directly.`;
  }, { once: true });

  // Remote games load through the solver.evanle.dev proxy so school filters
  // that block github.io never see the game host. Local builds load directly.
  frame.src = game.local ? game.url : PROXY_BASE + game.url;
})();
