/**
 * Rendu Markdown léger pour l’aperçu dans l’éditeur.
 * Sous-ensemble volontairement petit : titres (# à ###), gras,
 * italique, barré, code inline et blocs de code, listes à puces /
 * numérotées, cases à cocher (- [ ] / - [x]), citations, séparateurs
 * et liens http(s)/mailto.
 * Sécurité : tout le texte est échappé avant application des règles,
 * donc aucun HTML injecté ne peut passer ; les liens aux schémas
 * dangereux (javascript:, data:…) restent du texte brut.
 * Les cases à cocher portent data-line (index de ligne source) pour
 * que l’éditeur puisse basculer l’état dans le texte d’origine.
 */

export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function renderInline(escaped) {
  // Code inline d’abord, mis de côté pour ne pas y appliquer le reste.
  const codeSpans = [];
  let out = escaped.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(code);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  out = out
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(^|[\s(])_([^_]+)_/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codeSpans[Number(i)]}</code>`);
}

export function renderMarkdown(source) {
  const lines = String(source ?? '').split('\n');
  const html = [];
  let list = null; // 'ul' | 'ol' | null
  let inCode = false;
  const codeLines = [];
  const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };

  lines.forEach((raw, index) => {
    if (raw.trimStart().startsWith('```')) {
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines.length = 0;
        inCode = false;
      } else { closeList(); inCode = true; }
      return;
    }
    if (inCode) { codeLines.push(raw); return; }

    const line = raw.trimEnd();
    if (!line.trim()) { closeList(); return; }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length + 2; // # -> h3 dans le dialogue
      html.push(`<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`);
      return;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { closeList(); html.push('<hr>'); return; }

    const task = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      if (list !== 'ul') { closeList(); html.push('<ul class="md-tasks">'); list = 'ul'; }
      const checked = task[1].toLowerCase() === 'x';
      html.push(`<li class="md-task"><label><input type="checkbox" data-line="${index}"${checked ? ' checked' : ''}> ${renderInline(escapeHtml(task[2]))}</label></li>`);
      return;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (list !== 'ul') { closeList(); html.push('<ul>'); list = 'ul'; }
      html.push(`<li>${renderInline(escapeHtml(bullet[1]))}</li>`);
      return;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      if (list !== 'ol') { closeList(); html.push('<ol>'); list = 'ol'; }
      html.push(`<li>${renderInline(escapeHtml(numbered[1]))}</li>`);
      return;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeList();
      html.push(`<blockquote>${renderInline(escapeHtml(quote[1]))}</blockquote>`);
      return;
    }
    closeList();
    html.push(`<p>${renderInline(escapeHtml(line))}</p>`);
  });
  if (inCode) html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  closeList();
  return html.join('\n');
}
