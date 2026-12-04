import type { JSONContent } from '@tiptap/core';

type InlineMark = NonNullable<JSONContent['marks']>[number];

const RICH_HTML_TAG_RE = /<(?:h[1-6]|table|thead|tbody|tr|th|td|ul|ol|li|strong|b|em|i|blockquote|hr|a|img)\b/i;
const PURE_CODE_KEYWORD_RE = /^(?:import\s+\w+|from\s+\w+\s+import|def\s+\w+\s*\(|class\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|function\s+\w+\s*\(|export\s+(?:default|const|function|class)|#!\/)/m;

/**
 * Determine whether clipboard content should be parsed as Markdown/LaTeX
 * instead of relying on TipTap's default HTML/plain paste behavior.
 */
export function shouldParseClipboardAsMarkdown(plainText: string, htmlText: string): boolean {
    const normalized = plainText.replace(/\r\n?/g, '\n');
    if (!normalized.trim()) {
        return false;
    }

    if (htmlText && htmlText.trim()) {
        const cleanedHtml = htmlText
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<\/?(?:html|head|body|meta|style|link)[^>]*>/gi, '')
            .trim();

        const htmlOutsideCodeBlocks = cleanedHtml
            .replace(/<pre\b[\s\S]*?<\/pre>/gi, '')
            .replace(/<code\b[\s\S]*?<\/code>/gi, '');

        // Only yield to native HTML paste when HTML actually carries non-code rich formatting.
        // Notes copied from AI chat code blocks or VS Code often wrap raw Markdown inside <pre>/<code>
        // (sometimes nested in wrapper <div>s) or monospace <div>/<span> wrappers.
        if (RICH_HTML_TAG_RE.test(htmlOutsideCodeBlocks)) {
            return false;
        }
    }

    // Unambiguous Markdown / LaTeX signals (any single hit is sufficient)
    const hasHeading2Plus = /^#{2,6}\s+\S/m.test(normalized);
    const hasFencedCode = /^```[\w-]*\s*$/m.test(normalized);
    const hasHorizontalRule = /^(?:-{3,}|\*{3,}|_{3,})\s*$/m.test(normalized);
    const hasBold = /\*\*[^*\n]+?\*\*/.test(normalized);
    const hasDisplayMath = /\$\$[\s\S]+?\$\$/.test(normalized) || /\\\[[\s\S]+?\\\]/.test(normalized);
    const hasBracketInlineMath = /\\\(.+?\\\)/.test(normalized);
    const hasDollarInlineMath = /(?<!\\)\$(?!\s)([^$\n]*?)(?<!\s|\\)\$(?!\d)/.test(normalized);
    const hasGfmTable =
        /\|/.test(normalized) &&
        /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/m.test(normalized);

    if (
        hasHeading2Plus ||
        hasFencedCode ||
        hasHorizontalRule ||
        hasBold ||
        hasDisplayMath ||
        hasBracketInlineMath ||
        hasDollarInlineMath ||
        hasGfmTable
    ) {
        return true;
    }

    // Combined signals (require at least 2 distinct signals so plain `# comments` in code don't misfire)
    let combinedSignals = 0;
    const hasH1 = /^#\s+\S/m.test(normalized);
    if (hasH1) combinedSignals++;
    if (/^[ \t]*[-*+]\s+\S/m.test(normalized)) combinedSignals++;
    if (/^[ \t]*\d+\.\s+\S/m.test(normalized)) combinedSignals++;
    if (/^>\s+\S/m.test(normalized)) combinedSignals++;
    if (/`[^`\n]+`/.test(normalized)) combinedSignals++;
    if (/\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(normalized)) combinedSignals++;
    if (/(?<!\*)\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)/.test(normalized)) combinedSignals++;

    if (combinedSignals >= 2) {
        return true;
    }

    // A single `# Title` line accompanied by multi-line prose (not source code) is likely Markdown
    if (hasH1 && !PURE_CODE_KEYWORD_RE.test(normalized) && /\n\s*\n/.test(normalized)) {
        return true;
    }

    return false;
}

/**
 * Convert a Markdown (+ LaTeX) string into an array of TipTap ProseMirror JSON block nodes.
 */
export function markdownToTiptapNodes(markdown: string): JSONContent[] {
    const normalized = markdown.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const nodes: JSONContent[] = [];

    let i = 0;
    while (i < lines.length) {
        const line = lines[i];

        // 1. Blank line
        if (!line.trim()) {
            i++;
            continue;
        }

        // 2. Fenced code block (```lang ... ```)
        const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/);
        if (fenceMatch) {
            const language = fenceMatch[1] || null;
            const codeLines: string[] = [];
            i++;
            while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length && /^\s*```\s*$/.test(lines[i])) {
                i++;
            }
            const codeText = codeLines.join('\n');
            nodes.push({
                type: 'codeBlock',
                attrs: { language },
                ...(codeText.length > 0 ? { content: [{ type: 'text', text: codeText }] } : {}),
            });
            continue;
        }

        // 3. Standalone display math block ($$...$$ or \[...\])
        const mathBlock = tryParseDisplayMathBlock(lines, i);
        if (mathBlock) {
            nodes.push({
                type: 'paragraph',
                content: [
                    {
                        type: 'inlineMath',
                        attrs: { latex: mathBlock.latex, evaluate: 'no', display: 'yes' },
                    },
                ],
            });
            i = mathBlock.nextIndex;
            continue;
        }

        // 4. ATX Heading (# .. ######)
        const headingMatch = line.match(/^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const inlineContent = parseInline(headingMatch[2]);
            nodes.push({
                type: 'heading',
                attrs: { level },
                ...(inlineContent.length > 0 ? { content: inlineContent } : {}),
            });
            i++;
            continue;
        }

        // 5. Horizontal rule (---, ***, ___)
        if (isHorizontalRuleLine(line)) {
            nodes.push({ type: 'horizontalRule' });
            i++;
            continue;
        }

        // 6. GFM Table (header + separator row)
        if (i + 1 < lines.length && line.includes('|') && isTableSeparatorLine(lines[i + 1])) {
            const tableResult = parseTableBlock(lines, i);
            nodes.push(tableResult.node);
            i = tableResult.nextIndex;
            continue;
        }

        // 7. Blockquote (> ...)
        if (/^\s*>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
                i++;
            }
            const innerNodes = markdownToTiptapNodes(quoteLines.join('\n'));
            nodes.push({
                type: 'blockquote',
                content: innerNodes.length > 0 ? innerNodes : [{ type: 'paragraph' }],
            });
            continue;
        }

        // 8. Ordered / Unordered List
        if (isListLine(line)) {
            const baseIndent = getIndentWidth(line);
            const listResult = parseListBlock(lines, i, baseIndent);
            nodes.push(listResult.node);
            i = listResult.nextIndex;
            continue;
        }

        // 9. Regular Paragraph (accumulate until blank line or another block start)
        const paraLines: string[] = [];
        while (i < lines.length) {
            const cur = lines[i];
            if (!cur.trim()) break;
            if (paraLines.length > 0 && isBlockStart(lines, i)) break;
            paraLines.push(cur);
            i++;
        }

        const inlineParts: JSONContent[] = [];
        paraLines.forEach((rawLine, idx) => {
            const cleaned = rawLine.replace(/(?: {2,}|\\)$/, '');
            inlineParts.push(...parseInline(cleaned));
            if (idx < paraLines.length - 1) {
                inlineParts.push({ type: 'hardBreak' });
            }
        });

        const merged = mergeAdjacentTextNodes(inlineParts);
        nodes.push(makeParagraph(merged));
    }

    return nodes;
}

function makeParagraph(inlineNodes: JSONContent[]): JSONContent {
    const merged = mergeAdjacentTextNodes(inlineNodes);
    return merged.length > 0
        ? { type: 'paragraph', content: merged }
        : { type: 'paragraph' };
}

function isHorizontalRuleLine(line: string): boolean {
    return /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})\s*$/.test(line);
}

function isTableSeparatorLine(line: string): boolean {
    return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)
        || /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);
}

function isListLine(line: string): boolean {
    return /^[ \t]*(?:[-*+]|\d+\.)\s+\S/.test(line);
}

function getIndentWidth(line: string): number {
    const match = line.match(/^([ \t]*)/);
    if (!match) return 0;
    return match[1].replace(/\t/g, '  ').length;
}

function isBlockStart(lines: string[], index: number): boolean {
    const line = lines[index];
    if (!line.trim()) return true;
    if (/^\s*```/.test(line)) return true;
    if (/^\s*(?:\$\$|\\\[)/.test(line)) return true;
    if (/^#{1,6}\s+\S/.test(line)) return true;
    if (isHorizontalRuleLine(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (isListLine(line)) return true;
    if (index + 1 < lines.length && line.includes('|') && isTableSeparatorLine(lines[index + 1])) return true;
    return false;
}

function tryParseDisplayMathBlock(
    lines: string[],
    startIndex: number
): { latex: string; nextIndex: number } | null {
    const trimmed = lines[startIndex].trim();

    // Single-line $$ ... $$
    if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
        const latex = trimmed.slice(2, -2).trim();
        if (latex) return { latex, nextIndex: startIndex + 1 };
    }

    // Single-line \[ ... \]
    if (trimmed.startsWith('\\[') && trimmed.endsWith('\\]') && trimmed.length > 4) {
        const latex = trimmed.slice(2, -2).trim();
        if (latex) return { latex, nextIndex: startIndex + 1 };
    }

    // Multi-line $$ ... $$
    if (trimmed === '$$' || (trimmed.startsWith('$$') && !trimmed.slice(2).includes('$$'))) {
        const body: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) body.push(firstRest);
        let j = startIndex + 1;
        while (j < lines.length) {
            const curTrim = lines[j].trim();
            if (curTrim === '$$') {
                const latex = body.join('\n').trim();
                return latex ? { latex, nextIndex: j + 1 } : null;
            }
            if (curTrim.endsWith('$$')) {
                const before = curTrim.slice(0, -2).trim();
                if (before) body.push(before);
                const latex = body.join('\n').trim();
                return latex ? { latex, nextIndex: j + 1 } : null;
            }
            body.push(lines[j]);
            j++;
        }
    }

    // Multi-line \[ ... \]
    if (trimmed === '\\[' || (trimmed.startsWith('\\[') && !trimmed.slice(2).includes('\\]'))) {
        const body: string[] = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) body.push(firstRest);
        let j = startIndex + 1;
        while (j < lines.length) {
            const curTrim = lines[j].trim();
            if (curTrim === '\\]') {
                const latex = body.join('\n').trim();
                return latex ? { latex, nextIndex: j + 1 } : null;
            }
            if (curTrim.endsWith('\\]')) {
                const before = curTrim.slice(0, -2).trim();
                if (before) body.push(before);
                const latex = body.join('\n').trim();
                return latex ? { latex, nextIndex: j + 1 } : null;
            }
            body.push(lines[j]);
            j++;
        }
    }

    return null;
}

function splitTableRowCells(line: string): string[] {
    const cells: string[] = [];
    let current = '';
    let inBacktick = false;
    let inMath = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '\\' && i + 1 < line.length && line[i + 1] === '|') {
            current += '|';
            i++;
            continue;
        }
        if (ch === '`') {
            inBacktick = !inBacktick;
            current += ch;
            continue;
        }
        if (ch === '$' && !inBacktick && (i === 0 || line[i - 1] !== '\\')) {
            inMath = !inMath;
            current += ch;
            continue;
        }
        if (ch === '|' && !inBacktick && !inMath) {
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }
    cells.push(current.trim());

    if (cells.length > 0 && cells[0] === '') cells.shift();
    if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
    return cells;
}

function parseTableBlock(
    lines: string[],
    startIndex: number
): { node: JSONContent; nextIndex: number } {
    const headers = splitTableRowCells(lines[startIndex]);
    const colCount = Math.max(1, headers.length);

    const buildRow = (cells: string[], cellType: 'tableHeader' | 'tableCell'): JSONContent => {
        const padded = Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '');
        return {
            type: 'tableRow',
            content: padded.map((cellText) => ({
                type: cellType,
                attrs: { colspan: 1, rowspan: 1, colwidth: null },
                content: [makeParagraph(parseInline(cellText))],
            })),
        };
    };

    const rows: JSONContent[] = [buildRow(headers, 'tableHeader')];
    let i = startIndex + 2; // Skip header and separator row

    while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(buildRow(splitTableRowCells(lines[i]), 'tableCell'));
        i++;
    }

    return {
        node: {
            type: 'table',
            content: rows,
        },
        nextIndex: i,
    };
}

function matchListItem(line: string): {
    indent: number;
    ordered: boolean;
    start: number;
    text: string;
} | null {
    const ulMatch = line.match(/^([ \t]*)[-*+]\s+(.*)$/);
    if (ulMatch) {
        return {
            indent: ulMatch[1].replace(/\t/g, '  ').length,
            ordered: false,
            start: 1,
            text: ulMatch[2],
        };
    }

    const olMatch = line.match(/^([ \t]*)(\d+)\.\s+(.*)$/);
    if (olMatch) {
        return {
            indent: olMatch[1].replace(/\t/g, '  ').length,
            ordered: true,
            start: parseInt(olMatch[2], 10) || 1,
            text: olMatch[3],
        };
    }

    return null;
}

function parseListBlock(
    lines: string[],
    startIndex: number,
    baseIndent: number
): { node: JSONContent; nextIndex: number } {
    const firstItem = matchListItem(lines[startIndex]);
    const ordered = firstItem?.ordered ?? false;
    const startNumber = firstItem?.start ?? 1;
    const listItems: JSONContent[] = [];

    let i = startIndex;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            // Look ahead past a single blank line to see if the same list continues
            let nextNonBlank = i + 1;
            while (nextNonBlank < lines.length && !lines[nextNonBlank].trim()) {
                nextNonBlank++;
            }
            if (nextNonBlank < lines.length) {
                const nextMatch = matchListItem(lines[nextNonBlank]);
                if (nextMatch && nextMatch.indent === baseIndent && nextMatch.ordered === ordered) {
                    i = nextNonBlank;
                    continue;
                }
            }
            break;
        }

        const item = matchListItem(line);
        if (!item) break;
        if (item.indent < baseIndent) break;
        if (item.indent === baseIndent && item.ordered !== ordered) break;

        if (item.indent > baseIndent) {
            // Attach nested sublist to the preceding listItem
            const nested = parseListBlock(lines, i, item.indent);
            if (listItems.length > 0) {
                const prev = listItems[listItems.length - 1];
                prev.content = [...(prev.content ?? []), nested.node];
            } else {
                listItems.push({ type: 'listItem', content: [nested.node] });
            }
            i = nested.nextIndex;
            continue;
        }

        // Same indent & same list type
        const itemLines: string[] = [item.text];
        i++;

        // Collect soft continuation lines indented beyond baseIndent that aren't nested list items
        while (i < lines.length && lines[i].trim()) {
            const nextLine = lines[i];
            if (matchListItem(nextLine)) break;
            if (getIndentWidth(nextLine) > baseIndent && !isBlockStart(lines, i)) {
                itemLines.push(nextLine.trim());
                i++;
            } else {
                break;
            }
        }

        const itemContent: JSONContent[] = [];
        itemLines.forEach((rawLine, idx) => {
            itemContent.push(...parseInline(rawLine));
            if (idx < itemLines.length - 1) {
                itemContent.push({ type: 'hardBreak' });
            }
        });

        const itemChildren: JSONContent[] = [makeParagraph(itemContent)];

        // Consume any nested child lists immediately following this item
        while (i < lines.length && lines[i].trim()) {
            const subItem = matchListItem(lines[i]);
            if (subItem && subItem.indent > baseIndent) {
                const nested = parseListBlock(lines, i, subItem.indent);
                itemChildren.push(nested.node);
                i = nested.nextIndex;
            } else {
                break;
            }
        }

        listItems.push({
            type: 'listItem',
            content: itemChildren,
        });
    }

    const node: JSONContent = ordered
        ? {
            type: 'orderedList',
            ...(startNumber !== 1 ? { attrs: { start: startNumber } } : {}),
            content: listItems,
        }
        : {
            type: 'bulletList',
            content: listItems,
        };

    return { node, nextIndex: i };
}

/**
 * Find the closing delimiter index on a single line while skipping over inline code
 * and math spans so characters like `*` inside `$a * b$` don't prematurely close formatting.
 */
function findClosingDelimiter(text: string, start: number, delimiter: string): number {
    let i = start;
    while (i < text.length) {
        if (text[i] === '\\' && i + 1 < text.length) {
            // Skip escaped chars or \( ... \)
            if (text[i + 1] === '(') {
                const close = text.indexOf('\\)', i + 2);
                if (close !== -1) {
                    i = close + 2;
                    continue;
                }
            }
            i += 2;
            continue;
        }
        if (text[i] === '`') {
            const close = text.indexOf('`', i + 1);
            if (close !== -1) {
                i = close + 1;
                continue;
            }
        }
        if (text[i] === '$') {
            if (text[i + 1] === '$') {
                const close = text.indexOf('$$', i + 2);
                if (close !== -1) {
                    i = close + 2;
                    continue;
                }
            } else {
                const close = findClosingSingleDollar(text, i + 1);
                if (close !== -1) {
                    i = close + 1;
                    continue;
                }
            }
        }
        if (text.startsWith(delimiter, i)) {
            if (delimiter === '*') {
                // Single '*' must not match '**'
                if (text[i + 1] === '*') {
                    i += 2;
                    continue;
                }
                // Closing '*' should not follow whitespace
                if (i === start || /\s/.test(text[i - 1])) {
                    i++;
                    continue;
                }
            }
            return i;
        }
        i++;
    }
    return -1;
}

function findClosingSingleDollar(text: string, contentStart: number): number {
    if (contentStart >= text.length || /\s/.test(text[contentStart])) {
        return -1;
    }
    for (let i = contentStart; i < text.length; i++) {
        if (text[i] === '\\') {
            i++; // Skip escaped symbol such as \$ inside math
            continue;
        }
        if (text[i] === '$') {
            if (i === contentStart) continue;
            if (/\s/.test(text[i - 1])) continue;
            if (i + 1 < text.length && /\d/.test(text[i + 1])) continue;
            return i;
        }
    }
    return -1;
}

function parseInline(text: string, inheritedMarks: InlineMark[] = []): JSONContent[] {
    if (!text) return [];

    const result: JSONContent[] = [];
    let buffer = '';
    let i = 0;

    const flushBuffer = () => {
        if (buffer.length > 0) {
            result.push(
                inheritedMarks.length > 0
                    ? { type: 'text', text: buffer, marks: inheritedMarks }
                    : { type: 'text', text: buffer }
            );
            buffer = '';
        }
    };

    while (i < text.length) {
        // 1. Display math inline \[ ... \]
        if (text.startsWith('\\[', i)) {
            const close = text.indexOf('\\]', i + 2);
            if (close !== -1) {
                const latex = text.slice(i + 2, close).trim();
                if (latex) {
                    flushBuffer();
                    result.push({
                        type: 'inlineMath',
                        attrs: { latex, evaluate: 'no', display: 'yes' },
                    });
                    i = close + 2;
                    continue;
                }
            }
        }

        // 2. Inline math \( ... \)
        if (text.startsWith('\\(', i)) {
            const close = text.indexOf('\\)', i + 2);
            if (close !== -1) {
                const latex = text.slice(i + 2, close).trim();
                if (latex) {
                    flushBuffer();
                    result.push({
                        type: 'inlineMath',
                        attrs: { latex, evaluate: 'no', display: 'no' },
                    });
                    i = close + 2;
                    continue;
                }
            }
        }

        // 3. Escaped Markdown punctuation (\*, \$, \`, etc.)
        if (text[i] === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!~$]/.test(text[i + 1])) {
            buffer += text[i + 1];
            i += 2;
            continue;
        }

        // 4. Inline code `...`
        if (text[i] === '`') {
            const close = text.indexOf('`', i + 1);
            if (close !== -1 && close > i + 1) {
                flushBuffer();
                const code = text.slice(i + 1, close);
                result.push({
                    type: 'text',
                    text: code,
                    marks: mergeMark(inheritedMarks, { type: 'code' }),
                });
                i = close + 1;
                continue;
            }
        }

        // 5. Display math $$...$$ inside text
        if (text.startsWith('$$', i)) {
            const close = text.indexOf('$$', i + 2);
            if (close !== -1) {
                const latex = text.slice(i + 2, close).trim();
                if (latex) {
                    flushBuffer();
                    result.push({
                        type: 'inlineMath',
                        attrs: { latex, evaluate: 'no', display: 'yes' },
                    });
                    i = close + 2;
                    continue;
                }
            }
        }

        // 6. Inline math $...$
        if (text[i] === '$') {
            const close = findClosingSingleDollar(text, i + 1);
            if (close !== -1) {
                const latex = text.slice(i + 1, close);
                if (latex) {
                    flushBuffer();
                    result.push({
                        type: 'inlineMath',
                        attrs: { latex, evaluate: 'no', display: 'no' },
                    });
                    i = close + 1;
                    continue;
                }
            }
        }

        // 7. Markdown link [label](url)
        if (text[i] === '[') {
            const linkMatch = text.slice(i).match(/^\[([^\]\n]+)\]\(([^)\s]+)\)/);
            if (linkMatch) {
                flushBuffer();
                const label = linkMatch[1];
                const href = linkMatch[2];
                const nextMarks = mergeMark(inheritedMarks, {
                    type: 'link',
                    attrs: { href },
                });
                result.push(...parseInline(label, nextMarks));
                i += linkMatch[0].length;
                continue;
            }
        }

        // 8. Bold + Italic ***...***
        if (text.startsWith('***', i)) {
            const close = findClosingDelimiter(text, i + 3, '***');
            if (close !== -1 && close > i + 3) {
                flushBuffer();
                const inner = text.slice(i + 3, close);
                const nextMarks = mergeMark(mergeMark(inheritedMarks, { type: 'bold' }), { type: 'italic' });
                result.push(...parseInline(inner, nextMarks));
                i = close + 3;
                continue;
            }
        }

        // 9. Bold **...**
        if (text.startsWith('**', i)) {
            const close = findClosingDelimiter(text, i + 2, '**');
            if (close !== -1 && close > i + 2) {
                flushBuffer();
                const inner = text.slice(i + 2, close);
                const nextMarks = mergeMark(inheritedMarks, { type: 'bold' });
                result.push(...parseInline(inner, nextMarks));
                i = close + 2;
                continue;
            }
        }

        // 10. Strikethrough ~~...~~
        if (text.startsWith('~~', i)) {
            const close = findClosingDelimiter(text, i + 2, '~~');
            if (close !== -1 && close > i + 2) {
                flushBuffer();
                const inner = text.slice(i + 2, close);
                const nextMarks = mergeMark(inheritedMarks, { type: 'strike' });
                result.push(...parseInline(inner, nextMarks));
                i = close + 2;
                continue;
            }
        }

        // 11. Italic *...* (single '*', non-whitespace right after opening)
        if (text[i] === '*' && text[i + 1] !== '*' && i + 1 < text.length && !/\s/.test(text[i + 1])) {
            const close = findClosingDelimiter(text, i + 1, '*');
            if (close !== -1 && close > i + 1) {
                flushBuffer();
                const inner = text.slice(i + 1, close);
                const nextMarks = mergeMark(inheritedMarks, { type: 'italic' });
                result.push(...parseInline(inner, nextMarks));
                i = close + 1;
                continue;
            }
        }

        buffer += text[i];
        i++;
    }

    flushBuffer();
    return mergeAdjacentTextNodes(result);
}

function mergeMark(existing: InlineMark[], added: InlineMark): InlineMark[] {
    if (existing.some((m) => m.type === added.type)) {
        return existing;
    }
    return [...existing, added];
}

function marksEqual(a?: InlineMark[], b?: InlineMark[]): boolean {
    const lenA = a?.length ?? 0;
    const lenB = b?.length ?? 0;
    if (lenA !== lenB) return false;
    if (lenA === 0) return true;
    return JSON.stringify(a) === JSON.stringify(b);
}

function mergeAdjacentTextNodes(nodes: JSONContent[]): JSONContent[] {
    const merged: JSONContent[] = [];
    for (const node of nodes) {
        if (node.type === 'text' && !node.text) {
            continue;
        }
        const prev = merged[merged.length - 1];
        if (
            prev &&
            prev.type === 'text' &&
            node.type === 'text' &&
            marksEqual(prev.marks, node.marks)
        ) {
            prev.text = `${prev.text ?? ''}${node.text ?? ''}`;
            continue;
        }
        merged.push(node);
    }
    return merged;
}
