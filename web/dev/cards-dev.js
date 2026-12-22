/* global document */
import { renderCard } from '../cards.js';
import { cases } from './cards-cases.js';

for (const listId of ['light', 'dark']) {
  const list = document.getElementById(listId);
  for (const { note, node } of cases) {
    const item = document.createElement('li');
    item.className = 'case';
    const caption = document.createElement('p');
    caption.className = 'note';
    caption.append(`${note}: `);
    const code = document.createElement('code');
    code.textContent = node.id;
    caption.append(code);
    item.append(renderCard(node), caption);
    list.append(item);
  }
}
