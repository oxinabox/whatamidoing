// Picks a look: sets data-look on <html> and points one stylesheet link at css/themes/<id>.css.
export function applyTheme(id = 'brightflow', doc = globalThis.document) {
  doc.documentElement.setAttribute('data-look', id);
  let link = doc.getElementById('theme-css');
  if (!link) {
    link = doc.createElement('link');
    link.id = 'theme-css';
    link.rel = 'stylesheet';
    doc.head.append(link);
  }
  link.href = `css/themes/${id}.css`;
  return link;
}
