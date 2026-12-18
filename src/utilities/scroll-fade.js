(() => {
  const selector = '.home-shortcuts, .queue-list, .mini-queue-list, .home-settings, .video-grid, .playlist-choices, .track-menu, .photos-library, .video-folder-list, .photo-folder-list';
  document.querySelectorAll(selector).forEach(element => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const canScroll = element.scrollHeight > element.clientHeight + 1;
      const fadeTop = canScroll && element.scrollTop > 1;
      const fadeBottom = canScroll && element.scrollTop + element.clientHeight < element.scrollHeight - 1;
      element.classList.toggle('scroll-edge-fade', fadeTop || fadeBottom);
      element.classList.toggle('scroll-fade-top', fadeTop);
      element.classList.toggle('scroll-fade-bottom', fadeBottom);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    element.addEventListener('scroll', schedule, { passive: true });
    new ResizeObserver(schedule).observe(element);
    new MutationObserver(schedule).observe(element, { childList: true, subtree: true, characterData: true });
    update();
  });

  // Horizontal filter/folder strips: fade the edge when there is more content
  // off-screen to that side. Watches for strips that are rendered later.
  const horizontalSelector = '.photos-chips, .cx-chips';
  const bound = new WeakSet();
  const bindHorizontal = element => {
    if (bound.has(element)) return;
    bound.add(element);
    let frame = 0;
    const update = () => {
      frame = 0;
      const canScroll = element.scrollWidth > element.clientWidth + 1;
      const fadeLeft = canScroll && element.scrollLeft > 1;
      const fadeRight = canScroll && element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      element.classList.toggle('scroll-x-fade-left', fadeLeft);
      element.classList.toggle('scroll-x-fade-right', fadeRight);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    element.addEventListener('scroll', schedule, { passive: true });
    new ResizeObserver(schedule).observe(element);
    new MutationObserver(schedule).observe(element, { childList: true, subtree: true, characterData: true, attributes: true });
    update();
  };
  const scanHorizontal = root => {
    if (!root || root.nodeType !== 1) return;
    if (root.matches(horizontalSelector)) bindHorizontal(root);
    root.querySelectorAll(horizontalSelector).forEach(bindHorizontal);
  };
  document.querySelectorAll(horizontalSelector).forEach(bindHorizontal);
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) scanHorizontal(node);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
