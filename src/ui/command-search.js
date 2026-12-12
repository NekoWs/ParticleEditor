import { t } from '../i18n/i18n.js';
import { filterActions } from '../state/preview-range.js';
import { removeAfterFade } from './motion.js';

export function openCommandSearch(actions) {
  const dialog = document.createElement('dialog');
  dialog.className = 'command-dialog';
  const field = document.createElement('input');
  field.type = 'search';
  field.placeholder = t('studio.find');
  field.setAttribute('aria-label', field.placeholder);
  field.setAttribute('role', 'combobox');
  field.setAttribute('aria-expanded', 'true');
  field.setAttribute('aria-controls', 'studio-options');
  const list = document.createElement('div');
  list.id = 'studio-options';
  list.className = 'command-options';
  list.setAttribute('role', 'listbox');
  let matches, index;
  const activate = (i, scroll) => {
    if (!matches.length) return;
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = (i + matches.length) % matches.length;
    const option = list.children[index];
    option.setAttribute('aria-selected', 'true');
    field.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  };
  const run = i => {
    if (!matches[i]) return;
    dialog.close();
    matches[i].run();
  };
  const draw = () => {
    matches = filterActions(actions, field.value);
    list.replaceChildren();
    field.removeAttribute('aria-activedescendant');
    if (!matches.length) {
      const empty = document.createElement('p');
      empty.textContent = t('studio.noResults');
      list.append(empty);
      return;
    }
    matches.forEach(({ name, group, detail }, i) => {
      const option = document.createElement('div');
      option.className = 'command-option';
      option.id = 'command-' + i;
      option.setAttribute('role', 'option');
      for (const [tag, text] of [['em', group], ['span', name], ['small', detail]]) {
        const child = document.createElement(tag);
        child.textContent = text || '';
        option.append(child);
      }
      option.addEventListener('pointermove', () => activate(i, false));
      option.addEventListener('pointerdown', e => e.preventDefault());
      option.addEventListener('click', () => run(i));
      list.append(option);
    });
    list.scrollTop = 0;
    activate(0, false);
  };
  field.addEventListener('input', draw);
  dialog.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') dialog.close();
    else if (e.key === 'ArrowDown') activate(index + 1, true);
    else if (e.key === 'ArrowUp') activate(index - 1, true);
    else if (e.key === 'Enter') run(index);
    else return;
    e.preventDefault();
  });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    dialog.inert = true;
    list.removeAttribute('id');
    for (const option of list.children) option.removeAttribute('id');
    void removeAfterFade(dialog);
  }, { once: true });
  dialog.append(field, list);
  document.body.append(dialog);
  draw();
  dialog.showModal();
  field.focus();
}
