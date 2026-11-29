export const MAX_PDF_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export const SUPPORTED_IMPORT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export function resolveImportMimeType(fileName: string, declaredType: string): string | null {
  const normalized = declaredType.trim().toLowerCase();
  if (SUPPORTED_IMPORT_MIME_TYPES.has(normalized)) {
    return normalized;
  }

  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  return null;
}

export function stripOuterMarkdownFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (match && match[1]) {
    return match[1].trim();
  }
  return trimmed;
}

export function mergeExtractedMarkdownIntoResearch(
  currentResearch: string,
  extractedMarkdown: string,
  demoDefaultText: string,
  sourceFileName: string,
): string {
  const cleanedExtract = stripOuterMarkdownFence(extractedMarkdown);
  if (!cleanedExtract) return currentResearch;

  const trimmedCurrent = currentResearch.trim();
  if (!trimmedCurrent || trimmedCurrent === demoDefaultText.trim()) {
    return cleanedExtract;
  }

  const safeLabel = sourceFileName.trim() || 'Geïmporteerde bijlage';
  return `${trimmedCurrent}\n\n---\n\n<!-- Bronbijlage: ${safeLabel} -->\n\n${cleanedExtract}`;
}
