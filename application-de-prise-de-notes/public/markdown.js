/**
 * Rendu Markdown léger pour l’aperçu dans l’éditeur.
 * Sous-ensemble volontairement petit : titres (# à ###), gras,
 * italique, barré, code inline et blocs de code, listes à puces /
 * numérotées, cases à cocher (- [ ] / - [x]), citations, séparateurs,
 * tableaux et liens http(s)/mailto.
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

/**
 * Liens [texte](url) : balayage manuel plutôt qu’une regex, pour
 * accepter les parenthèses équilibrées dans l’URL (ex. Wikipédia :
 * https://fr.wikipedia.org/wiki/Paris_(homonymie)). Le remplaçant
 * reçoit (label, url) et renvoie le remplacement, ou null pour
 * laisser le texte tel quel (URL invalide ou parenthèses non
 * équilibrées). Les URL autorisées restent http(s) et mailto.
 */
function replaceMarkdownLinks(text, replacer) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('[', i);
    if (open === -1) { out += text.slice(i); break; }
    const closeText = text.indexOf('](', open + 1);
    if (closeText === -1) { out += text.slice(i); break; }
    const urlStart = closeText + 2;
    let depth = 1;
    let j = urlStart;
    let broken = false;
    while (j < text.length && depth > 0) {
      const ch = text[j];
      if (ch === ' ' || ch === '\n' || ch === '\t') { broken = true; break; }
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      j++;
    }
    if (broken || depth !== 0) { out += text.slice(i, closeText + 2); i = closeText + 2; continue; }
    const label = text.slice(open + 1, closeText);
    const url = text.slice(urlStart, j - 1);
    const replacement = label && /^(https?:\/\/|mailto:)\S+$/.test(url) ? replacer(label, url) : null;
    if (replacement === null) { out += text.slice(i, closeText + 2); i = closeText + 2; continue; }
    out += text.slice(i, open) + replacement;
    i = j;
  }
  return out;
}

/**
 * Références d’images de notes : `![légende](notave-image:<id>)`.
 * Le binaire vit côté serveur (table note_images) et n’est servi
 * qu’avec une session ayant accès à la note ; le rendu construit
 * donc l’URL de l’API à partir de l’identifiant de la note ouverte.
 * Aucune autre source d’image n’est rendue : une URL distante ou un
 * data: URI dans le Markdown reste du texte (pas de pixel de suivi,
 * CSP img-src 'self' de toute façon).
 */
const IMAGE_REF = /!\[([^\]]*)\]\(notave-image:(\d{1,18})\)/g;

export function parseImageRefs(source) {
  const refs = [];
  for (const match of String(source ?? '').matchAll(IMAGE_REF)) {
    refs.push({ alt: match[1], id: Number(match[2]) });
  }
  return refs;
}

function imageUrl(noteId, imageId) {
  return `/api/notes/${noteId}/images/${imageId}`;
}

function renderInline(escaped, noteId = null) {
  // Code inline d’abord, mis de côté pour ne pas y appliquer le reste.
  // Le marqueur porte un nonce aléatoire par rendu : une séquence
  // littérale « NUL + chiffres + NUL » dans le corps ne peut plus
  // être confondue avec un marqueur (elle affichait « undefined »).
  const codeSpans = [];
  const nonce = Math.random().toString(36).slice(2, 10);
  let out = escaped.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(code);
    return `\u0000${nonce}:${codeSpans.length - 1}\u0000`;
  });
  out = replaceMarkdownLinks(out,
    (label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  // Images inline (référence au milieu d’un paragraphe) : rendues
  // après les liens, dont le motif ne reconnaît pas notave-image:.
  // Le texte est déjà échappé, l’alt est donc sûr en attribut.
  if (noteId) {
    out = out.replace(IMAGE_REF, (_, alt, id) =>
      `<img class="note-inline-img" src="${imageUrl(noteId, id)}" alt="${alt}" data-image-id="${id}" loading="lazy" tabindex="0" role="button">`);
  }
  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(^|[\s(])_([^_]+)_/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return out.replace(new RegExp(`\\u0000${nonce}:(\\d+)\\u0000`, 'g'), (_, i) => `<code>${codeSpans[Number(i)]}</code>`);
}

/**
 * Barre d’outils Markdown de l’éditeur : transformation pure du
 * texte, sans accès au DOM, pour rester testable unitairement.
 * applyMarkdownAction(text, start, end, action, placeholders)
 * renvoie { text, selectionStart, selectionEnd }.
 *
 * Comportements repris du prototype Material 3 :
 * - gras/italique/barré/code : enveloppe la sélection, sinon
 *   insère le marqueur avec un texte à remplacer (sélectionné) ;
 * - titres H1/H2/H3, listes, tâches, citation : préfixe appliqué
 *   ligne par ligne, préfixe existant retiré d’abord ; sur une
 *   ligne vide, le préfixe seul (ou « # Titre » pour les titres) ;
 * - liste numérotée : 1., 2., … par ligne ;
 * - lien, trois cas : sélection = URL → [texte du lien](URL) avec
 *   le texte sélectionné ; sélection = texte → [texte](https://)
 *   avec l’URL sélectionnée ; sans sélection → [texte du lien]
 *   (https://) avec le texte sélectionné ;
 * - bloc de code : enveloppe la sélection, sinon insère
 *   ```\ncode\n``` avec « code » sélectionné ;
 * - séparateur : « --- » entouré de sauts de ligne (un saut ajouté
 *   si le curseur n’est pas en début de ligne).
 */
function wrapSelection(source, start, end, before, after, placeholder) {
  const sel = source.slice(start, end);
  if (sel) {
    return {
      text: source.slice(0, start) + before + sel + after + source.slice(end),
      selectionStart: start + before.length,
      selectionEnd: end + before.length,
    };
  }
  return {
    text: source.slice(0, start) + before + placeholder + after + source.slice(end),
    selectionStart: start + before.length,
    selectionEnd: start + before.length + placeholder.length,
  };
}

const STRIP_LINE_PREFIX = /^(?:#{1,6}\s+|>\s?|\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.)]\s+))/;

function mapLines(source, start, end, transform) {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = source.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = source.length;
  // Sélection qui se termine en début de ligne : la ligne suivante
  // (vide) ne fait pas partie de la sélection.
  if (end > start && source[end - 1] === '\n') lineEnd = end - 1;
  const before = source.slice(0, lineStart);
  const after = source.slice(lineEnd);
  const mapped = source.slice(lineStart, lineEnd).split('\n').map(transform).join('\n');
  return {
    text: before + mapped + after,
    selectionStart: lineStart,
    selectionEnd: lineStart + mapped.length,
  };
}

export function applyMarkdownAction(text, start, end, action, ph = {}) {
  const source = String(text ?? '');
  const placeholders = {
    bold: 'bold text', italic: 'italic text', strike: 'struck text',
    title: 'Heading', code: 'code', linkText: 'link text', linkUrl: 'https://',
    ...ph,
  };
  const sel = source.slice(start, end);

  switch (action) {
    case 'bold': return wrapSelection(source, start, end, '**', '**', placeholders.bold);
    case 'italic': return wrapSelection(source, start, end, '*', '*', placeholders.italic);
    case 'strike': return wrapSelection(source, start, end, '~~', '~~', placeholders.strike);
    case 'code': return wrapSelection(source, start, end, '`', '`', placeholders.code);
    case 'h1': case 'h2': case 'h3': {
      const level = Number(action[1]);
      const prefix = '#'.repeat(level);
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LINE_PREFIX, '');
        return stripped ? `${prefix} ${stripped}` : `${prefix} ${placeholders.title}`;
      });
    }
    case 'ul':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LINE_PREFIX, '');
        return stripped ? `- ${stripped}` : '- ';
      });
    case 'ol':
      return mapLines(source, start, end, (line, i) => {
        const stripped = line.replace(STRIP_LINE_PREFIX, '');
        return stripped ? `${i + 1}. ${stripped}` : `${i + 1}. `;
      });
    case 'task':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LINE_PREFIX, '');
        return stripped ? `- [ ] ${stripped}` : '- [ ] ';
      });
    case 'quote':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LINE_PREFIX, '');
        return stripped ? `> ${stripped}` : '> ';
      });
    case 'link': {
      if (sel) {
        if (/^https?:\/\/\S+$/.test(sel.trim())) {
          const url = sel.trim();
          return {
            text: source.slice(0, start) + `[${placeholders.linkText}](${url})` + source.slice(end),
            selectionStart: start + 1,
            selectionEnd: start + 1 + placeholders.linkText.length,
          };
        }
        const urlStart = start + sel.length + 3;
        return {
          text: source.slice(0, start) + `[${sel}](${placeholders.linkUrl})` + source.slice(end),
          selectionStart: urlStart,
          selectionEnd: urlStart + placeholders.linkUrl.length,
        };
      }
      const insert = `[${placeholders.linkText}](${placeholders.linkUrl})`;
      return {
        text: source.slice(0, start) + insert + source.slice(end),
        selectionStart: start + 1,
        selectionEnd: start + 1 + placeholders.linkText.length,
      };
    }
    case 'codeblock': {
      if (sel) {
        return {
          text: source.slice(0, start) + '```\n' + sel + '\n```' + source.slice(end),
          selectionStart: start + 4,
          selectionEnd: start + 4 + sel.length,
        };
      }
      const insert = '```\n' + placeholders.code + '\n```';
      return {
        text: source.slice(0, start) + insert + source.slice(end),
        selectionStart: start + 4,
        selectionEnd: start + 4 + placeholders.code.length,
      };
    }
    case 'hr': {
      const atLineStart = start === 0 || source[start - 1] === '\n';
      const insert = (atLineStart ? '' : '\n') + '---\n\n';
      const pos = start + insert.length;
      return {
        text: source.slice(0, start) + insert + source.slice(end),
        selectionStart: pos,
        selectionEnd: pos,
      };
    }
    default:
      return { text: source, selectionStart: start, selectionEnd: end };
  }
}
/**
 * Boutons actifs de la barre Markdown pour une position de
 * curseur / sélection donnée : fonction pure, testable unitairement.
 * - gras/italique/barré/code : vrai si la sélection est enveloppée
 *   dans les marqueurs, ou si le curseur est entre une paire de
 *   marqueurs sur la même ligne ;
 * - titres/listes/tâches/citation : vrai si la ligne du curseur
 *   porte le préfixe (le gras prime sur l’italique : « ** » contient
 *   des « * »).
 * Lien, bloc de code et séparateur n’ont pas de bouton actif.
 */
export function markdownActionStates(text, start, end) {
  const source = String(text ?? '');
  const states = {
    bold: false, italic: false, strike: false, code: false,
    h1: false, h2: false, h3: false, ul: false, ol: false, task: false, quote: false,
  };
  const sel = source.slice(start, end);
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = source.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = source.length;
  const line = source.slice(lineStart, lineEnd);
  const wrapped = (marker) => {
    if (sel) {
      return source.slice(start - marker.length, start) === marker
        && source.slice(end, end + marker.length) === marker;
    }
    // Curseur seul : paire de marqueurs sur la même ligne, autour.
    const before = source.slice(lineStart, start);
    const after = source.slice(start, lineEnd);
    const open = before.lastIndexOf(marker);
    if (open === -1) return false;
    if (after.indexOf(marker) === -1) return false;
    // Pas d’autre marqueur ouvrant entre les deux.
    return before.slice(open + marker.length).indexOf(marker) === -1;
  };
  states.bold = wrapped('**');
  states.italic = wrapped('*') && !states.bold;
  states.strike = wrapped('~~');
  states.code = wrapped('`');
  const heading = line.match(/^(#{1,3})\s/);
  if (heading) states[`h${heading[1].length}`] = true;
  states.task = /^\s*[-*]\s+\[[ xX]\]\s/.test(line);
  states.ul = !states.task && /^\s*[-*]\s/.test(line);
  states.ol = /^\s*\d+[.)]\s/.test(line);
  states.quote = /^>\s?/.test(line);
  return states;
}

// Découpe une ligne de tableau sur les pipes non échappés
// (« \| » devient « | ») ; les pipes de début/fin ne créent
// pas de cellule.
function splitTableRow(line) {
  const cells = [];
  let cell = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && line[i + 1] === '|') { cell += '|'; i++; continue; }
    if (ch === '|') { cells.push(cell); cell = ''; continue; }
    cell += ch;
  }
  cells.push(cell);
  if (cells.length && cells[0].trim() === '') cells.shift();
  if (cells.length && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.map((c) => c.trim());
}

// Ligne de séparation d’un tableau : « | --- | :---: | ---: | ».
// Renvoie les alignements (left/center/right) ou null.
function parseTableSeparator(line) {
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns = [];
  for (const cell of cells) {
    if (/^:-+:$/.test(cell)) aligns.push('center');
    else if (/^-+:$/.test(cell)) aligns.push('right');
    else if (/^:?-+$/.test(cell)) aligns.push('left');
    else return null;
  }
  return aligns;
}

/**
 * Extrait en texte brut d’une note, pour les cartes de la liste :
 * la syntaxe Markdown (titres, listes, liens, emphases, tableaux)
 * est retirée au lieu d’être affichée telle quelle.
 */
export function plainTextExcerpt(source) {
  const out = [];
  for (const raw of String(source ?? '').split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*```/.test(line)) continue; // clôture de bloc de code
    // Ligne de séparation de tableau : que des pipes, tirets,
    // deux-points et espaces.
    if (/^[\s|:-]*$/.test(line) && line.includes('-') && line.includes('|')) continue;
    let text = line
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/^\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.)]\s+)/, '')
      .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/, '');
    // Références d’images : retirées de l’extrait (la vignette de
    // couverture montre déjà l’image sur la carte).
    text = text.replace(IMAGE_REF, '');
    // Liens [texte](url) : parenthèses équilibrées acceptées dans
    // l’URL, comme dans le rendu (voir replaceMarkdownLinks).
    text = replaceMarkdownLinks(text, (label) => label);
    text = text
      .replace(/(\*\*|__)(.*?)\1/g, '$2')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/_([^_]+)_/g, '$1')
      .replace(/~~(.*?)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\|/g, ' ')
      .trim().replace(/\s+/g, ' ');
    if (text) out.push(text);
  }
  return out.join(' ').trim();
}

export function renderMarkdown(source, options = {}) {
  const noteId = options.noteId || null;
  const lines = String(source ?? '').split('\n');
  const html = [];
  let list = null; // 'ul' | 'ol' | null
  let inCode = false;
  const codeLines = [];
  const closeList = () => { if (list) { html.push(`</${list}>`); list = null; } };

  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    if (raw.trimStart().startsWith('```')) {
      if (inCode) {
        html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        codeLines.length = 0;
        inCode = false;
      } else { closeList(); inCode = true; }
      continue;
    }
    if (inCode) { codeLines.push(raw); continue; }

    const line = raw.trimEnd();
    if (!line.trim()) { closeList(); continue; }

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length + 2; // # -> h3 dans le dialogue
      html.push(`<h${level}>${renderInline(escapeHtml(heading[2]), noteId)}</h${level}>`);
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { closeList(); html.push('<hr>'); continue; }

    // Image seule sur sa ligne : figure pleine largeur, légende =
    // texte alternatif (maquette). Sans note ouverte (noteId absent)
    // ou si le fichier a été retiré, le front remplace l’image en
    // erreur par un encadré d’erreur (onerror délégué).
    const figure = line.trim().match(/^!\[([^\]]*)\]\(notave-image:(\d{1,18})\)$/);
    if (figure) {
      closeList();
      const alt = escapeHtml(figure[1]);
      if (noteId) {
        const caption = figure[1] ? '<figcaption>' + alt + '</figcaption>' : '';
        html.push(`<figure class="note-figure"><img src="${imageUrl(noteId, figure[2])}" alt="${alt}" data-image-id="${figure[2]}" loading="lazy" tabindex="0" role="button">${caption}</figure>`);
      } else {
        html.push(`<p>${escapeHtml(line)}</p>`);
      }
      continue;
    }

    const task = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      if (list !== 'ul') { closeList(); html.push('<ul class="md-tasks">'); list = 'ul'; }
      const checked = task[1].toLowerCase() === 'x';
      html.push(`<li class="md-task"><label><input type="checkbox" data-line="${index}"${checked ? ' checked' : ''}> ${renderInline(escapeHtml(task[2]), noteId)}</label></li>`);
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (list !== 'ul') { closeList(); html.push('<ul>'); list = 'ul'; }
      html.push(`<li>${renderInline(escapeHtml(bullet[1]), noteId)}</li>`);
      continue;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      if (list !== 'ol') { closeList(); html.push('<ol>'); list = 'ol'; }
      html.push(`<li>${renderInline(escapeHtml(numbered[1]), noteId)}</li>`);
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      closeList();
      html.push(`<blockquote>${renderInline(escapeHtml(quote[1]), noteId)}</blockquote>`);
      continue;
    }
    // Tableau : ligne d’en-tête avec pipes, suivie d’une ligne de
    // séparation (alignements) ; les lignes suivantes avec pipes
    // sont les lignes du tableau. Sans séparateur (ou avec un
    // nombre de cellules différent), simple paragraphe.
    if (line.includes('|')) {
      const headerCells = splitTableRow(line);
      const separator = index + 1 < lines.length ? parseTableSeparator(lines[index + 1]) : null;
      if (separator && separator.length === headerCells.length) {
        closeList();
        const alignAttr = (align) => (align === 'left' ? '' : ` style="text-align:${align}"`);
        const renderRow = (cells, tag) => `<tr>${cells.map((c, i) => `<${tag}${alignAttr(separator[i] || 'left')}>${renderInline(escapeHtml(c), noteId)}</${tag}>`).join('')}</tr>`;
        const rows = [];
        let j = index + 2;
        while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
          rows.push(splitTableRow(lines[j]));
          j++;
        }
        html.push(`<div class="md-table-wrap"><table><thead>${renderRow(headerCells, 'th')}</thead><tbody>${rows.map((r) => renderRow(r, 'td')).join('')}</tbody></table></div>`);
        index = j - 1;
        continue;
      }
    }
    closeList();
    html.push(`<p>${renderInline(escapeHtml(line), noteId)}</p>`);
  }
  if (inCode) html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
  closeList();
  return html.join('\n');
}
