(() => {
  const shelfSelector = '.recommendation-section .recommendation-shelf:not(.is-horizontal)';
  let frame = 0;
  const heights = new WeakMap();
  const widths = new WeakMap();
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; arrangeAll(); }); };
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    let changed = false;
    for (const entry of entries) {
      const node = entry.target;
      if (node.matches(shelfSelector)) {
        const width = Math.round(entry.contentRect.width);
        if (widths.get(node) !== width) { widths.set(node, width); changed = true; }
      } else {
        const height = Math.ceil(entry.contentRect.height);
        if (heights.get(node) !== height) { heights.set(node, height); changed = true; }
      }
    }
    if (changed) schedule();
  }) : null;
  const observed = new Set();
  function watch(node) {
    if (observer && !observed.has(node)) { observer.observe(node); observed.add(node); }
  }
  function makeAd(row, height) {
    const box = document.createElement('div');
    box.className = 'shelf-fill-ad';
    box.style.height = height + 'px';
    const link = document.createElement('a');
    link.className = 'shelf-fill-ad-link';
    try {
      const url = new URL(row.link || '', location.href);
      if (row.link && (url.protocol === 'https:' || url.protocol === 'http:')) {
        link.href = url.href;
      }
    } catch (_) {}
    const media = document.createElement(row.media_type === 'video' ? 'video' : 'img');
    media.src = row.media_url;
    if (media.tagName === 'VIDEO') {
      media.muted = true; media.autoplay = true; media.loop = true; media.playsInline = true;
    } else {
      media.alt = row.alt || row.title || 'Advertisement';
      media.loading = 'lazy';
      media.onerror = () => { box.hidden = true; };
    }
    const label = document.createElement('span');
    label.className = 'shelf-fill-ad-label'; label.textContent = 'Ad';
    link.append(media, label); box.append(link);
    return box;
  }
  function arrange(shelf) {
    watch(shelf);
    if (!shelf.getBoundingClientRect().width) return;
    shelf.querySelectorAll(':scope > .shelf-fill-ad').forEach(node => node.remove());
    const cards = [...shelf.querySelectorAll(':scope > .recommendation-card-wrap')];
    if (!cards.length) { shelf.classList.remove('is-packed'); return; }
    shelf.classList.add('is-packed');
    const columns = Number(getComputedStyle(shelf).getPropertyValue('--packed-columns')) || 2;
    const gap = parseFloat(getComputedStyle(shelf).columnGap) || 8;
    const ends = Array(columns).fill(0);
    const sizes = cards.map(card => {
      watch(card);
      const height = Math.ceil(card.getBoundingClientRect().height);
      heights.set(card, height);
      return height;
    });
    cards.forEach((card, index) => {
      const col = ends.indexOf(Math.min(...ends));
      const height = sizes[index];
      card.style.gridColumn = String(col + 1);
      card.style.gridRow = (ends[col] + 1) + ' / span ' + Math.max(1, height + gap);
      ends[col] += height + gap;
    });
    const category = window.aleeShelfCategory?.() || 'all';
    const ads = (window.aleeShelfAdRows || []).filter(row =>
      row.media_url && (!row.target_category || row.target_category === 'all' || row.target_category === category)
    );
    if (!ads.length) return;
    const limit = Math.max(...ends);
    const width = cards[0].getBoundingClientRect().width;
    const minimum = Math.max(120, Math.round(width * 0.55));
    let adIndex = 0;
    for (let col = 0; col < columns; col++) {
      let space = limit - ends[col];
      while (space >= minimum + gap && adIndex < 12) {
        const height = Math.min(Math.round(width * 1.15), Math.floor(space - gap));
        if (height < minimum) break;
        const ad = makeAd(ads[adIndex % ads.length], height);
        ad.style.gridColumn = String(col + 1);
        ad.style.gridRow = (ends[col] + 1) + ' / span ' + (height + gap);
        shelf.append(ad);
        ends[col] += height + gap;
        space = limit - ends[col];
        adIndex++;
      }
    }
  }
  function arrangeAll() { 
    for (const node of observed) {
      if (!node.isConnected) { observer?.unobserve(node); observed.delete(node); }
    }
    document.querySelectorAll(shelfSelector).forEach(arrange);
  }
  window.aleeShelfAds = { refresh: schedule };
  window.addEventListener('resize', schedule, { passive: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule, { once: true });
  else schedule();
})();