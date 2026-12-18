import {
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  ImagePlus,
  Loader2,
  Replace,
  Trash2,
} from 'lucide-react';
import {
  ALLOWED_PROSE_IMAGE_MIME_TYPES,
  captionFromFileName,
  editorTextToParagraphs,
  extractImageSourcesFromClipboardHtml,
  findImagePlaceholders,
  formatMarkdownDataImage,
  insertTokensAtCursor,
  isValidImageDataUrl,
  MAX_PROSE_IMAGE_BYTES,
  paragraphsToEditorState,
  sanitizeImageCaption,
  type EmbeddedProseImage,
} from '../utils/proseImages';

interface ProseWithImagesEditorProps {
  id: string;
  label: string;
  paragraphs: string[];
  onChangeParagraphs: (nextParagraphs: string[]) => void;
  rows?: number;
  placeholder?: string;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Kon afbeelding niet uitlezen.'));
      }
    };
    reader.onerror = () => reject(new Error('Kon afbeelding niet uitlezen.'));
    reader.readAsDataURL(blob);
  });
}

async function normalizeImageFileToDataUrl(file: File): Promise<string> {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_PROSE_IMAGE_MIME_TYPES.has(mime)) {
    throw new Error(
      `Bestandstype "${mime || file.name}" wordt niet ondersteund. Gebruik PNG, JPG, WebP of GIF.`,
    );
  }
  if (file.size > MAX_PROSE_IMAGE_BYTES) {
    throw new Error(
      `Afbeelding "${file.name || 'plakbord'}" is groter dan 10 MB. Verklein het bestand en probeer opnieuw.`,
    );
  }
  const dataUrl = await readBlobAsDataUrl(file);
  if (!isValidImageDataUrl(dataUrl)) {
    throw new Error('Ongeldige afbeeldingsdata ontvangen.');
  }
  return dataUrl;
}

async function resolveExternalImageSrcToDataUrl(src: string): Promise<string | null> {
  const trimmed = src.trim();
  if (!trimmed) return null;

  if (isValidImageDataUrl(trimmed)) {
    return trimmed;
  }

  if (!/^(?:https?:|blob:)/i.test(trimmed)) {
    return null;
  }

  // Attempt 1: direct fetch (works for blob:, same-origin, and CORS-enabled https images)
  try {
    const res = await fetch(trimmed);
    if (res.ok) {
      const blob = await res.blob();
      const mime = (blob.type || '').toLowerCase();
      if (ALLOWED_PROSE_IMAGE_MIME_TYPES.has(mime) && blob.size <= MAX_PROSE_IMAGE_BYTES) {
        const dataUrl = await readBlobAsDataUrl(blob);
        if (isValidImageDataUrl(dataUrl)) {
          return dataUrl;
        }
      }
    }
  } catch {
    // Fall through to Image + canvas attempt
  }

  // Attempt 2: Image element with anonymous CORS drawn to canvas
  try {
    const dataUrl = await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const timer = window.setTimeout(() => resolve(null), 5000);
      img.onload = () => {
        window.clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          const ctx = canvas.getContext('2d');
          if (!ctx || canvas.width === 0 || canvas.height === 0) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0);
          const pngUrl = canvas.toDataURL('image/png');
          resolve(isValidImageDataUrl(pngUrl) ? pngUrl : null);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        resolve(null);
      };
      img.src = trimmed;
    });
    if (dataUrl) return dataUrl;
  } catch {
    // Blocked by CORS
  }

  return null;
}

export function ProseWithImagesEditor({
  id,
  label,
  paragraphs,
  onChangeParagraphs,
  rows = 4,
  placeholder,
}: ProseWithImagesEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectionRef = useRef<{ start: number; end: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'info' | 'error';
    text: string;
  } | null>(null);

  const { editorText, images } = useMemo(
    () => paragraphsToEditorState(paragraphs),
    [paragraphs],
  );

  const detectedPlaceholders = useMemo(
    () => findImagePlaceholders(paragraphs),
    [paragraphs],
  );

  const syncSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    selectionRef.current = {
      start: el.selectionStart ?? editorText.length,
      end: el.selectionEnd ?? editorText.length,
    };
  };

  const insertResolvedImages = (
    entries: Array<{ dataUrl: string; caption: string }>,
    options?: { explicitRange?: { start: number; end: number } },
  ) => {
    if (entries.length === 0) return;

    const range = options?.explicitRange ??
      selectionRef.current ?? {
        start: editorText.length,
        end: editorText.length,
      };

    const nextImages: EmbeddedProseImage[] = [...images];
    const newTokens: string[] = [];
    let nextId = nextImages.reduce((max, img) => Math.max(max, img.id), 0) + 1;

    // First compute placeholder replacement so we can inherit its clean caption if needed
    for (let i = 0; i < entries.length; i++) {
      newTokens.push(`[[AFBEELDING ${nextId + i}]]`);
    }

    const { nextEditorText, replacedPlaceholderCaption } = insertTokensAtCursor(
      editorText,
      range.start,
      range.end,
      newTokens,
    );

    for (let i = 0; i < entries.length; i++) {
      const fallbackCaption =
        i === 0 && replacedPlaceholderCaption
          ? replacedPlaceholderCaption
          : entries[i].caption;
      nextImages.push({
        id: nextId + i,
        caption: sanitizeImageCaption(fallbackCaption),
        dataUrl: entries[i].dataUrl,
      });
    }

    const nextParagraphs = editorTextToParagraphs(nextEditorText, nextImages);
    onChangeParagraphs(nextParagraphs);
    selectionRef.current = null;
    setFeedback({
      kind: 'info',
      text:
        entries.length === 1
          ? 'Afbeelding toegevoegd aan dit onderdeel en direct zichtbaar in de A4-preview.'
          : `${entries.length} afbeeldingen toegevoegd en direct zichtbaar in de A4-preview.`,
    });
  };

  const handleUploadFiles = async (
    fileList: FileList | File[],
    options?: { replacePlaceholderIndex?: number; suggestedCaption?: string },
  ) => {
    const files = Array.from(fileList).filter((f) => f && f.size > 0);
    if (files.length === 0) return;

    setIsBusy(true);
    setFeedback(null);
    try {
      const resolved: Array<{ dataUrl: string; caption: string }> = [];
      for (const file of files) {
        const dataUrl = await normalizeImageFileToDataUrl(file);
        resolved.push({
          dataUrl,
          caption: options?.suggestedCaption || captionFromFileName(file.name),
        });
      }

      if (typeof options?.replacePlaceholderIndex === 'number') {
        const targetIdx = options.replacePlaceholderIndex;
        const replacementBlocks = resolved.map((entry) =>
          formatMarkdownDataImage(entry.caption, entry.dataUrl),
        );
        const nextParagraphs = [
          ...paragraphs.slice(0, targetIdx),
          ...replacementBlocks,
          ...paragraphs.slice(targetIdx + 1),
        ];
        onChangeParagraphs(nextParagraphs);
        setFeedback({
          kind: 'info',
          text: 'Figuur-placeholder vervangen door uw afbeelding.',
        });
      } else {
        insertResolvedImages(resolved);
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Kon de afbeelding niet verwerken.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;

    const imageFiles: File[] = [];
    if (clipboard.items) {
      for (const item of Array.from(clipboard.items)) {
        if (item.kind === 'file' && item.type.toLowerCase().startsWith('image/')) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
    }
    if (imageFiles.length === 0 && clipboard.files) {
      for (const file of Array.from(clipboard.files)) {
        if (file.type.toLowerCase().startsWith('image/')) {
          imageFiles.push(file);
        }
      }
    }

    const htmlData = clipboard.getData('text/html') || '';
    const htmlImages =
      imageFiles.length === 0 ? extractImageSourcesFromClipboardHtml(htmlData) : [];

    // Regular text paste without any images -> keep native textarea behavior
    if (imageFiles.length === 0 && htmlImages.length === 0) {
      return;
    }

    e.preventDefault();
    const el = e.currentTarget;
    const explicitRange = {
      start: el.selectionStart ?? editorText.length,
      end: el.selectionEnd ?? editorText.length,
    };

    setIsBusy(true);
    setFeedback(null);
    try {
      const resolved: Array<{ dataUrl: string; caption: string }> = [];

      if (imageFiles.length > 0) {
        for (const file of imageFiles) {
          const dataUrl = await normalizeImageFileToDataUrl(file);
          const cleanName =
            file.name && !/^image\.(png|jpe?g|webp|gif)$/i.test(file.name)
              ? captionFromFileName(file.name)
              : '';
          resolved.push({ dataUrl, caption: cleanName });
        }
      } else if (htmlImages.length > 0) {
        let blockedCount = 0;
        for (const entry of htmlImages) {
          const dataUrl = await resolveExternalImageSrcToDataUrl(entry.src);
          if (dataUrl) {
            resolved.push({ dataUrl, caption: entry.alt });
          } else {
            blockedCount++;
          }
        }
        if (resolved.length === 0 && blockedCount > 0) {
          setFeedback({
            kind: 'error',
            text: "Deze geselecteerde webafbeelding blokkeert direct plakken (CORS). Klik rechts op de afbeelding → 'Afbeelding kopiëren' en plak opnieuw met Ctrl+V, of upload het bestand.",
          });
          return;
        }
      }

      if (resolved.length > 0) {
        insertResolvedImages(resolved, { explicitRange });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Plakken van afbeelding mislukt. Probeer het bestand te uploaden.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLTextAreaElement>) => {
    const dt = e.dataTransfer;
    if (!dt) return;

    const imageFiles = Array.from(dt.files ?? []).filter((f) =>
      f.type.toLowerCase().startsWith('image/'),
    );
    const htmlImages =
      imageFiles.length === 0
        ? extractImageSourcesFromClipboardHtml(dt.getData('text/html') || '')
        : [];

    if (imageFiles.length === 0 && htmlImages.length === 0) {
      setIsDragging(false);
      return;
    }

    e.preventDefault();
    setIsDragging(false);

    if (imageFiles.length > 0) {
      await handleUploadFiles(imageFiles);
      return;
    }

    setIsBusy(true);
    setFeedback(null);
    try {
      const resolved: Array<{ dataUrl: string; caption: string }> = [];
      for (const entry of htmlImages) {
        const dataUrl = await resolveExternalImageSrcToDataUrl(entry.src);
        if (dataUrl) {
          resolved.push({ dataUrl, caption: entry.alt });
        }
      }
      if (resolved.length > 0) {
        insertResolvedImages(resolved);
      } else {
        setFeedback({
          kind: 'error',
          text: "Kon de gesleepte webafbeelding niet uitlezen (CORS). Gebruik rechtsklik → 'Afbeelding kopiëren' + Ctrl+V, of upload het bestand.",
        });
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleUpdateCaption = (imageId: number, nextCaption: string) => {
    const nextImages = images.map((img) =>
      img.id === imageId ? { ...img, caption: nextCaption } : img,
    );
    onChangeParagraphs(editorTextToParagraphs(editorText, nextImages));
  };

  const handleReplaceImageFile = async (imageId: number, file: File) => {
    setIsBusy(true);
    setFeedback(null);
    try {
      const dataUrl = await normalizeImageFileToDataUrl(file);
      const nextImages = images.map((img) =>
        img.id === imageId ? { ...img, dataUrl } : img,
      );
      onChangeParagraphs(editorTextToParagraphs(editorText, nextImages));
      setFeedback({
        kind: 'info',
        text: `Afbeelding ${imageId} vervangen.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Vervangen mislukt.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRemoveImage = (imageId: number) => {
    const nextImages = images.filter((img) => img.id !== imageId);
    const cleanedEditorText = editorText
      .replace(new RegExp(`\\[\\[AFBEELDING\\s+${imageId}\\]\\]`, 'gi'), '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    onChangeParagraphs(editorTextToParagraphs(cleanedEditorText, nextImages));
  };

  const handleMoveImage = (imageId: number, direction: -1 | 1) => {
    const blocks = editorText
      .replace(/\r\n/g, '\n')
      .split(/\n\s*\n/)
      .map((b) => b.trim())
      .filter(Boolean);
    const tokenPattern = new RegExp(`^\\[\\[AFBEELDING\\s+${imageId}\\]\\]$`, 'i');
    const idx = blocks.findIndex((b) => tokenPattern.test(b));
    if (idx === -1) return;
    const targetIdx = idx + direction;
    if (targetIdx < 0 || targetIdx >= blocks.length) return;
    const nextBlocks = [...blocks];
    const [moved] = nextBlocks.splice(idx, 1);
    nextBlocks.splice(targetIdx, 0, moved);
    onChangeParagraphs(editorTextToParagraphs(nextBlocks.join('\n\n'), images));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-[11px] font-medium text-slate-600">
          {label}
        </label>
        <label
          htmlFor={`${id}-upload`}
          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded border transition-colors whitespace-nowrap shrink-0 ${
            isBusy
              ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
              : 'bg-[#F2F6F4] text-[#143627] border-[#CBD8D1] hover:border-[#143627] hover:bg-[#E7EEEA] cursor-pointer'
          }`}
          title="Afbeelding(en) uploaden op cursorpositie (PNG, JPG, WebP, GIF)"
        >
          {isBusy ? (
            <Loader2 className="w-3 h-3 animate-spin text-[#EAB308]" />
          ) : (
            <ImagePlus className="w-3 h-3 text-[#143627]" />
          )}
          <span>Afbeelding invoegen</span>
          <input
            id={`${id}-upload`}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            disabled={isBusy}
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                void handleUploadFiles(files);
              }
              e.target.value = '';
            }}
            className="sr-only"
          />
        </label>
      </div>

      <textarea
        ref={textareaRef}
        id={id}
        rows={rows}
        value={editorText}
        placeholder={placeholder}
        onSelect={syncSelection}
        onKeyUp={syncSelection}
        onClick={syncSelection}
        onBlur={syncSelection}
        onPaste={(e) => {
          void handlePaste(e);
        }}
        onDragOver={(e) => {
          if (
            Array.from(e.dataTransfer?.types ?? []).some(
              (t) => t === 'Files' || t === 'text/html',
            )
          ) {
            e.preventDefault();
            setIsDragging(true);
          }
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          void handleDrop(e);
        }}
        onChange={(e) => {
          syncSelection();
          onChangeParagraphs(editorTextToParagraphs(e.target.value, images));
        }}
        className={`w-full px-2 py-1.5 text-xs border rounded leading-relaxed transition-colors ${
          isDragging
            ? 'border-[#EAB308] bg-amber-50/50 ring-1 ring-[#EAB308]'
            : 'border-[#D9E2DD] bg-white focus:outline-none focus:border-[#143627] focus:ring-1 focus:ring-[#143627]'
        }`}
      />

      <p className="text-[10.5px] text-slate-500 leading-snug">
        Plak direct met <kbd className="px-1 py-0.5 font-mono text-[10px] bg-[#F2F6F4] border border-[#D9E2DD] rounded">Ctrl+V</kbd> (vanuit browserselectie, &lsquo;Afbeelding kopiëren&rsquo; of screenshot), sleep een bestand in het vak, of klik op <strong>Afbeelding invoegen</strong>.
      </p>

      {feedback && (
        <div
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`px-2.5 py-1.5 text-[11px] rounded border leading-snug ${
            feedback.kind === 'error'
              ? 'bg-red-50 text-red-900 border-red-200'
              : 'bg-[#F2F6F4] text-[#143627] border-[#D9E2DD]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Detected [Plak hier Figuur ...] placeholders for 1-click replacement */}
      {detectedPlaceholders.length > 0 && (
        <div className="space-y-1.5 p-2 bg-amber-50/70 border border-amber-200 rounded">
          <span className="block text-[10.5px] font-semibold text-amber-950">
            Figuur-placeholder(s) gedetecteerd — vervang direct of plak op de regel met Ctrl+V:
          </span>
          {detectedPlaceholders.map((ph) => (
            <div
              key={`${ph.paragraphIndex}-${ph.rawText.slice(0, 24)}`}
              className="flex items-center justify-between gap-2 bg-white border border-amber-200 rounded px-2 py-1.5"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-[#143627] truncate">
                  {ph.suggestedCaption || ph.rawText}
                </p>
                {ph.fileNameHint && (
                  <p className="text-[10px] font-mono text-slate-500 truncate">
                    {ph.fileNameHint}
                  </p>
                )}
              </div>
              <label className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[10.5px] font-semibold text-white bg-[#143627] hover:bg-[#0e281d] rounded cursor-pointer whitespace-nowrap">
                <ImagePlus className="w-3 h-3 text-[#EAB308]" />
                <span>Uploaden</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  disabled={isBusy}
                  onChange={(e) => {
                    const files = e.target.files;
                    if (files && files.length > 0) {
                      void handleUploadFiles(files, {
                        replacePlaceholderIndex: ph.paragraphIndex,
                        suggestedCaption: ph.suggestedCaption,
                      });
                    }
                    e.target.value = '';
                  }}
                  className="sr-only"
                />
              </label>
            </div>
          ))}
        </div>
      )}

      {/* Visual gallery of embedded images in this prose block */}
      {images.length > 0 && (
        <div className="space-y-1.5 pt-0.5">
          <span className="block text-[10.5px] font-semibold text-[#143627]">
            Ingevoegde afbeeldingen ({images.length}) — verplaats met{' '}
            <code className="font-mono text-[10px] bg-[#F2F6F4] px-1 rounded">[[AFBEELDING N]]</code>
          </span>
          {images.map((img) => (
            <div
              key={img.id}
              className="flex items-start gap-2 p-2 bg-[#F8FAFC] border border-[#D9E2DD] rounded"
            >
              <img
                src={img.dataUrl}
                alt={img.caption || `Afbeelding ${img.id}`}
                className="w-16 h-12 object-contain bg-white border border-[#E2E8F0] rounded-xs shrink-0"
              />
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-mono font-bold text-[#143627] bg-[#E7EEEA] px-1.5 py-0.5 rounded">
                    [[AFBEELDING {img.id}]]
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => handleMoveImage(img.id, -1)}
                      title="Verplaats afbeelding één alinea omhoog"
                      aria-label={`Verplaats afbeelding ${img.id} omhoog`}
                      className="p-1 text-slate-500 hover:text-[#143627] hover:bg-[#E7EEEA] rounded"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveImage(img.id, 1)}
                      title="Verplaats afbeelding één alinea omlaag"
                      aria-label={`Verplaats afbeelding ${img.id} omlaag`}
                      className="p-1 text-slate-500 hover:text-[#143627] hover:bg-[#E7EEEA] rounded"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <label
                      title="Afbeelding vervangen door ander bestand"
                      aria-label={`Vervang afbeelding ${img.id}`}
                      className="p-1 text-slate-500 hover:text-[#143627] hover:bg-[#E7EEEA] rounded cursor-pointer"
                    >
                      <Replace className="w-3 h-3" />
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        disabled={isBusy}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            void handleReplaceImageFile(img.id, file);
                          }
                          e.target.value = '';
                        }}
                        className="sr-only"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(img.id)}
                      title="Afbeelding verwijderen"
                      aria-label={`Verwijder afbeelding ${img.id}`}
                      className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={img.caption}
                  onChange={(e) => handleUpdateCaption(img.id, e.target.value)}
                  placeholder="Bijschrift onder afbeelding (optioneel — laat leeg voor alleen grafiek)"
                  aria-label={`Bijschrift afbeelding ${img.id}`}
                  className="w-full px-2 py-1 text-[11px] border border-[#D9E2DD] rounded bg-white text-slate-700 focus:outline-none focus:border-[#143627]"
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
