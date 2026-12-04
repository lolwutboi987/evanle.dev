/* Calculator hub — game list, search, proxy, and iframe previews.
   Pure front end, no build step. Proxy base is configurable so game
   traffic can be routed through evanle.dev to bypass firewall blocks. */

/* ── Configuration ─────────────────────────────────────────── */

/* Public CORS proxy used when proxy mode is on. Swap in another
   service if this one goes down, or run your own and put its URL here. */
const PROXY_BASE = 'https://api.allorigins.win/raw?url=';

/* Game list. Add or replace entries — each game needs a playable URL. */
const GAMES = [
  {
    id: 'polytrack',
    name: 'Polytrack',
    category: 'Racing',
    url: 'https://polytrack.io',
    desc: 'Low-poly racing. Build a track, then race it.'
  },
  {
    id: 'slope',
    name: 'Slope',
    category: 'Arcade',
    url: 'https://slope-game.io',
    desc: 'Endless downhill runner. Stay on the track.'
  },
  {
    id: 'run3',
    name: 'Run 3',
    category: 'Platformer',
    url: 'https://run3.game',
    desc: 'Run through space tunnels. Watch the holes.'
  },
  {
    id: 'basket-random',
    name: 'Basket Random',
    category: 'Sports',
    url: 'https://www.basketrandomgame.com/',
    desc: 'Two-button basketball with random physics.'
  },
  {
    id: 'twentyfortyeight',
    name: '2048',
    category: 'Puzzle',
    url: 'https://2048game.com',
    desc: 'Slide tiles, merge numbers, reach 2048.'
  },
  {
    id: 'snake',
    name: 'Snake',
    category: 'Arcade',
    url: 'https://snake-game.io',
    desc: 'Classic snake. Eat, grow, survive.'
  }
];

/* ── Elements ──────────────────────────────────────────────── */

const grid = document.getElementById('game-grid');
const search = document.getElementById('game-search');
const proxyToggle = document.getElementById('proxy-mode');
const note = document.getElementById('game-note');

let games = GAMES;

/* ── Proxy URL ─────────────────────────────────────────────── */

/* Build the URL used for a game iframe. Direct by default; when
   proxy mode is on, route through the public CORS proxy so the
   network only sees traffic to evanle.dev. */
function gameUrl(game, proxied) {
  if (!proxied) return game.url;
  return PROXY_BASE + encodeURIComponent(game.url);
}

/* ── Rendering ─────────────────────────────────────────────── */

function render() {
  const term = search.value.toLowerCase();
  const filtered = games.filter(g =>
    g.name.toLowerCase().includes(term) ||
    g.category.toLowerCase().includes(term) ||
    g.desc.toLowerCase().includes(term)
  );
  const proxied = proxyToggle.checked;

  grid.innerHTML = '';

  if (filtered.length === 0) {
    const empty = document.createElement('p');
    empty.textContent = 'No games match.';
    empty.style.opacity = '0.5';
    empty.style.fontSize = '12px';
    grid.append(empty);
    return;
  }

  note.textContent = proxied
    ? 'Games are proxied through evanle.dev (iframe src rewritten). Toggle off to load directly.'
    : 'Games load directly in an iframe. Toggle proxy on to route through evanle.dev.';

  filtered.forEach(game => {
    const tile = document.createElement('article');
    tile.className = 'game-tile';

    const frame = document.createElement('div');
    frame.className = 'frame';

    const name = document.createElement('h3');
    name.textContent = game.name;

    const cat = document.createElement('span');
    cat.className = 'game-category';
    cat.textContent = game.category;

    const desc = document.createElement('p');
    desc.textContent = game.desc;

    const preview = document.createElement('div');
    preview.className = 'game-preview';

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-forms');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('aria-label', 'Preview for ' + game.name);
    preview.append(iframe);

    const fallback = document.createElement('div');
    fallback.className = 'game-unavailable';
    fallback.hidden = true;
    const fallbackMsg = document.createElement('p');
    fallbackMsg.textContent = 'Preview won’t load here.';
    fallback.append(fallbackMsg);
    const openLink = document.createElement('a');
    openLink.href = game.url;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.textContent = '[ open in new tab → ]';
    fallback.append(openLink);
    preview.append(fallback);

    const actions = document.createElement('div');
    actions.className = 'game-actions';

    const playBtn = document.createElement('button');
    playBtn.className = 'game-btn game-btn--open';
    playBtn.type = 'button';
    playBtn.textContent = '[ play → ]';
    playBtn.addEventListener('click', () => {
      window.open(game.url, '_blank');
    });

    actions.append(playBtn);

    frame.append(name, cat, desc, preview, fallback, actions);
    tile.append(frame);
    grid.append(tile);

    loadPreview(iframe, fallback, game, proxied);
  });
}

/* ── Preview loading ───────────────────────────────────────── */

async function loadPreview(iframe, fallback, game, proxied) {
  const url = gameUrl(game, proxied);

  if (!proxied) {
    iframe.src = url;
    iframe.onload = () => { fallback.hidden = true; };
    iframe.onerror = () => {
      iframe.hidden = true;
      fallback.hidden = false;
    };
    return;
  }

  /* Proxied: fetch HTML through the proxy, then inject via srcdoc
     so relative-origin restrictions don't block the preview. */
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('proxy responded ' + response.status);
    const html = await response.text();
    iframe.srcdoc = html;
    iframe.hidden = false;
    fallback.hidden = true;
  } catch (error) {
    iframe.hidden = true;
    fallback.hidden = false;
  }
}

/* ── Search + proxy toggle ─────────────────────────────────── */

search.addEventListener('input', render);
proxyToggle.addEventListener('change', render);

/* ── Boot ──────────────────────────────────────────────────── */

render();
