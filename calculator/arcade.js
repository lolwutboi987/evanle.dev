/* Catalog UI. Game files are loaded only by play.html, never as card previews. */

(() => {
  const games = Array.isArray(window.GAME_CATALOG) ? window.GAME_CATALOG : [];
  const grid = document.getElementById('game-grid');
  const search = document.getElementById('game-search');
  const filters = document.getElementById('category-filters');
  const resultCount = document.getElementById('result-count');
  const emptyState = document.getElementById('empty-state');
  const randomButton = document.getElementById('random-game');
  let category = 'all';

  document.getElementById('game-total').textContent = String(games.length);

  const categories = ['all', ...new Set(games.map((game) => game.category))];
  categories.forEach((name) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-button';
    button.textContent = `[ ${name} ]`;
    button.dataset.category = name;
    button.setAttribute('aria-pressed', String(name === category));
    button.addEventListener('click', () => {
      category = name;
      filters.querySelectorAll('button').forEach((item) => {
        item.setAttribute('aria-pressed', String(item.dataset.category === category));
      });
      render();
    });
    filters.append(button);
  });

  function initials(name) {
    const words = name.match(/[a-z0-9]+/gi) || ['game'];
    if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
    return words.slice(0, 3).map((word) => word[0]).join('').toUpperCase();
  }

  function visibleGames() {
    const term = search.value.trim().toLowerCase();
    return games.filter((game) => {
      const inCategory = category === 'all' || game.category === category;
      const inSearch = !term || `${game.name} ${game.category} ${game.slug}`.toLowerCase().includes(term);
      return inCategory && inSearch;
    });
  }

  function render() {
    const visible = visibleGames();
    const fragment = document.createDocumentFragment();
    grid.replaceChildren();
    resultCount.textContent = `${visible.length} / ${games.length} games`;
    emptyState.hidden = visible.length !== 0;

    visible.forEach((game, index) => {
      const card = document.createElement('a');
      card.className = 'game-card';
      card.href = `play.html?tool=${encodeURIComponent(game.slug)}`;
      card.setAttribute('aria-label', `Play ${game.name}`);

      const number = document.createElement('span');
      number.className = 'game-number';
      number.textContent = String(index + 1).padStart(3, '0');
      number.setAttribute('aria-hidden', 'true');

      const mark = document.createElement('span');
      mark.className = 'game-mark';
      mark.textContent = initials(game.name);
      mark.setAttribute('aria-hidden', 'true');

      const copy = document.createElement('span');
      copy.className = 'game-card-copy';
      const name = document.createElement('span');
      name.className = 'game-name';
      name.textContent = game.name;
      const genre = document.createElement('span');
      genre.className = 'game-category';
      genre.textContent = game.local ? `${game.category} / local` : game.category;
      copy.append(name, genre);

      const arrow = document.createElement('span');
      arrow.className = 'game-arrow';
      arrow.textContent = '->';
      arrow.setAttribute('aria-hidden', 'true');

      card.append(number, mark, copy, arrow);
      fragment.append(card);
    });
    grid.append(fragment);
  }

  search.addEventListener('input', render);

  randomButton.addEventListener('click', () => {
    const visible = visibleGames();
    if (!visible.length) return;
    const game = visible[Math.floor(Math.random() * visible.length)];
    window.location.href = `play.html?tool=${encodeURIComponent(game.slug)}`;
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && document.activeElement !== search) {
      event.preventDefault();
      search.focus();
    }
    if (event.key === 'Escape' && document.activeElement === search) {
      search.value = '';
      search.blur();
      render();
    }
  });

  render();
})();
