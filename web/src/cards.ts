/**
 * On a phone, a table becomes one card per row (see `.cards` in style.css). The headings then disappear, so each cell carries its own.
 * Goes on the box that scrolls: `<div className="scroll" ref={cards}>`.
 */
export function cards(box: HTMLElement | null) {
  if (!box) return;
  box.classList.add('cards');
  const label = () => {
    for (const table of box.querySelectorAll('table')) {
      const heads = [...(table.tHead?.rows[0]?.cells ?? [])];
      for (const row of table.tBodies[0]?.rows ?? []) [...row.cells].forEach((cell, i) => {
        const head = heads[i];
        if (!head) return;
        cell.dataset.label = cell.textContent || cell.querySelector('input, button, img') ? head.textContent ?? '' : '';
        // The amount that people look for stays beside the name.
        cell.toggleAttribute('data-key', head.classList.contains('key'));
      });
    }
    // Reached with the keyboard when it scrolls.
    if (box.scrollWidth > box.clientWidth || box.scrollHeight > box.clientHeight) box.tabIndex = 0; else box.removeAttribute('tabindex');
  };
  const changes = new MutationObserver(label), size = new ResizeObserver(label);
  changes.observe(box, { childList: true, subtree: true });
  size.observe(box);
  label();
  return () => { changes.disconnect(); size.disconnect(); };
}
