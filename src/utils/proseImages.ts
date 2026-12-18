export const ALLOWED_PROSE_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export const MAX_PROSE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

export const MARKDOWN_DATA_IMAGE_REGEX =
  /^!\[([^\]]*)\]\((data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+)\)$/i;

export const IMAGE_TOKEN_LINE_REGEX = /^\[\[AFBEELDING\s+(\d+)\]\]$/i;
export const IMAGE_TOKEN_SPLIT_REGEX = /(\[\[AFBEELDING\s+\d+\]\])/gi;

export interface EmbeddedProseImage {
  id: number;
  caption: string;
  dataUrl: string;
}

export interface DetectedImagePlaceholder {
  paragraphIndex: number;
  rawText: string;
  suggestedCaption: string;
  fileNameHint: string | null;
}

export function sanitizeImageCaption(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\[\]]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatMarkdownDataImage(caption: string, dataUrl: string): string {
  const safeCaption = sanitizeImageCaption(caption);
  return `![${safeCaption}](${dataUrl.trim()})`;
}

export function isValidImageDataUrl(dataUrl: string): boolean {
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(dataUrl.trim());
}

export function parseMarkdownDataImage(
  paragraph: string,
): { caption: string; dataUrl: string } | null {
  const match = paragraph.trim().match(MARKDOWN_DATA_IMAGE_REGEX);
  if (!match) return null;
  return {
    caption: match[1].trim(),
    dataUrl: match[2].trim(),
  };
}

export function paragraphsToEditorState(paragraphs: string[]): {
  editorText: string;
  images: EmbeddedProseImage[];
} {
  const images: EmbeddedProseImage[] = [];
  const editorBlocks: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const parsed = parseMarkdownDataImage(trimmed);
    if (parsed) {
      const id = images.length + 1;
      images.push({
        id,
        caption: parsed.caption,
        dataUrl: parsed.dataUrl,
      });
      editorBlocks.push(`[[AFBEELDING ${id}]]`);
    } else {
      editorBlocks.push(trimmed);
    }
  }

  return {
    editorText: editorBlocks.join('\n\n'),
    images,
  };
}

export function editorTextToParagraphs(
  editorText: string,
  images: EmbeddedProseImage[],
): string[] {
  const imageById = new Map<number, EmbeddedProseImage>(
    images.map((img) => [img.id, img]),
  );

  const rawBlocks = editorText
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);

  const result: string[] = [];

  for (const block of rawBlocks) {
    const singleTokenMatch = block.match(IMAGE_TOKEN_LINE_REGEX);
    if (singleTokenMatch) {
      const img = imageById.get(Number(singleTokenMatch[1]));
      if (img) {
        result.push(formatMarkdownDataImage(img.caption, img.dataUrl));
      }
      continue;
    }

    if (IMAGE_TOKEN_SPLIT_REGEX.test(block)) {
      IMAGE_TOKEN_SPLIT_REGEX.lastIndex = 0;
      const pieces = block
        .split(IMAGE_TOKEN_SPLIT_REGEX)
        .map((p) => p.trim())
        .filter(Boolean);
      for (const piece of pieces) {
        const pieceMatch = piece.match(IMAGE_TOKEN_LINE_REGEX);
        if (pieceMatch) {
          const img = imageById.get(Number(pieceMatch[1]));
          if (img) {
            result.push(formatMarkdownDataImage(img.caption, img.dataUrl));
          }
        } else {
          result.push(piece);
        }
      }
      continue;
    }

    result.push(block);
  }

  return result;
}

const IMAGE_PLACEHOLDER_PATTERN =
  /^(?:[*_~`>\s]*)?\[\s*(?:plak\s+hier|plaats\s+hier|voeg\s+hier|afbeelding|figuur|grafiek|kaart)\b[^\]]*\](?:[*_~`\s.]*)?$/i;

export function isImagePlaceholderParagraph(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 320) return false;
  if (/^\[\[AFBEELDING\s+\d+\]\]$/i.test(trimmed)) return false;
  if (MARKDOWN_DATA_IMAGE_REGEX.test(trimmed)) return false;
  return IMAGE_PLACEHOLDER_PATTERN.test(trimmed);
}

export function extractCaptionFromPlaceholder(rawText: string): {
  caption: string;
  fileNameHint: string | null;
} {
  let cleaned = rawText
    .trim()
    .replace(/^[*_~`>\s]+|[*_~`\s]+$/g, '')
    .replace(/^\[+|\]+$/g, '')
    .trim();

  let fileNameHint: string | null = null;
  const fileMatch = cleaned.match(
    /\(\s*`?([A-Za-z0-9_.\-]+\.(?:png|jpe?g|webp|gif))`?\s*\)/i,
  );
  if (fileMatch) {
    fileNameHint = fileMatch[1];
    cleaned = cleaned.replace(fileMatch[0], ' ');
  } else {
    const bareFileMatch = cleaned.match(
      /`([A-Za-z0-9_.\-]+\.(?:png|jpe?g|webp|gif))`/i,
    );
    if (bareFileMatch) {
      fileNameHint = bareFileMatch[1];
      cleaned = cleaned.replace(bareFileMatch[0], ' ');
    }
  }

  cleaned = cleaned
    .replace(/^(?:plak|plaats|voeg)\s+hier\s+/i, '')
    .replace(/\s+in\.?$/i, '')
    .replace(/\s+([—–-])/g, ' $1')
    .replace(/\s{2,}/g, ' ')
    .replace(/\.+$/, '')
    .trim();

  return {
    caption: sanitizeImageCaption(cleaned),
    fileNameHint,
  };
}

export function findImagePlaceholders(paragraphs: string[]): DetectedImagePlaceholder[] {
  const detected: DetectedImagePlaceholder[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const raw = paragraphs[i].trim();
    if (!isImagePlaceholderParagraph(raw)) continue;
    const { caption, fileNameHint } = extractCaptionFromPlaceholder(raw);
    detected.push({
      paragraphIndex: i,
      rawText: raw,
      suggestedCaption: caption,
      fileNameHint,
    });
  }
  return detected;
}

export function captionFromFileName(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/^\d+[_-]+/, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!base) return '';
  return sanitizeImageCaption(base.charAt(0).toUpperCase() + base.slice(1));
}

export function insertTokensAtCursor(
  editorText: string,
  selectionStart: number,
  selectionEnd: number,
  tokens: string[],
): {
  nextEditorText: string;
  replacedPlaceholderCaption: string | null;
} {
  const joinedTokens = tokens.join('\n\n');
  if (!editorText.trim()) {
    return {
      nextEditorText: joinedTokens,
      replacedPlaceholderCaption: null,
    };
  }

  const safeStart = Math.max(0, Math.min(selectionStart, editorText.length));
  const safeEnd = Math.max(safeStart, Math.min(selectionEnd, editorText.length));
  const selectedText = editorText.slice(safeStart, safeEnd).trim();

  let replaceStart = safeStart;
  let replaceEnd = safeEnd;
  let replacedPlaceholderCaption: string | null = null;

  if (selectedText && isImagePlaceholderParagraph(selectedText)) {
    replacedPlaceholderCaption = extractCaptionFromPlaceholder(selectedText).caption || null;
  } else if (safeStart === safeEnd) {
    // Check if the cursor is currently placed inside a [Plak hier Figuur ...] placeholder paragraph
    const prevBreak = editorText.lastIndexOf('\n\n', Math.max(0, safeStart - 1));
    const nextBreak = editorText.indexOf('\n\n', safeStart);
    const paraStart = prevBreak === -1 ? 0 : prevBreak + 2;
    const paraEnd = nextBreak === -1 ? editorText.length : nextBreak;
    const currentPara = editorText.slice(paraStart, paraEnd).trim();
    if (currentPara && isImagePlaceholderParagraph(currentPara)) {
      replaceStart = paraStart;
      replaceEnd = paraEnd;
      replacedPlaceholderCaption = extractCaptionFromPlaceholder(currentPara).caption || null;
    }
  }

  const before = editorText.slice(0, replaceStart).trimEnd();
  const after = editorText.slice(replaceEnd).trimStart();

  const parts = [before, joinedTokens, after].filter(Boolean);
  return {
    nextEditorText: parts.join('\n\n'),
    replacedPlaceholderCaption,
  };
}

export function extractImageSourcesFromClipboardHtml(
  html: string,
): Array<{ src: string; alt: string }> {
  if (!html || typeof html !== 'string' || !/<img\b/i.test(html)) {
    return [];
  }

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const imgs = Array.from(doc.querySelectorAll('img'));
      return imgs
        .map((img) => ({
          src: (img.getAttribute('src') || '').trim(),
          alt: sanitizeImageCaption(img.getAttribute('alt') || img.getAttribute('title') || ''),
        }))
        .filter((entry) => Boolean(entry.src));
    } catch {
      // Fallback to regex parsing below
    }
  }

  const results: Array<{ src: string; alt: string }> = [];
  const imgTagRegex = /<img\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgTagRegex.exec(html)) !== null) {
    const tag = match[0];
    const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
    const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? '').trim();
    const alt = sanitizeImageCaption(altMatch?.[1] ?? altMatch?.[2] ?? '');
    if (src) {
      results.push({ src, alt });
    }
  }
  return results;
}
