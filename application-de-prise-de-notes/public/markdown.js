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

const STRIP_LIST_PREFIX = /^\s*(?:[-*]\s+\[[ xX]\]\s+|[-*]\s+|\d+[.)]\s+)/;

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
        const stripped = line.replace(/^#{1,}\s?/, '');
        return stripped ? `${prefix} ${stripped}` : `${prefix} ${placeholders.title}`;
      });
    }
    case 'ul':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LIST_PREFIX, '');
        return stripped ? `- ${stripped}` : '- ';
      });
    case 'ol':
      return mapLines(source, start, end, (line, i) => {
        const stripped = line.replace(STRIP_LIST_PREFIX, '');
        return stripped ? `${i + 1}. ${stripped}` : `${i + 1}. `;
      });
    case 'task':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(STRIP_LIST_PREFIX, '');
        return stripped ? `- [ ] ${stripped}` : '- [ ] ';
      });
    case 'quote':
      return mapLines(source, start, end, (line) => {
        const stripped = line.replace(/^>\s?/, '');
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
