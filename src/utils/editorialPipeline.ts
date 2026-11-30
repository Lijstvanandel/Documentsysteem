import type { IntegrityCheckResult, PipelineAuditMetadata, ReportData } from '../types/report';
import {
  auditQuoteListAgainstSource,
  deduplicateBibliographyEntries,
  isPriorityBulletGrounded,
  normalizeForSourceMatch,
  validateSectionSequence,
} from './groundingRules';

export const AI_CLICHE_BLACKLIST: readonly string[] = [
  'bovendien',
  'daarnaast',
  'tevens',
  'enerzijds',
  'anderzijds',
  'in een tijd waarin',
  'het veranderende landschap',
  'fundamenteel',
  'exhaustief',
  'onmiskenbaar',
  'ten diepste',
  'cruciaal',
  'essentieel',
  'diepgaand',
  'de sleutel tot succes',
  'een stap in de goede richting',
  'het is belangrijk om te begrijpen dat',
  'de vraag is niet óf maar hóe',
  'de vraag is niet of maar hoe',
];

const DATA_IMAGE_URI_REGEX = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const MARKDOWN_DATA_IMAGE_REGEX = /!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+)\)/gi;

export function stripDataImageUris(text: string): string {
  if (!text) return text;
  return text
    .replace(MARKDOWN_DATA_IMAGE_REGEX, (_m, alt: string) => (alt.trim() ? ` ${alt.trim()} ` : ' '))
    .replace(DATA_IMAGE_URI_REGEX, ' ');
}

function mapOutsideUrls(input: string, transform: (segment: string) => string): string {
  const urlOrDataRegex = /(?:https?:\/\/[^\s<>"')\]]+|data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)/gi;
  let result = '';
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = urlOrDataRegex.exec(input)) !== null) {
    if (match.index > cursor) {
      result += transform(input.slice(cursor, match.index));
    }
    result += match[0];
    cursor = match.index + match[0].length;
  }
  if (cursor < input.length) {
    result += transform(input.slice(cursor));
  }
  return result || transform(input);
}

function mapOutsideCodeFences(input: string, transform: (chunk: string) => string): string {
  if (!input) return input;
  const lines = input.split('\n');
  let inFence = false;
  let normalBuffer: string[] = [];
  const out: string[] = [];

  const flushNormal = () => {
    if (normalBuffer.length > 0) {
      out.push(transform(normalBuffer.join('\n')));
      normalBuffer = [];
    }
  };

  for (const line of lines) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      if (!inFence) {
        flushNormal();
        inFence = true;
        out.push(line);
      } else {
        out.push(line);
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      out.push(line);
    } else {
      normalBuffer.push(line);
    }
  }
  flushNormal();
  return out.join('\n');
}

export function stripHtmlComments(input: string): string {
  if (!input) return input;
  return mapOutsideCodeFences(input, (chunk) =>
    chunk
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\n{3,}/g, '\n\n'),
  );
}

const KNOWN_TECH_ALPHANUMERIC_STEMS = new Set([
  'm',
  'km',
  'cm',
  'mm',
  'dm',
  'co',
  'no',
  'so',
  'ch',
  'pm',
  'mp',
  'utf',
  'css',
  'http',
  'https',
  'web',
  'gpt',
  'sha',
  'crc',
  'base',
  'html',
  'ps',
  'xbox',
  'covid',
  'iso',
  'tls',
  'ipv',
  'win',
  'wgs',
  'ahn',
  'epsg',
  'imgeo',
  'geojson',
  'wms',
  'wmts',
  'wfs',
  'edr',
  'ogc',
  'stac',
  'scd',
  'crs',
  'proj',
  'oco',
  'sds',
  'sen',
  'esp',
  'cvdr',
  'lv',
  'gm',
  'nl',
  'esri',
  'v',
  'l',
  'k',
  'd',
  'g',
  'b',
  'a',
  'f',
  'q',
  's',
  't',
]);

const SAFE_SHORT_DUTCH_WORDS_WITH_FOOTNOTE = new Set([
  'is',
  'op',
  'na',
  'in',
  'zo',
  'nu',
  'we',
  'er',
  'je',
  'al',
  'af',
  'om',
  'te',
  'me',
  'ze',
  'ha',
]);

function resolveAndStripReferenceImages(input: string): string {
  if (!input) return input;
  const lines = input.split('\n');
  const imageDefs = new Map<string, string>();
  const keptLines: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      keptLines.push(line);
      continue;
    }
    if (!inFence) {
      const defMatch = line.match(
        /^\s*\[([a-zA-Z0-9_-]+)\]:\s*<?(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+?)>?\s*$/i,
      );
      if (defMatch) {
        const key = defMatch[1].trim().toLowerCase();
        const cleanUri = defMatch[2].replace(/\s+/g, '');
        if (cleanUri.length > 32) {
          imageDefs.set(key, cleanUri);
        }
        continue;
      }
    }
    keptLines.push(line);
  }

  return mapOutsideCodeFences(keptLines.join('\n'), (chunk) =>
    chunk
      .replace(/!\[([^\]]*)\]\[([a-zA-Z0-9_-]+)\]/g, (_m, alt: string, id: string) => {
        const resolved = imageDefs.get(id.trim().toLowerCase());
        return resolved ? `![${alt}](${resolved})` : '';
      })
      .replace(/^[ \t]+(?=!\[[^\]]*\]\(data:image\/)/gm, '')
      .replace(/(!\[[^\]]*\]\(data:image\/[^)]+\))[ \t]+$/gm, '$1'),
  );
}

const CODE_LANG_LINE_REGEX =
  /^(?:\*\*)?(JavaScript|TypeScript|JSON|GeoJSON|SQL|Python|HTML|CSS|Bash|Shell|YAML|XML|CSV|TSV|Codefragment)(?:\*\*)?\s*$/i;
const CSV_SEMICOLON_ROW_REGEX = /^[^;\n]{1,120}(?:;[^;\n]*){2,}$/;
const CSV_COMMA_HEADER_REGEX = /^[A-Za-z_][A-Za-z0-9_.-]*(?:,[A-Za-z_][A-Za-z0-9_.-]*){2,}$/;
const CODE_START_HINT_REGEX =
  /^(?:\{|\[|\/\/|\/\*|const\s+|let\s+|var\s+|function\s+|async\s+|import\s+|export\s+|class\s+|CREATE\s+|SELECT\s+|"[^"]+"\s*:|<[a-zA-Z!]|[^;\n]{1,60}(?:;[^;\n]*){2,})/;

function unescapeDocsCodeLine(rawLine: string): string {
  const withoutTrailingPad = rawLine.replace(/[ \t]+$/, '');
  return withoutTrailingPad.replace(/\\([.\\&()!+_\[\]:\-/#*=<>{}|?`~$])/g, '$1');
}

function updateCodeBraceDepth(line: string, currentDepth: number): number {
  let depth = currentDepth;
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;
  for (let idx = 0; idx < line.length; idx++) {
    const ch = line[idx];
    const next = idx + 1 < line.length ? line[idx + 1] : '';
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (!quote && ch === '/' && next === '/') {
      break;
    }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth = Math.max(0, depth - 1);
  }
  return depth;
}

function wrapUnfencedDocsCodeBlocks(input: string): string {
  if (!input) return input;
  const lines = input.split('\n');
  const out: string[] = [];
  let inExistingFence = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inExistingFence = !inExistingFence;
      out.push(line);
      i++;
      continue;
    }

    if (inExistingFence) {
      out.push(line);
      i++;
      continue;
    }

    const langMatch = trimmed.match(CODE_LANG_LINE_REGEX);
    if (langMatch) {
      let nextIdx = i + 1;
      while (nextIdx < lines.length && !lines[nextIdx].trim()) {
        nextIdx++;
      }
      if (nextIdx < lines.length) {
        const peekClean = unescapeDocsCodeLine(lines[nextIdx]).trim();
        const rawLang = langMatch[1].toLowerCase();
        const isCsvHint = CSV_SEMICOLON_ROW_REGEX.test(peekClean) || CSV_COMMA_HEADER_REGEX.test(peekClean);
        if (CODE_START_HINT_REGEX.test(peekClean) || (rawLang === 'codefragment' && isCsvHint)) {
          const fenceLang =
            rawLang === 'geojson'
              ? 'json'
              : rawLang === 'codefragment'
                ? isCsvHint
                  ? 'csv'
                  : 'text'
                : rawLang;
          const isJsonLike = fenceLang === 'json';
          const isCsvLike = fenceLang === 'csv';
          const csvDelim = peekClean.includes(';') ? ';' : ',';
          const codeLines: string[] = [];
          let depth = 0;
          let j = nextIdx;

          while (j < lines.length) {
            const candidateRaw = lines[j];
            const candidateTrimmed = candidateRaw.trim();

            if (/^(?:```|~~~)/.test(candidateTrimmed)) {
              break;
            }
            if (/^#{1,6}\s+\S/.test(candidateTrimmed) || /^\s*\|.*\|\s*$/.test(candidateTrimmed)) {
              break;
            }
            if (CODE_LANG_LINE_REGEX.test(candidateTrimmed)) {
              break;
            }

            if (!candidateTrimmed) {
              let lookIdx = j + 1;
              while (lookIdx < lines.length && !lines[lookIdx].trim()) {
                lookIdx++;
              }
              if (lookIdx >= lines.length) {
                break;
              }
              const lookClean = unescapeDocsCodeLine(lines[lookIdx]).trim();
              if (/^#{1,6}\s+\S/.test(lookClean) || CODE_LANG_LINE_REGEX.test(lookClean)) {
                break;
              }
              if (isCsvLike) {
                if (!lookClean.includes(csvDelim)) break;
              } else if (depth <= 0) {
                const looksLikeContinuation = isJsonLike
                  ? /^(?:\{|\[|\]|\}|"[^"]+"\s*:)/.test(lookClean)
                  : /^(?:\/\/|\/\*|const\s+|let\s+|var\s+|function\s+|async\s+|import\s+|export\s+|class\s+|if\s*\(|for\s*\(|while\s*\(|return\b|[A-Za-z_$][\w$]*\.[A-Za-z_$]|\)|\}|\])/.test(
                      lookClean,
                    );
                if (!looksLikeContinuation) {
                  break;
                }
              }
              codeLines.push('');
              j++;
              continue;
            }

            const cleanedCodeLine = unescapeDocsCodeLine(candidateRaw);
            if (isCsvLike && !cleanedCodeLine.includes(csvDelim)) {
              break;
            }
            codeLines.push(cleanedCodeLine);
            depth = updateCodeBraceDepth(cleanedCodeLine, depth);
            j++;
          }

          while (codeLines.length > 0 && !codeLines[codeLines.length - 1].trim()) {
            codeLines.pop();
          }

          if (codeLines.length > 0) {
            out.push(`\`\`\`${fenceLang}`);
            out.push(...codeLines);
            out.push('```');
            i = j;
            continue;
          }
        }
      }
    }

    out.push(line);
    i++;
  }

  return out.join('\n');
}

function unwrapGoogleDocsMarkdownLinks(line: string): string {
  // 0. Replace broken Google Docs export placeholder `[unknown\_url](http://docs.google.com/unknown_url)` with a clean Dutch editorial note
  let out = line.replace(
    /\[unknown\\?_url\]\(https?:\/\/docs\.google\.com\/unknown_url\/?\)/gi,
    'Interne dossierverwijzing (bron-URL niet meegeëxporteerd vanuit Google Docs)',
  );
  // 1. Unwrap Docs URL links like `[https\://example.org/a](https://example.org/a)` keeping the clean URL
  out = out.replace(
    /(?<!!)\[https?(?:\\?:)\/\/[^\]\n]+\]\((https?:\/\/[^)\s]+)\)/gi,
    '$1',
  );
  // 2. Unwrap titled Markdown links `[Label](https://url)` outside images -> `Label (https://url)`
  out = out.replace(/(?<!!)\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, rawLabel: string, url: string) => {
    const cleanLabel = rawLabel.replace(/\\([.\\&()!+_\[\]:\-/|*~=])/g, '$1').trim();
    if (!cleanLabel) return url;
    if (cleanLabel === url || cleanLabel.includes(url)) return cleanLabel;
    return `${cleanLabel} (${url})`;
  });
  // 3. Unescape bare Google Docs escaped URLs (`https\://www\.example\.nl/...\_id`) so mapOutsideUrls protects them intact
  out = out.replace(/https?(?:\\?:)\/\/[^\s<>)"\]]+/gi, (rawUrl) =>
    rawUrl.replace(/\\([.\\&()!+_\[\]:\-/#*=<>{}|?`~$])/g, '$1'),
  );
  return out;
}

function unescapeGoogleDocsPunctuation(segment: string, isPipeTableLine = false): string {
  let s = segment
    .replace(/\\([.\\&()!+_\[\]:\-/#<>~=])/g, '$1')
    .replace(/\\\*/g, '*');
  if (!isPipeTableLine) {
    s = s.replace(/\\\|/g, '|');
  }
  return s;
}

function stripGoogleDocsPlainFootnoteDigits(
  segment: string,
  hasNumberedBib: boolean,
  maxBibNumber: number,
): string {
  const maxAllowed = hasNumberedBib && maxBibNumber > 0 ? Math.max(maxBibNumber, 15) : 99;
  const isValidBibNum = (nStr: string) => {
    const n = Number(nStr);
    return Number.isInteger(n) && n >= 1 && n <= maxAllowed;
  };
  const areValidBibList = (rawList: string) =>
    rawList
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .every(isValidBibNum);

  let s = segment;

  // Existing punctuation-glued footnote chips (including closing braces `{wsi}63`) + Unicode superscripts
  s = s
    .replace(
      /([^\d\s]|(?:19|20)\d{2})\.([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)(?=\s*$|\s+[A-ZÀ-ÖØ-Þ"”’)]|[A-ZÀ-ÖØ-Þ"”’)])/g,
      (m, pre: string, nums: string) => (areValidBibList(nums) ? `${pre}.` : m),
    )
    .replace(/([!?…”")\]\}])([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)(?=\s|$|[.,;:])/g, (m, pre: string, nums: string) =>
      areValidBibList(nums) ? pre : m,
    )
    .replace(/([.!?…”")\]\}])\s+([1-9]\d{0,2})(?=\s*$)/g, (m, pre: string, num: string) =>
      isValidBibNum(num) ? pre : m,
    )
    .replace(/([.,;:!?…”")\]\}])\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*/g, '$1')
    .replace(/(?<=\S)[¹⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹⁴⁵⁶⁷⁸⁹⁰]+)*(?=\s|$|[.,;:!?)”"])/g, '')
    .replace(/\s+[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*(?=\s*$)/g, '');

  // Closing italic/bold markers, years with bold/italic, or numeric bolds followed immediately by footnote digits
  s = s
    .replace(/([a-zA-ZÀ-ÿ)"”’][*_]{1,2})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, pre: string, num: string) =>
      isValidBibNum(num) ? pre : m,
    )
    .replace(/((?:19\d{2}|20[0-3]\d)[*_]{1,2})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, pre: string, num: string) =>
      isValidBibNum(num) ? pre : m,
    )
    .replace(/(\*\*(?:€\s*)?\d[\d.,]*\*\*)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, pre: string, num: string) =>
      isValidBibNum(num) ? pre : m,
    );

  // Temperature (°C), Kelvin (1000K-9999K), CRI/Ra & numeric ranges, thousands-grouped integers with glued footnote digits (1.00012, 3.2003), section refs (§4.2.7.5105), 65+/75+, domains, Percentage, Euro amounts, units, Natura 2000
  s = s
    .replace(/(°C)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, deg: string, num: string) =>
      isValidBibNum(num) ? deg : m,
    )
    .replace(/\b([1-9]\d{2,3}\s*K)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, kelvin: string, num: string) =>
      isValidBibNum(num) ? kelvin : m,
    )
    .replace(
      /\b((?:Ra|CRI)\s*(?:[≥>=]+\s*)?\d{2}\s+(?:tot|[–-])\s+\d{2})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
      (m, criRange: string, num: string) => (isValidBibNum(num) ? criRange : m),
    )
    .replace(
      /\b(\d{1,2})\s+(tot|[–-])\s+(\d{2})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
      (m, lowStr: string, sep: string, highStr: string, num: string) => {
        const low = Number(lowStr);
        const high = Number(highStr);
        if (low >= 10 && high > low && high <= low * 2 && isValidBibNum(num)) {
          return `${lowStr} ${sep} ${highStr}`;
        }
        return m;
      },
    )
    .replace(
      /(§\s*\d+(?:\.\d+){2,4}\.[1-9])([1-9]\d{1,2})(?=[.,;:!?)\]\s"”’]|$)/g,
      (m, secRef: string, num: string) => (isValidBibNum(num) ? secRef : m),
    )
    .replace(
      /(?<![§.\d])\b(\d{1,3}(?:\.\d{3})*\.\d00)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
      (m, groupedNum: string, num: string) => (isValidBibNum(num) ? groupedNum : m),
    )
    .replace(/(65\+|75\+)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, age: string, num: string) =>
      isValidBibNum(num) ? age : m,
    )
    .replace(/(\.(?:nl|com|org|net|eu|de|be))([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/gi, (m, tld: string, num: string) =>
      isValidBibNum(num) ? tld : m,
    )
    .replace(/(€\s*\d{1,3}(?:\.\d{3})*,\d{2})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, euro: string, num: string) =>
      isValidBibNum(num) ? euro : m,
    )
    .replace(/(€\s*\d{1,3}(?:\.\d{3})+)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, euro: string, num: string) =>
      isValidBibNum(num) ? euro : m,
    )
    .replace(/(\d+(?:[.,]\d+)?%)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g, (m, pct: string, num: string) =>
      isValidBibNum(num) ? pct : m,
    )
    .replace(
      /(\b\d[\d.,×x–-]*\s*(?:km|cm|mm|m))([4-9]|[1-9]\d{1,2})(?=[.,;:!?)\]\s"”’]|$)/gi,
      (m, unit: string, num: string) => (hasNumberedBib && isValidBibNum(num) ? unit : m),
    )
    .replace(
      /(\b\d+(?:[–-]\d+)?u)([1-9]\d{1,2})(?=[.,;:!?)\]\s"”’]|$)/gi,
      (m, timeUnit: string, num: string) => (hasNumberedBib && isValidBibNum(num) ? timeUnit : m),
    )
    .replace(/\b(Natura\s+2000)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/gi, (m, nat: string, num: string) =>
      isValidBibNum(num) ? nat : m,
    )
    .replace(/\b([A-Z]{2,5}-[1-9])([1-9]\d)(?=[.,;:!?)\]\s"”’]|$)/g, (m, code: string, num: string) =>
      hasNumberedBib && isValidBibNum(num) ? code : m,
    );

  // Malformed 5-7 digit years produced when Docs glues footnote numbers onto a calendar year (1950–2035),
  // while strictly protecting Rijksdriehoek (RD) coordinates, WGS84 decimal floats (6.202853), and coordinate arrays.
  s = s.replace(
    /(?<!(?:nr\.?|nummer|zaak|kenmerk|code|id|kvk|iban|tel|rd)\s*)(?<![.\d])\b((?:19[5-9]\d|20[0-2]\d|203[0-5]))([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/gi,
    (m, year: string, num: string, offset: number, fullStr: string) => {
      if (!hasNumberedBib && Number(num) > 45) return m;
      const before = fullStr.slice(Math.max(0, offset - 24), offset);
      const after = fullStr.slice(offset + m.length, offset + m.length + 18);
      if (/^\s*,\s*\d{5,6}/.test(after) || /(?:\bRD\b|\[)\s*(?:\d{5,6}\s*,\s*)*$/i.test(before)) {
        return m;
      }
      return isValidBibNum(num) ? year : m;
    },
  );

  // Snake_case technical/slug identifiers glued with footnote digits (e.g. `rewet_he3.`, `icoscp_core117)`, `Paspoort_aanvragen162.`)
  s = s.replace(
    /\b([A-Za-zÀ-ÖØ-öø-ÿ]{2,}(?:_[a-zà-öø-ÿ]{2,})+)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
    (m, ident: string, num: string) => (isValidBibNum(num) ? ident : m),
  );

  // 3-digit bus line numbers with glued footnote digits (4–6 digits total, e.g. `Lijn 42663.` -> `Lijn 426.`)
  if (hasNumberedBib) {
    s = s.replace(
      /\b((?:[Ll]ijn|[Bb]uslijn|[Nn]achtbus|[Nn]achtlijn)\s+\d{3})([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
      (m, lineRef: string, num: string) => (isValidBibNum(num) ? lineRef : m),
    );
  }

  // Words (incl. 's plurals like `pagina's63`, `API's2`, CamelCase/lowerCamelCase like `GetCapabilities26`/`nextLink47`, and 2-letter acronyms like `ID`/`BE`/`DE`/`VO`/`OV`/`RO`/`PO`/`BO`/`EU`) ending directly in footnote digits
  s = s.replace(
    /\b([a-zà-öø-ÿ]{2,}(?:-[a-zà-öø-ÿ]{2,})*(?:['’]s)?|[a-zà-öø-ÿ]+(?:[A-Z][a-zà-öø-ÿ]+)+(?:['’]s)?|[A-Z]{2,5}['’]s|[A-Z]{3,5}|ID|DE|BE|EU|VS|VK|VO|OV|RO|PO|BO|VN|[A-Z][a-zà-öø-ÿ]+(?:[A-Z][a-zà-öø-ÿ]+)+(?:['’]s)?|[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,}(?:-[A-ZÀ-ÖØ-Þa-zà-öø-ÿ]{2,})*(?:['’]s)?|[a-z]+-[A-Z]{2,5}['’]s)([1-9]\d{0,2})(?=[.,;:!?)\]\s"”’]|$)/g,
    (m, stem: string, num: string, offset: number, fullStr: string) => {
      if (!isValidBibNum(num)) return m;
      const hasPluralS = /['’]s$/i.test(stem);
      const bareStem = hasPluralS ? stem.slice(0, -2) : stem;
      const lowerBare = bareStem.toLowerCase();
      if (!hasPluralS && KNOWN_TECH_ALPHANUMERIC_STEMS.has(lowerBare)) return m;
      if (!hasPluralS && /^(?:base|sha|utf|crc|ipv|http|html|css|win)$/i.test(bareStem)) return m;
      if (!hasPluralS && /^(?:ID|DE|BE|EU|VS|VK|VO|OV|RO|PO|BO|VN)$/.test(stem)) {
        const prevChar = offset > 0 ? fullStr[offset - 1] : '';
        return hasNumberedBib && (offset === 0 || /[\s/(\[]/.test(prevChar)) ? stem : m;
      }
      if (!hasPluralS && stem.length === 2) {
        return hasNumberedBib && SAFE_SHORT_DUTCH_WORDS_WITH_FOOTNOTE.has(lowerBare) ? stem : m;
      }
      if (!hasPluralS && /^[A-Z]+$/.test(stem)) {
        return hasNumberedBib ? stem : m;
      }
      return stem;
    },
  );

  return s;
}

/**
 * Cleans Google Gemini Deep Research / Google Docs copy-paste artifacts without rewriting prose:
 * - Resolves reference-style base64 images (`![][image1]` + `[image1]: <data:image/...>`) into inline Markdown images
 * - Wraps unfenced Docs code blocks (`JavaScript  ` / `JSON  `) into clean Markdown code fences
 * - Strips HTML comments outside fenced code blocks
 * - Unwraps Docs `[https\://...](url)` links and backslash escapes (`1\.`, `B\&W`, `2027\)`, `\>`, `\<`)
 * - Normalizes `●` / `▪` / `○` bullet glyphs to standard Markdown bullets
 * - Converts `$CO_2$` / `CO_2` / `$NO_x$` / `$CH_4$` / `$N_2O$` into crisp Unicode subscripts
 * - Strips dangling Google Docs footnote chip digits (1-3 digits) glued to words, years, amounts, domains, °C, and punctuation
 * - Removes standalone boilerplate disclaimers (e.g. "This is for informational purposes only...")
 */
export function cleanDeepResearchArtifacts(rawMarkdown: string): string {
  if (!rawMarkdown) return rawMarkdown;

  const normalizedNewlines = rawMarkdown.replace(/\r\n/g, '\n');
  const withResolvedImages = resolveAndStripReferenceImages(normalizedNewlines);
  const withFencedCode = wrapUnfencedDocsCodeBlocks(withResolvedImages);

  const bibCandidateMatch = withFencedCode.match(
    /(?:^|\n)(?:#{1,6}\s*)?(?:\*\*)?(?:geconsolideerde\s+(?:literatuur|bronnen)(?:lijst)?|geciteerde?\s+werk(?:en)?|literatuurlijst|bronnen(?:lijst)?|bronvermelding|referenties)(?:\*\*)?:?\s*\n([\s\S]+)$/i,
  );
  let hasNumberedBib = false;
  let maxBibNumber = 0;
  if (bibCandidateMatch) {
    const bibTail = bibCandidateMatch[1];
    const numMatches = bibTail.match(/^(?:>\s*)?(?:\[(\d{1,3})\]|(\d{1,3})\\?[.)])\s+\S/gm) ?? [];
    if (numMatches.length >= 2) {
      hasNumberedBib = true;
      for (const nm of numMatches) {
        const val = Number((nm.match(/\d{1,3}/) ?? ['0'])[0]);
        if (val > maxBibNumber) maxBibNumber = val;
      }
    }
  }

  let insideBibSection = false;

  return mapOutsideCodeFences(withFencedCode, (chunk) => {
    const cleanedLines = chunk.split('\n').map((line) => {
      const trimmed = line.trim();

      // Strip HTML comment lines and inline comments
      let out = line.replace(/<!--[\s\S]*?-->/g, '');
      if (!out.trim()) {
        return trimmed.startsWith('<!--') ? '' : out;
      }

      // Strip standalone Gemini medical/AI boilerplate disclaimer lines
      if (
        /^This is for informational purposes only\.?\s*(?:For medical advice or diagnosis, consult a professional\.?)?$/i.test(
          out.trim(),
        )
      ) {
        return '';
      }

      // Drop standalone orphaned footnote chip numbers (e.g. a lone "1" or "1, 2" between prose lines)
      if (/^\s*[1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*\s*$/.test(out)) {
        return '';
      }

      // Unwrap Google Docs Markdown links & bare escaped URLs before URL preservation so clean URLs stay intact
      out = unwrapGoogleDocsMarkdownLinks(out);
      if (hasNumberedBib && !insideBibSection) {
        const maxUrlBib = maxBibNumber > 0 ? Math.max(maxBibNumber, 15) : 99;
        out = out.replace(/(https?:\/\/[^\s<>)"\]]+)/gi, (urlStr) =>
          urlStr.replace(
            /(\{[A-Za-z0-9_]+\}|=json|\.(?:png|jpe?g|svg|pdf|html?|xml|json|csv|zip)|\/api\/|\/Things|\/rewet_he|\/v1_0|(?:^|[\/-])(?:19[5-9]\d|20[0-2]\d|203[0-5]))([1-9]\d{0,2})([.,;:!?]?)$/i,
            (m, stem: string, num: string, punct: string) =>
              Number(num) <= maxUrlBib ? `${stem}${punct}` : m,
          ),
        );
      }

      const cleanCheckHeading = out.trim().replace(/\\([.\\&()!+_\[\]:\-/#<>~=])/g, '$1');
      if (BIB_HEADING_REGEX.test(cleanCheckHeading)) {
        insideBibSection = true;
      } else if (insideBibSection && /^#{1,3}\s+\S/.test(cleanCheckHeading) && !BIB_HEADING_REGEX.test(cleanCheckHeading)) {
        insideBibSection = false;
      }

      // Normalize Google Docs / PDF bullet glyphs (●, ▪, •) at line starts to Markdown `- `
      out = out.replace(/^(\s*)[●▪•]\s+/, '$1- ');
      out = out.replace(/^(\s*)[○◦]\s+/, '$1  - ');

      const isPipeTableLine = /^\s*\|.*\|\s*$/.test(out);

      return mapOutsideUrls(out, (segment) => {
        let s = segment;

        // Clean replacement characters (U+FFFD): restore Dutch hyphenation e.g. woonen -> woon- en
        s = s.replace(/([a-zà-öø-ÿ])\uFFFD([a-zà-öø-ÿ])/gi, '$1- $2');
        s = s.replace(/\uFFFD/g, '');

        // Unescape Google Docs backslash punctuation (`1\.`, `B\&W`, `2027\)`, `Didam\-bestendig`, `\>`, `\<`)
        s = unescapeGoogleDocsPunctuation(s, isPipeTableLine);

        // Decode common HTML entities leaked from rich text / PDF extraction
        s = s
          .replace(/&euro;|\bEuro;/g, '€')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&ndash;/gi, '–')
          .replace(/&mdash;/gi, '—');

        // Normalize LaTeX / ASCII chemical subscripts and inline LaTeX math formulas cleanly
        s = s
          .replace(/\$?\bCO_\{?2\}?\$?/g, 'CO₂')
          .replace(/\$?\bNO_\{?x\}?\$?/gi, 'NOₓ')
          .replace(/\$?\bCH_\{?4\}?\$?/g, 'CH₄')
          .replace(/\$?\bN_\{?2\}?O\$?/g, 'N₂O')
          .replace(/\$?\bPM_?\{?2[.,]5\}?\$?/gi, 'PM2,5');
        s = normalizeInlineLatexMath(s);

        if (!insideBibSection) {
          s = stripGoogleDocsPlainFootnoteDigits(s, hasNumberedBib, maxBibNumber);
        }

        return s;
      });
    });

    return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n');
  });
}

/**
 * Normalizes straight quotes and double hyphens into typographic curly quotes and en-dashes
 * without altering URLs, fenced code blocks, or numeric tokens, and cleans common PDF/Docs glitches.
 */
export function normalizeTypography(input: string): string {
  if (!input) return input;

  return mapOutsideCodeFences(input, (chunk) => {
    const withoutComments = unwrapGoogleDocsMarkdownLinks(chunk.replace(/<!--[\s\S]*?-->/g, ''));
    return mapOutsideUrls(withoutComments, (segment) => {
      let output = segment;

      // Clean chemical notations, Docs backslash escapes, broken HTML entities, and stray replacement characters
      output = unescapeGoogleDocsPunctuation(output, false)
        .replace(/([a-zà-öø-ÿ])\uFFFD([a-zà-öø-ÿ])/gi, '$1- $2')
        .replace(/\uFFFD/g, '')
        .replace(/&euro;|\bEuro;/g, '€')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&ndash;/gi, '–')
        .replace(/&mdash;/gi, '—')
        .replace(/\$?\bCO_\{?2\}?\$?/g, 'CO₂')
        .replace(/\$?\bNO_\{?x\}?\$?/gi, 'NOₓ')
        .replace(/\$?\bCH_\{?4\}?\$?/g, 'CH₄')
        .replace(/\$?\bN_\{?2\}?O\$?/g, 'N₂O')
        .replace(/\$?\bPM_?\{?2[.,]5\}?\$?/gi, 'PM2,5');
      output = normalizeInlineLatexMath(output);

      // Strip stray ASCII & Unicode superscript chips attached directly to punctuation or end of citations
      output = output
        .replace(/([^\d\s]|(?:19|20)\d{2})\.(?:[1-9]\d?(?:\s*,\s*[1-9]\d?)*)(?=\s*$|\s+[A-ZÀ-ÖØ-Þ"”’)]|[A-ZÀ-ÖØ-Þ"”’)])/g, '$1.')
        .replace(/([!?…”")\]])(?:[1-9]\d?(?:\s*,\s*[1-9]\d?)*)(?=\s|$|[.,;:])/g, '$1')
        .replace(/([.,;:!?…”")\]])\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*/g, '$1')
        .replace(/(?<=\S)[¹⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹⁴⁵⁶⁷⁸⁹⁰]+)*(?=\s|$|[.,;:!?)”"])/g, '')
        .replace(/\s+[¹²³⁴⁵⁶⁷⁸⁹⁰]+(?:\s*[,;\-–]\s*[¹²³⁴⁵⁶⁷⁸⁹⁰]+)*(?=\s*$)/g, '');

      // Replace spaced double hyphens with en-dash (e.g. " -- " -> " – ")
      output = output.replace(/\s--\s/g, ' – ');

      // Replace straight double quotes around text with Dutch/typographic curly quotes
      output = output.replace(/(^|[\s(\[„])"([^"\n]+)"/g, '$1“$2”');

      // Replace apostrophes inside words (e.g. alinea's, risico's, 't)
      output = output.replace(/([a-zA-Z0-9À-ÿ])'([a-zA-Z0-9À-ÿ])/g, '$1’$2');
      output = output.replace(/(^|\s)'([a-zA-ZÀ-ÿ])/g, '$1‘$2');

      // Strip leaked internal Pass-1 reference markers like "(Q005)", "(F006, F007)", "[F001]"
      output = output
        .replace(/\s*\((?:[FQ]\d{2,4}(?:\s*[,;\-–]\s*[FQ]\d{2,4})*)\)/g, '')
        .replace(/\s*\[(?:[FQ]\d{2,4}(?:\s*[,;\-–]\s*[FQ]\d{2,4})*)\]/g, '');

      // Fix missing space after colon, comma (incl. APA year-month dates), abbreviations, or closing paren before words
      output = output.replace(/([a-zA-ZÀ-ÿ]):([A-ZÀ-ÖØ-Þa-zà-öø-ÿ])/g, '$1: $2');
      output = output.replace(
        /([a-zA-ZÀ-ÿ0-9)]),([A-ZÀ-ÖØ-Þ]{2,}\b|[A-Za-zÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,})/g,
        '$1, $2',
      );
      output = output.replace(
        /\b((?:19|20)\d{2}),(\d{1,2}\s+(?:januari|februari|maart|april|mei|juni|juli|augustus|september|oktober|november|december|jan|feb|mrt|apr|jun|jul|aug|sep|okt|nov|dec)\b)/gi,
        '$1, $2',
      );
      output = output.replace(
        /\b(t\.o\.v\.|m\.b\.t\.|i\.c\.m\.|i\.p\.v\.|d\.m\.v\.|n\.a\.v\.|p\.m\.v\.|o\.a\.)([A-ZÀ-ÖØ-Þa-zà-öø-ÿ])/gi,
        '$1 $2',
      );
      output = output.replace(/\bvan(B&W)\b/g, 'van $1');
      output = output.replace(/(\([^\n()]{2,}\))([A-ZÀ-ÖØ-Þa-zà-öø-ÿ])/g, '$1 $2');
      output = output.replace(/([a-zà-öø-ÿ]{2,})\(([A-ZÀ-ÖØ-Þ])/g, '$1 ($2');

      // Fix unambiguous PDF extraction word-join & bullet-O glitches
      output = output
        .replace(/\bvoldoetjuridisch\b/gi, 'voldoet juridisch')
        .replace(/\bdirectte\b/gi, 'direct te')
        .replace(/\bdeBlesse\b/g, 'De Blesse')
        .replace(/\boffractienaam\b/gi, 'of fractienaam')
        .replace(/\bverifieerttekenbevoegdheid\b/gi, 'verifieert tekenbevoegdheid')
        .replace(/\bnietlouter\b/gi, 'niet louter')
        .replace(/\bMetingang\b/g, 'Met ingang')
        .replace(/\bmetingang\b/g, 'met ingang')
        .replace(/\bnietin\b/gi, 'niet in')
        .replace(/\bDirectrealiseerbaar\b/g, 'Direct realiseerbaar')
        .replace(/\bdirectrealiseerbaar\b/gi, 'direct realiseerbaar')
        .replace(/\btotregistratie\b/gi, 'tot registratie')
        .replace(/\bvierlokale\b/gi, 'vier lokale')
        .replace(/\bvoorlokale\b/gi, 'voor lokale')
        .replace(/\bachterlandelijke\b/gi, 'achter landelijke')
        .replace(/\bmetlandelijke\b/gi, 'met landelijke')
        .replace(/\bbesluittot\b/gi, 'besluit tot')
        .replace(/\bmachtsdriftrichting\b/gi, 'machtsdrift richting')
        .replace(/\bUiterstfeltegen\b/g, 'Uiterst fel tegen')
        .replace(/\buiterstfeltegen\b/g, 'uiterst fel tegen')
        .replace(/\bActorin\b/g, 'Actor in')
        .replace(/\bactorin\b/g, 'actor in')
        .replace(/\bOnbeperktjezelf\b/g, 'Onbeperkt jezelf')
        .replace(/\bReflectieBegroting\b/g, 'Reflectie Begroting')
        .replace(/\bhetBOIP\b/gi, 'het BOIP')
        .replace(/\bOQ([1-4]\s+20\d{2})\b/g, 'Q$1');

      // Clean leftover space before sentence punctuation (after marker removal) & collapse double spaces
      output = output
        .replace(/\s+([.,;:!?])/g, '$1')
        .replace(/([^\n ]) {2,}/g, '$1 ');

      return output;
    });
  });
}

export type ParsedConsensusLine =
  | { kind: 'numeric'; percentage: number; context: string }
  | { kind: 'qualitative'; cleanValue: string };

/**
 * Parses a Consensus / Draagvlak / Steun line cleanly regardless of bold wrappers (`**Consensus: 90%**`)
 * or bullet prefixes (`- **Consensus:** 45% (context)`), returning either a bounded numeric ratio or clean text.
 */
export function parseConsensusLine(rawLine: string): ParsedConsensusLine | null {
  const withoutBullet = rawLine.trim().replace(/^[-*•]\s+/, '').trim();
  if (!withoutBullet) return null;

  // Strip symmetric or trailing unbalanced markdown bold wrappers
  const unwrapped = withoutBullet.replace(/\*\*/g, '').trim();
  const numericMatch = unwrapped.match(
    /^(?:(?:consensus|draagvlak|steun)\s*:\s*)+(\d{1,3}(?:[.,]\d+)?)\s*%?\s*(?:\(([^)]+)\)|[-–—]\s*(.+)|([^(\-–—].+))?$/i,
  );
  if (numericMatch) {
    const parsedNum = Number(numericMatch[1].replace(',', '.'));
    if (Number.isFinite(parsedNum) && parsedNum >= 0 && parsedNum <= 100) {
      const rawContext = (
        numericMatch[2] ||
        numericMatch[3] ||
        numericMatch[4] ||
        ''
      ).trim();
      const cleanedContext = /^(?:consensus|onbekend)$/i.test(rawContext) ? '' : rawContext;
      return {
        kind: 'numeric',
        percentage: Math.round(parsedNum * 10) / 10,
        context: cleanedContext,
      };
    }
  }

  const qualMatch = unwrapped.match(/^(?:(?:consensus|draagvlak|steun)\s*:\s*)+(.+)$/i);
  if (qualMatch) {
    const cleanValue = qualMatch[1].trim();
    if (cleanValue) {
      return { kind: 'qualitative', cleanValue };
    }
  }

  return null;
}

/**
 * Extracts significant numbers, percentages, euro amounts, and years from text
 * for deterministic Pass 3 integrity verification.
 */
export function extractNumbersAndYears(text: string): string[] {
  if (!text) return [];
  const sanitized = stripDataImageUris(text);
  const matches = sanitized.match(/\b\d+(?:[.,]\d+)?%?(?!\w)/g) ?? [];
  const unique = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,]+$/, '');
    if (cleaned.length >= 2 || cleaned.includes('%')) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique);
}

export function findBlacklistMatches(text: string): string[] {
  if (!text) return [];
  const lower = stripDataImageUris(text).toLowerCase();
  const hits: string[] = [];

  for (const phrase of AI_CLICHE_BLACKLIST) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-zA-ZÀ-ÿ])${escaped}([^a-zA-ZÀ-ÿ]|$)`, 'i');
    if (regex.test(lower)) {
      hits.push(phrase);
    }
  }
  return hits;
}

function getSentenceBand(wordCount: number): 'short' | 'medium' | 'long' {
  if (wordCount <= 10) return 'short';
  if (wordCount <= 19) return 'medium';
  return 'long';
}

export function checkBurstiness(paragraph: string): {
  sentenceLengths: number[];
  uniformRunCount: number;
  warning: boolean;
} {
  const cleanParagraph = stripDataImageUris(paragraph).trim();
  if (!cleanParagraph) {
    return {
      sentenceLengths: [],
      uniformRunCount: 0,
      warning: false,
    };
  }
  const sentences = cleanParagraph
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const sentenceLengths = sentences.map(
    (s) => s.split(/\s+/).filter(Boolean).length,
  );

  let maxRun = 0;
  let currentRun = 0;
  let prevBand: 'short' | 'medium' | 'long' | null = null;

  for (const len of sentenceLengths) {
    const band = getSentenceBand(len);
    if (band === prevBand) {
      currentRun += 1;
    } else {
      currentRun = 1;
      prevBand = band;
    }
    if (currentRun > maxRun) {
      maxRun = currentRun;
    }
  }

  return {
    sentenceLengths,
    uniformRunCount: maxRun,
    warning: maxRun >= 5,
  };
}

export function collectReportProse(report: ReportData): string {
  const chunks: string[] = [
    report.cover.title,
    report.cover.chapterLabel,
    report.cover.subtitle,
    ...report.introduction.prioritiesBox,
    ...report.introduction.paragraphs.map(stripDataImageUris),
  ];

  for (const b of report.introduction.bullets ?? []) {
    chunks.push(b.boldLead, b.text);
  }
  for (const t of report.introduction.tables ?? []) {
    chunks.push(t.caption, ...t.headers, ...t.rows.flat(), t.unitAndSource ?? '');
  }

  for (const item of report.items) {
    chunks.push(item.number, item.title, item.partyManifestoQuote, item.consensusContext);
    chunks.push(
      ...item.proseParagraphs
        .filter((p) => !/^\[\[OS_TABLE_\d+\]\]$/.test(p.trim()))
        .map(stripDataImageUris),
    );
    for (const b of item.analysisBullets) {
      chunks.push(b.boldLead, b.text);
    }
    for (const m of item.marginNotes) {
      chunks.push(m.text);
    }
    for (const t of item.tables) {
      chunks.push(t.caption, ...t.headers, ...t.rows.flat(), t.unitAndSource ?? '');
    }
    for (const q of item.evidenceQuotes) {
      chunks.push(q.quote, q.apaCitation);
    }
    if (item.concreteAction) {
      chunks.push(
        item.concreteAction.headline,
        item.concreteAction.proposedInstrument,
        item.concreteAction.summary,
      );
    }
    if (item.consensusPercentage !== null) {
      chunks.push(`${item.consensusPercentage}%`, String(item.consensusPercentage));
    }
  }

  chunks.push(...report.conclusion.paragraphs.map(stripDataImageUris));
  for (const b of report.conclusion.bullets ?? []) {
    chunks.push(b.boldLead, b.text);
  }
  for (const t of report.conclusion.tables ?? []) {
    chunks.push(t.caption, ...t.headers, ...t.rows.flat(), t.unitAndSource ?? '');
  }
  if (report.conclusion.concreteAction) {
    chunks.push(
      report.conclusion.concreteAction.headline,
      report.conclusion.concreteAction.proposedInstrument,
      report.conclusion.concreteAction.summary,
    );
  }
  chunks.push(...report.bibliography);

  return chunks.filter(Boolean).join('\n');
}

export function verifyReportIntegrity(
  rawSource: string,
  report: ReportData,
  auditMeta: PipelineAuditMetadata = {},
): IntegrityCheckResult {
  const sanitizedSource = cleanDeepResearchArtifacts(rawSource);
  const combinedOutput = collectReportProse(report);
  const blacklistHits = findBlacklistMatches(combinedOutput);

  const { lines: srcLines, block: bibBlock } = locateBibliographyBlock(sanitizedSource);
  const sourceForNumberCheck =
    bibBlock && bibBlock.entries.length > 0
      ? [
          ...srcLines.slice(0, bibBlock.startLineIdx),
          ...bibBlock.rescuedBodyLines,
          ...bibBlock.entries,
          ...srcLines.slice(bibBlock.endLineIdx + 1),
        ].join('\n')
      : sanitizedSource;

  const sourceNumbers = extractNumbersAndYears(sourceForNumberCheck);
  const outputNumbersSet = new Set(extractNumbersAndYears(combinedOutput));
  const missingNumbers = sourceNumbers.filter((num) => !outputNumbersSet.has(num));

  const paragraphsToCheck = [
    ...report.introduction.paragraphs,
    ...report.items.flatMap((item) => item.proseParagraphs),
    ...report.conclusion.paragraphs,
  ].filter((p) => !/^\[\[OS_TABLE_\d+\]\]$/.test(p.trim()));

  let uniformBurstinessParagraphs = 0;
  for (const p of paragraphsToCheck) {
    if (checkBurstiness(p).warning) {
      uniformBurstinessParagraphs += 1;
    }
  }

  const liveQuoteAudit = auditQuoteListAgainstSource(report.items, sanitizedSource);
  const normalizedSource = normalizeForSourceMatch(sanitizedSource);
  const unverifiedPriorities = report.introduction.prioritiesBox.filter(
    (p) => !isPriorityBulletGrounded(p, sanitizedSource, normalizedSource),
  );
  const seqValidation = validateSectionSequence(report.items);

  const mergedBlockedCitations = [
    ...(auditMeta.blockedCitations ?? []),
    ...liveQuoteAudit.blockedCitations,
  ];
  const totalTables = report.items.reduce((sum, item) => sum + item.tables.length, 0);

  return {
    blacklistHits,
    missingNumbers,
    uniformBurstinessParagraphs,
    totalSourceNumbers: sourceNumbers.length,
    verifiedQuoteCount: liveQuoteAudit.verifiedQuoteCount,
    blockedCitations: mergedBlockedCitations,
    unverifiedPriorities,
    repairedPriorities: Boolean(auditMeta.repairedPriorities),
    strippedLeakMarkers: auditMeta.strippedLeakMarkers ?? [],
    sectionOrderValid:
      seqValidation.valid && (auditMeta.sectionOrderValid ?? true),
    sectionOrderIssues:
      seqValidation.issues.length > 0
        ? seqValidation.issues
        : (auditMeta.sectionOrderIssues ?? []),
    lockedTableCount: auditMeta.lockedTableCount ?? totalTables,
    intactTableCount: auditMeta.intactTableCount ?? totalTables,
    captionFixesCount: auditMeta.captionFixesCount ?? 0,
    autoRepairedClichesCount: auditMeta.autoRepairedClichesCount ?? 0,
    overflowDetected: auditMeta.paginationSync?.overflowDetected,
    measuredTotalPages: auditMeta.paginationSync?.totalPages,
  };
}

export function normalizeReportTypography(report: ReportData): ReportData {
  return {
    cover: {
      ...report.cover,
      title: normalizeTypography(report.cover.title),
      subtitle: normalizeTypography(report.cover.subtitle),
      colofon: normalizeTypography(report.cover.colofon),
    },
    introduction: {
      ...report.introduction,
      title: normalizeTypography(report.introduction.title),
      subtitle: normalizeTypography(report.introduction.subtitle),
      prioritiesBox: report.introduction.prioritiesBox.map(normalizeTypography),
      paragraphs: report.introduction.paragraphs.map(normalizeTypography),
      ...(report.introduction.bullets
        ? {
            bullets: report.introduction.bullets.map((b) => ({
              boldLead: normalizeTypography(b.boldLead),
              text: normalizeTypography(b.text),
            })),
          }
        : {}),
      ...(report.introduction.tables
        ? {
            tables: report.introduction.tables.map((t) => ({
              ...t,
              caption: normalizeTypography(t.caption),
              headers: t.headers.map(normalizeTypography),
              rows: t.rows.map((row) => row.map(normalizeTypography)),
              unitAndSource: t.unitAndSource ? normalizeTypography(t.unitAndSource) : undefined,
            })),
          }
        : {}),
    },
    items: report.items.map((item) => ({
      ...item,
      title: normalizeTypography(item.title),
      partyManifestoQuote: normalizeTypography(item.partyManifestoQuote),
      consensusContext: normalizeTypography(item.consensusContext),
      proseParagraphs: item.proseParagraphs.map(normalizeTypography),
      analysisBullets: item.analysisBullets.map((b) => ({
        boldLead: normalizeTypography(b.boldLead),
        text: normalizeTypography(b.text),
      })),
      marginNotes: item.marginNotes.map((m) => ({
        ...m,
        text: normalizeTypography(m.text),
      })),
      tables: item.tables.map((t) => ({
        ...t,
        caption: normalizeTypography(t.caption),
        headers: t.headers.map(normalizeTypography),
        rows: t.rows.map((row) => row.map(normalizeTypography)),
        unitAndSource: t.unitAndSource ? normalizeTypography(t.unitAndSource) : undefined,
      })),
      evidenceQuotes: item.evidenceQuotes.map((eq) => ({
        quote: normalizeTypography(eq.quote),
        apaCitation: normalizeTypography(eq.apaCitation),
      })),
      concreteAction: item.concreteAction
        ? {
            headline: normalizeTypography(item.concreteAction.headline),
            proposedInstrument: normalizeTypography(item.concreteAction.proposedInstrument),
            summary: normalizeTypography(item.concreteAction.summary),
          }
        : null,
    })),
    conclusion: {
      ...report.conclusion,
      title: normalizeTypography(report.conclusion.title),
      paragraphs: report.conclusion.paragraphs.map(normalizeTypography),
      ...(report.conclusion.bullets
        ? {
            bullets: report.conclusion.bullets.map((b) => ({
              boldLead: normalizeTypography(b.boldLead),
              text: normalizeTypography(b.text),
            })),
          }
        : {}),
      ...(report.conclusion.tables
        ? {
            tables: report.conclusion.tables.map((t) => ({
              ...t,
              caption: normalizeTypography(t.caption),
              headers: t.headers.map(normalizeTypography),
              rows: t.rows.map((row) => row.map(normalizeTypography)),
              unitAndSource: t.unitAndSource ? normalizeTypography(t.unitAndSource) : undefined,
            })),
          }
        : {}),
      concreteAction: report.conclusion.concreteAction
        ? {
            headline: normalizeTypography(report.conclusion.concreteAction.headline),
            proposedInstrument: normalizeTypography(report.conclusion.concreteAction.proposedInstrument),
            summary: normalizeTypography(report.conclusion.concreteAction.summary),
          }
        : null,
    },
    bibliography: report.bibliography.map((b) => normalizeTypography(b)),
  };
}

function convertLatexBodyToUnicode(expr: string): string {
  let s = expr
    .replace(/\\(?:text|mathrm|mathbf|mathit|mathsf)\{([^}]*)\}/g, '$1')
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '$1/$2')
    .replace(/\\(?:geq|ge)(?![a-zA-Z])/g, ' ≥ ')
    .replace(/\\(?:leq|le)(?![a-zA-Z])/g, ' ≤ ')
    .replace(/\\times(?![a-zA-Z])/g, ' × ')
    .replace(/\\div(?![a-zA-Z])/g, ' ÷ ')
    .replace(/\\pm(?![a-zA-Z])/g, ' ± ')
    .replace(/\\approx(?![a-zA-Z])/g, ' ≈ ')
    .replace(/\\(?:neq|ne)(?![a-zA-Z])/g, ' ≠ ')
    .replace(/\\cdot(?![a-zA-Z])/g, ' · ')
    .replace(/\\infty(?![a-zA-Z])/g, '∞')
    .replace(/\\Delta(?![a-zA-Z])/g, 'Δ')
    .replace(/\\mu(?![a-zA-Z])/g, 'μ')
    .replace(/\\alpha(?![a-zA-Z])/g, 'α')
    .replace(/\\beta(?![a-zA-Z])/g, 'β')
    .replace(/\\gamma(?![a-zA-Z])/g, 'γ')
    .replace(/\\lambda(?![a-zA-Z])/g, 'λ')
    .replace(/\\sigma(?![a-zA-Z])/g, 'σ')
    .replace(/\\Omega(?![a-zA-Z])/g, 'Ω')
    .replace(/\\([%&#_{}])/g, '$1')
    .replace(/~/g, ' ')
    .replace(/(?<=[A-Za-z0-9)])\s*([=≥≤≈≠])\s*(?=[A-Za-z0-9(+-])/g, ' $1 ')
    .replace(/^=\s*(?=[A-Za-z0-9(+-])/g, '= ')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

/**
 * Converts inline LaTeX math expressions (`$=2.400~lm/(lm/W);$`, `$(CRI/Ra)$`, `$Ra\ge60$`, `\(...\)`, `$$...$$`)
 * into clean Unicode typography without affecting normal prose or currency amounts.
 */
export function normalizeInlineLatexMath(input: string): string {
  if (!input) return input;
  let out = input
    .replace(/\$\$([^$\n]{1,180})\$\$/g, (_m, inner: string) => convertLatexBodyToUnicode(inner))
    .replace(/\\\(([^\n]{1,180})\\\)/g, (_m, inner: string) => convertLatexBodyToUnicode(inner))
    .replace(/\\\[([^\n]{1,180})\\\]/g, (_m, inner: string) => convertLatexBodyToUnicode(inner))
    .replace(/\$([^$\n]{1,140})\$/g, (m, inner: string) => {
      const trimmed = inner.trim();
      if (!trimmed) return m;
      // Avoid matching accidental currency pairs like "$100 to $200" where inner has plain words without math tokens
      const hasLatexOrMathToken =
        /\\[a-zA-Z]+|[=~^_/<>≥≤×÷±]|^\([^()]+\)$|\b(?:CRI|Ra|lm|kWh|MWh|kW)\b/i.test(trimmed);
      if (!hasLatexOrMathToken) return m;
      return convertLatexBodyToUnicode(trimmed);
    });

  // Also convert bare LaTeX comparison/operator macros leaked outside $...$ while preserving trailing two-space Markdown hard breaks
  out = out
    .replace(/\\(?:geq|ge)(?![a-zA-Z])\s*/g, ' ≥ ')
    .replace(/\\(?:leq|le)(?![a-zA-Z])\s*/g, ' ≤ ')
    .replace(/\\times(?![a-zA-Z])\s*/g, ' × ')
    .replace(/\\approx(?![a-zA-Z])\s*/g, ' ≈ ')
    .replace(/\\pm(?![a-zA-Z])\s*/g, ' ± ')
    .replace(/([^\n ]) {2,}(?=\S)/g, '$1 ');

  return out;
}

export function bindNonBreakingUnits(input: string): string {
  if (!input) return input;
  return normalizeInlineLatexMath(input)
    .replace(/\bca\.\s+(?=\d)/gi, 'ca.\u00A0')
    .replace(/([+−-])\s*€\s*(?=\d)/g, '$1€\u00A0')
    .replace(/€\s+(?=\d)/g, '€\u00A0')
    .replace(/\b(\d[\d.,]*)\s+(?=kWh|MWh|GWh|lm\/W|lm|kW|MW|W|uur|jr\b)/g, '$1\u00A0')
    .replace(/\b(\d[\d.,]*)\s*\/\s*(?=jr|jaar|mnd|maand|dag|uur\b)/g, '$1\u00A0/\u00A0')
    .replace(/\/\s+(?=jr|jaar\b)/g, '/\u00A0');
}

export interface InlineFormatSegment {
  type: 'text' | 'bold' | 'italic' | 'sup';
  value: string;
}

/**
 * Splits text containing Markdown **bold**, *italic*, and superscript (`<sup>1</sup>`, `[^1]`, `^[1]`, `^1^`)
 * markers into structured inline segments while ignoring URLs and arithmetic expressions like 2*3*4.
 */
export function parseInlineFormattingSegments(input: string): InlineFormatSegment[] {
  if (!input) return [];

  const urlRanges: Array<{ start: number; end: number }> = [];
  const urlOrDataRegex = /(?:https?:\/\/[^\s<>"')\]]+|data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlOrDataRegex.exec(input)) !== null) {
    urlRanges.push({ start: urlMatch.index, end: urlMatch.index + urlMatch[0].length });
  }

  const isInsideUrl = (start: number, end: number) =>
    urlRanges.some((range) => start < range.end && end > range.start);

  const tokenRegex =
    /\*\*([^\s*](?:(?!(?:\*\*))[^\n])*?[^\s*]|[^\s*])\*\*|(?<![\p{L}\p{N}*])\*([^\s*.)](?:[^*\n]*?[^\s*])?)\*(?![\p{L}\p{N}*])|<sup>([^<\n]{1,24})<\/sup>|\[\^([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\]|\^\[([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\]|\^([1-9]\d{0,2})\^/giu;

  const segments: InlineFormatSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(input)) !== null) {
    const matchStart = match.index;
    const matchEnd = match.index + match[0].length;
    if (isInsideUrl(matchStart, matchEnd)) {
      continue;
    }

    if (matchStart > cursor) {
      segments.push({ type: 'text', value: input.slice(cursor, matchStart) });
    }

    if (match[1] !== undefined) {
      segments.push({ type: 'bold', value: match[1] });
    } else if (match[2] !== undefined) {
      segments.push({ type: 'italic', value: match[2] });
    } else {
      const supValue = (match[3] ?? match[4] ?? match[5] ?? match[6] ?? '').trim();
      if (supValue) {
        segments.push({ type: 'sup', value: supValue });
      }
    }

    cursor = matchEnd;
  }

  if (cursor < input.length) {
    segments.push({ type: 'text', value: input.slice(cursor) });
  }

  if (segments.length === 0) {
    return [{ type: 'text', value: input }];
  }
  return segments;
}

const BIB_TABLE_OR_VISUAL_REGEX =
  /^(?:\|.*|\[(?:visuele\s+statistiek|infographic|tabel)[^\]]*\])$/i;
const BIB_PAGE_MARKER_REGEX = /^(?:pagina\s+\d+(?:\s+van\s+\d+)?|\d{1,3})$/i;
const BIB_LIST_START_REGEX = /^(?:>\s*)?(?:\[(\d{1,4})\]|(\d{1,4})\\?[.)]|[-*•●])\s+(.+)$/;
const BIB_HEADING_REGEX =
  /^(?:#{1,6}\s*)?(?:\*\*)?(?:\d+\.?\s*)?(?:geconsolideerde\s+(?:literatuur|bronnen)(?:lijst)?|geciteerde?\s+werk(?:en)?|literatuurlijst|bronnen(?:lijst)?|bronvermelding|referenties)(?:\s*\([^)]*\))?(?:\*\*)?:?\s*$/i;

function looksLikeStandaloneApaLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 18) return false;
  if (/^(?:https?:\/\/|www\.)/i.test(trimmed)) return true;
  // Unnumbered APA citation e.g. "Gemeente Steenwijkerland (2024). ..." or "Van der Meer, H. (2025)..."
  return (
    /^[A-ZÀ-ÖØ-Þ"“][^.\n]{2,120}\(\d{4}(?:,\s*[^)]+)?\)/.test(trimmed) ||
    (/https?:\/\//i.test(trimmed) && /\(\d{4}\)|geraadpleegd|geopend\s+op/i.test(trimmed))
  );
}

function splitInlineNumberedCitations(line: string): string[] {
  // Split lines where Gemini/Docs collapsed "1. ... 2. ... 3. ..." into a single paragraph
  const parts = line.split(/\s+(?=\d{1,3}\.\s+[A-ZÀ-ÖØ-Þ"“https])/);
  if (parts.length <= 1) return [line];
  return parts.map((p) => p.trim()).filter(Boolean);
}

function isUrlFragmentContinuation(existing: string, nextLine: string): boolean {
  const prev = existing.trimEnd();
  const next = nextLine.trim();
  if (!prev || !next) return false;
  if (/^https?:\/\//i.test(next) || /^www\./i.test(next)) return false;
  if (BIB_LIST_START_REGEX.test(next) || BIB_TABLE_OR_VISUAL_REGEX.test(next) || /^#/.test(next)) {
    return false;
  }
  const prevTokens = prev.split(/\s+/);
  const lastPrevToken = prevTokens[prevTokens.length - 1] ?? '';
  if (!/^https?:\/\/\S+$/i.test(lastPrevToken)) return false;
  if (/\s/.test(next)) return false;
  // Single-token URL/path continuation (e.g. "sinterklaas-2024", "eer_vervoer", ".pdf")
  return /^[a-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/i.test(next) && !/^[A-ZÀ-Ö]/.test(next);
}

function joinWrappedCitationLines(existing: string, continuation: string): string {
  const prev = existing.trimEnd();
  const next = continuation.trim();
  if (!prev) return next;
  if (!next) return prev;

  if (isUrlFragmentContinuation(prev, next)) {
    return `${prev}${next}`;
  }

  const prevTokens = prev.split(/\s+/);
  const lastPrevToken = prevTokens[prevTokens.length - 1] ?? '';
  const prevEndsInUrlChunk =
    /^https?:\/\//i.test(lastPrevToken) && /[\/\-_=&?%]$/.test(lastPrevToken);
  const nextLooksLikeUrlContinuation =
    !/^https?:\/\//i.test(next) && !/\s/.test(next) && /^[a-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/i.test(next);

  if (prevEndsInUrlChunk && nextLooksLikeUrlContinuation) {
    return `${prev}${next}`;
  }
  return `${prev} ${next}`;
}

interface BibliographyBlock {
  entries: string[];
  rescuedBodyLines: string[];
  startLineIdx: number;
  endLineIdx: number; // inclusive
}

function locateBibliographyBlock(rawMarkdown: string): {
  lines: string[];
  block: BibliographyBlock | null;
} {
  if (!rawMarkdown) return { lines: [], block: null };
  const rawLines = rawMarkdown.replace(/\r\n/g, '\n').split('\n');
  // Pre-expand collapsed inline-numbered bibliography lines within candidate regions
  const lines = rawLines.flatMap((line) => {
    const trimmed = line.trim();
    if (/^\s*1\.\s+\S+.*\s+2\.\s+[A-ZÀ-ÖØ-Þ"“https]/.test(trimmed)) {
      return splitInlineNumberedCitations(trimmed);
    }
    return [line];
  });

  const nextTopHeadingRegex = /^#{1,3}\s+\S/;

  const candidateHeadingIndices: number[] = [];
  let scanInCodeFence = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      scanInCodeFence = !scanInCodeFence;
      continue;
    }
    if (scanInCodeFence) continue;
    if (BIB_HEADING_REGEX.test(trimmed)) {
      candidateHeadingIndices.push(i);
    }
  }

  let selectedStartIdx = -1;
  for (let c = candidateHeadingIndices.length - 1; c >= 0; c--) {
    const idx = candidateHeadingIndices[c];
    let lookaheadListHits = 0;
    let lookInCodeFence = false;
    for (let j = idx + 1; j < Math.min(lines.length, idx + 45); j++) {
      const t = lines[j].trim();
      if (/^(?:```|~~~)/.test(t)) {
        lookInCodeFence = !lookInCodeFence;
        continue;
      }
      if (lookInCodeFence || !t) continue;
      if (nextTopHeadingRegex.test(t) && !BIB_HEADING_REGEX.test(t)) break;
      if (BIB_TABLE_OR_VISUAL_REGEX.test(t)) continue;
      if (BIB_LIST_START_REGEX.test(t) || /https?:\/\//i.test(t) || looksLikeStandaloneApaLine(t)) {
        lookaheadListHits++;
      }
    }
    if (lookaheadListHits > 0) {
      selectedStartIdx = idx;
      // Walk backward to include an immediately preceding bibliography block (e.g., Geconsolideerde Literatuurlijst before Geciteerd werk)
      for (let prevC = c - 1; prevC >= 0; prevC--) {
        const prevIdx = candidateHeadingIndices[prevC];
        let hasNonBibHeadingBetween = false;
        let betweenInCode = false;
        for (let k = prevIdx + 1; k < selectedStartIdx; k++) {
          const bt = lines[k].trim();
          if (/^(?:```|~~~)/.test(bt)) {
            betweenInCode = !betweenInCode;
            continue;
          }
          if (betweenInCode || !bt) continue;
          if (nextTopHeadingRegex.test(bt) && !BIB_HEADING_REGEX.test(bt)) {
            hasNonBibHeadingBetween = true;
            break;
          }
        }
        if (hasNonBibHeadingBetween) break;
        selectedStartIdx = prevIdx;
      }
      break;
    }
  }

  if (selectedStartIdx === -1) {
    return { lines, block: null };
  }

  const entries: string[] = [];
  const rescuedBodyLines: string[] = [];
  let currentEntry = '';
  let endLineIdx = lines.length - 1;
  let insideRescuedTable = false;
  let bibInCodeFence = false;

  for (let i = selectedStartIdx + 1; i < lines.length; i++) {
    const rawTrimmed = lines[i].trim();
    if (/^(?:```|~~~)/.test(rawTrimmed)) {
      bibInCodeFence = !bibInCodeFence;
      continue;
    }
    if (bibInCodeFence) {
      continue;
    }

    if (/^\s*\[([a-zA-Z0-9_-]+)\]:\s*<?data:image\//i.test(rawTrimmed)) {
      continue;
    }

    const trimmed = unwrapGoogleDocsMarkdownLinks(rawTrimmed)
      .replace(/^>\s*/, '')
      .trim();

    if (!trimmed) {
      insideRescuedTable = false;
      if (currentEntry) {
        let peekIdx = i + 1;
        while (
          peekIdx < lines.length &&
          (!lines[peekIdx].trim() || BIB_PAGE_MARKER_REGEX.test(lines[peekIdx].trim()))
        ) {
          peekIdx++;
        }
        if (peekIdx < lines.length && isUrlFragmentContinuation(currentEntry, lines[peekIdx])) {
          continue;
        }
        entries.push(currentEntry.trim());
        currentEntry = '';
      }
      continue;
    }

    // Secondary bibliography heading (e.g. Geciteerd werk right after Geconsolideerde Literatuurlijst)
    if (BIB_HEADING_REGEX.test(trimmed)) {
      if (currentEntry) {
        entries.push(currentEntry.trim());
        currentEntry = '';
      }
      continue;
    }

    if (nextTopHeadingRegex.test(trimmed) && !BIB_HEADING_REGEX.test(trimmed)) {
      endLineIdx = i - 1;
      break;
    }

    // Strip HTML comments and Gemini medical disclaimer boilerplate if trailing
    if (/^<!--[\s\S]*-->$/.test(trimmed) || /^This is for informational purposes only\./i.test(trimmed)) {
      continue;
    }

    // Ignore stray PDF page markers like "19" or "Pagina 19 van 22"
    if (BIB_PAGE_MARKER_REGEX.test(trimmed)) {
      continue;
    }

    // Never absorb Markdown tables or [Visuele statistiek...] annotations into bibliography entries
    if (
      /^\[(?:visuele\s+statistiek|infographic|tabel)/i.test(trimmed) ||
      trimmed.startsWith('|')
    ) {
      if (currentEntry) {
        entries.push(currentEntry.trim());
        currentEntry = '';
      }
      insideRescuedTable = true;
      rescuedBodyLines.push(lines[i]);
      continue;
    }

    if (insideRescuedTable && /^(?:bron|eenheid|data)\s*:/i.test(trimmed)) {
      rescuedBodyLines.push(lines[i]);
      insideRescuedTable = false;
      continue;
    }
    insideRescuedTable = false;

    const startMatch = rawTrimmed.match(BIB_LIST_START_REGEX);
    if (startMatch) {
      const candidateBody = unwrapGoogleDocsMarkdownLinks(startMatch[3].trim());
      if (
        !/\s/.test(candidateBody) &&
        !/^https?:\/\//i.test(candidateBody) &&
        entries.length > 0 &&
        isUrlFragmentContinuation(entries[entries.length - 1], candidateBody)
      ) {
        entries[entries.length - 1] = joinWrappedCitationLines(
          entries[entries.length - 1],
          candidateBody,
        );
        continue;
      }
      if (currentEntry) {
        entries.push(currentEntry.trim());
      }
      currentEntry = candidateBody;
      continue;
    }

    // Unnumbered standalone APA entry starting on its own line after a complete previous entry
    if (
      currentEntry &&
      (/[.)]\s*$/.test(currentEntry) || /https?:\/\/\S+$/.test(currentEntry)) &&
      looksLikeStandaloneApaLine(trimmed) &&
      !isUrlFragmentContinuation(currentEntry, trimmed)
    ) {
      entries.push(currentEntry.trim());
      currentEntry = trimmed;
      continue;
    }

    if (currentEntry) {
      currentEntry = joinWrappedCitationLines(currentEntry, trimmed);
    } else {
      if (
        !/\s/.test(trimmed) &&
        !/^https?:\/\//i.test(trimmed) &&
        entries.length > 0 &&
        isUrlFragmentContinuation(entries[entries.length - 1], trimmed)
      ) {
        entries[entries.length - 1] = joinWrappedCitationLines(
          entries[entries.length - 1],
          trimmed,
        );
      } else {
        currentEntry = trimmed;
      }
    }
  }

  if (currentEntry) {
    entries.push(currentEntry.trim());
  }

  const nonEmptyEntries = entries
    .map((entry) => entry.replace(/\s{2,}/g, ' ').trim())
    .filter((cleaned) => cleaned.length > 0 && !BIB_TABLE_OR_VISUAL_REGEX.test(cleaned));
  const unique = deduplicateBibliographyEntries(nonEmptyEntries);

  return {
    lines,
    block:
      unique.length > 0
        ? {
            entries: unique,
            rescuedBodyLines,
            startLineIdx: selectedStartIdx,
            endLineIdx,
          }
        : null,
  };
}

/**
 * Deterministically extracts all numbered/bulleted references from the bibliography section
 * (e.g., "## Geciteerd werk", "## Literatuurlijst", or standalone "Geciteerd werk")
 * so multi-page PDF/Deep-Research URLs are never lost or hallucinated by LLM truncation.
 */
export function extractBibliographyFromMarkdown(rawMarkdown: string): string[] {
  return locateBibliographyBlock(rawMarkdown).block?.entries ?? [];
}

/**
 * Strips the deterministically extracted bibliography block from raw Markdown before sending
 * body text to LLM Pass 1/Pass 2 so multi-page URL lists (e.g. 150+ citations) do not bloat
 * LLM chunk counts or token output budgets. Any pipe tables accidentally stranded inside the
 * bibliography region are rescued back into bodyMarkdown before the placeholder.
 */
export function stripBibliographyForLlmPass(rawMarkdown: string): {
  bodyMarkdown: string;
  extractedBibliography: string[];
} {
  const { lines, block } = locateBibliographyBlock(rawMarkdown);
  if (!block || block.entries.length === 0) {
    return { bodyMarkdown: rawMarkdown, extractedBibliography: [] };
  }

  const before = lines.slice(0, block.startLineIdx);
  const after = lines.slice(block.endLineIdx + 1);
  const placeholder = `<!-- Literatuurlijst (${block.entries.length} bronnen) deterministisch behouden -->`;

  const bodyMarkdown = [
    ...before,
    ...(block.rescuedBodyLines.length > 0 ? ['', ...block.rescuedBodyLines, ''] : []),
    placeholder,
    ...after,
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    bodyMarkdown,
    extractedBibliography: block.entries,
  };
}

const TABLE_SEP_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

/**
 * Splits large Markdown documents along clean heading boundaries without cutting inside
 * Markdown pipe tables, and carries forward active section headings (and table headers if forced)
 * so Pass 1 never loses continuation paragraphs or table rows.
 */
export function splitMarkdownIntoChunks(rawMarkdown: string, maxChars = 22000): string[] {
  if (rawMarkdown.length <= maxChars) return [rawMarkdown];
  const lines = rawMarkdown.replace(/\r\n/g, '\n').split('\n');
  const chunks: string[] = [];
  let current = '';
  let activeHeading = '';
  let activeTableHeader = '';
  let activeTableSeparator = '';
  let inCodeFence = false;

  const flushChunk = (carryHeading: boolean, carryTable: boolean) => {
    const trimmed = current.trim();
    if (trimmed) {
      chunks.push(trimmed);
    }
    const prefixLines: string[] = [];
    if (carryHeading && activeHeading) {
      prefixLines.push(activeHeading);
    }
    if (carryTable && activeTableHeader && activeTableSeparator) {
      if (prefixLines.length > 0) prefixLines.push('');
      prefixLines.push(activeTableHeader, activeTableSeparator);
    }
    current = prefixLines.length > 0 ? `${prefixLines.join('\n')}\n` : '';
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      current += `${line}\n`;
      continue;
    }

    if (inCodeFence) {
      // Never split inside a fenced code block unless it exceeds 1.6x maxChars on its own
      if (current.length + line.length + 1 > Math.round(maxChars * 1.6) && current.trim().length > 0) {
        current += '```\n';
        flushChunk(true, false);
        current += '```\n';
      }
      current += `${line}\n`;
      continue;
    }

    const isHeading = /^#{1,3}\s+\S/.test(trimmed);
    const isPipeRow = trimmed.startsWith('|');

    if (isHeading) {
      activeHeading = trimmed;
      activeTableHeader = '';
      activeTableSeparator = '';
    } else if (
      isPipeRow &&
      i + 1 < lines.length &&
      TABLE_SEP_REGEX.test(lines[i + 1].trim())
    ) {
      activeTableHeader = trimmed;
      activeTableSeparator = lines[i + 1].trim();
    } else if (!isPipeRow && trimmed !== '') {
      activeTableHeader = '';
      activeTableSeparator = '';
    }

    const insideTable = Boolean(activeTableHeader && isPipeRow);
    const effectiveLimit = insideTable ? Math.round(maxChars * 1.25) : maxChars;

    if (isHeading && current.length > maxChars * 0.55) {
      flushChunk(false, false);
      current += `${line}\n`;
    } else if (
      !insideTable &&
      current.length + line.length + 1 > effectiveLimit &&
      current.trim().length > 0
    ) {
      flushChunk(true, false);
      current += `${line}\n`;
    } else if (
      insideTable &&
      current.length + line.length + 1 > effectiveLimit &&
      !TABLE_SEP_REGEX.test(trimmed) &&
      trimmed !== activeTableHeader &&
      current.trim().length > 0
    ) {
      flushChunk(true, true);
      current += `${line}\n`;
    } else {
      current += `${line}\n`;
    }
  }

  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }
  return chunks.length > 0 ? chunks : [rawMarkdown];
}

export interface Pass1MergeableFact {
  factId: string;
  claimWithExactNumbers: string;
  apaKey: string;
}

export interface Pass1MergeableQuote {
  quoteId: string;
  exactQuote: string;
  apaCitation: string;
}

export interface Pass1MergeableTable {
  caption: string;
  headers: string[];
  rows: string[][];
  unitAndSource?: string;
}

export interface Pass1MergeableSection {
  number: string;
  title: string;
  partyManifestoQuote: string;
  exactRatioPercentage: number | null;
  ratioContext: string;
  factIds: string[];
  quoteIds: string[];
  rawText: string;
  tables: Pass1MergeableTable[];
}

export interface Pass1MergeableResult {
  cover: {
    title: string;
    chapterLabel: string;
    subtitle: string;
    author: string;
    locationDate: string;
    website: string;
    dossierCode?: string;
  };
  introductionText: string;
  lockedFacts: Pass1MergeableFact[];
  lockedQuotes: Pass1MergeableQuote[];
  sections: Pass1MergeableSection[];
  conclusionText: string;
  bibliography: string[];
}

function normalizeSectionKey(number: string, title: string): string {
  const normNum = number.trim().toLowerCase().replace(/\.$/, '');
  const normTitle = title.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${normNum}::${normTitle}`;
}

function mergeTablesLosslessly(
  existingTables: Pass1MergeableTable[],
  incomingTables: Pass1MergeableTable[],
): Pass1MergeableTable[] {
  const merged = existingTables.map((t) => ({
    ...t,
    headers: [...(t.headers ?? [])],
    rows: [...(t.rows ?? []).map((r) => [...r])],
  }));

  for (const incoming of incomingTables) {
    const incomingHeadersKey = (incoming.headers ?? [])
      .map((h) => h.trim().toLowerCase())
      .join('|');
    const incomingRows = incoming.rows ?? [];
    if (incomingRows.length === 0 && (incoming.headers ?? []).length === 0) continue;

    const match = merged.find((existing) => {
      const existingHeadersKey = existing.headers
        .map((h) => h.trim().toLowerCase())
        .join('|');
      return existingHeadersKey.length > 0 && existingHeadersKey === incomingHeadersKey;
    });

    if (!match) {
      merged.push({
        caption: incoming.caption,
        headers: [...(incoming.headers ?? [])],
        rows: incomingRows.map((r) => [...r]),
        unitAndSource: incoming.unitAndSource,
      });
      continue;
    }

    // Merge unique rows from continuation table without duplicating already-present rows
    const seenRowKeys = new Set(
      match.rows.map((r) => r.map((c) => c.trim().toLowerCase()).join('|')),
    );
    for (const row of incomingRows) {
      const rowKey = row.map((c) => c.trim().toLowerCase()).join('|');
      if (!seenRowKeys.has(rowKey)) {
        seenRowKeys.add(rowKey);
        match.rows.push([...row]);
      }
    }
    if (!match.unitAndSource && incoming.unitAndSource) {
      match.unitAndSource = incoming.unitAndSource;
    }
  }

  return merged;
}

/**
 * Losslessly merges parallel Pass 1 chunk results: preserves continuation text,
 * facts, quotes, and split/continuation tables whenever a section spans chunk boundaries.
 */
export function mergePass1Chunks<T extends Pass1MergeableResult>(chunks: T[]): T {
  const first = chunks[0];
  const sectionIndexByKey = new Map<string, number>();
  const sectionIndexByNumber = new Map<string, number>();
  const mergedSections: Pass1MergeableSection[] = [];
  const mergedFacts: Pass1MergeableFact[] = [];
  const factKeyToGlobalId = new Map<string, string>();
  const mergedQuotes: Pass1MergeableQuote[] = [];
  const quoteKeyToGlobalId = new Map<string, string>();
  const mergedBib = new Set<string>();
  let nextFactSeq = 1;
  let nextQuoteSeq = 1;
  let intro = first.introductionText || '';
  let conclusion = '';

  const isMultiChunk = chunks.length > 1;

  for (const chunk of chunks) {
    if (!intro && chunk.introductionText) intro = chunk.introductionText;
    if (chunk.conclusionText) conclusion = chunk.conclusionText;

    const localFactIdMap = new Map<string, string>();
    for (const f of chunk.lockedFacts ?? []) {
      const fKey = `${f.claimWithExactNumbers}`.trim().toLowerCase() || `${f.factId}::${f.apaKey}`.trim();
      let globalFactId = factKeyToGlobalId.get(fKey);
      if (!globalFactId) {
        globalFactId = `F${String(nextFactSeq++).padStart(3, '0')}`;
        factKeyToGlobalId.set(fKey, globalFactId);
        mergedFacts.push({
          ...f,
          factId: globalFactId,
        });
      }
      if (f.factId) {
        localFactIdMap.set(f.factId, globalFactId);
      }
    }

    const localQuoteIdMap = new Map<string, string>();
    for (const q of chunk.lockedQuotes ?? []) {
      const qKey = q.exactQuote.trim().toLowerCase();
      if (!qKey) continue;
      let globalQuoteId = quoteKeyToGlobalId.get(qKey);
      if (!globalQuoteId) {
        globalQuoteId = `Q${String(nextQuoteSeq++).padStart(3, '0')}`;
        quoteKeyToGlobalId.set(qKey, globalQuoteId);
        mergedQuotes.push({
          ...q,
          quoteId: globalQuoteId,
        });
      }
      if (q.quoteId) {
        localQuoteIdMap.set(q.quoteId, globalQuoteId);
      }
    }

    for (const s of chunk.sections ?? []) {
      const cleanNum = String(s.number ?? '').trim();
      const cleanTitle = String(s.title ?? '').trim();
      const fullKey = normalizeSectionKey(cleanNum, cleanTitle);
      const numKey = cleanNum.toLowerCase().replace(/\.$/, '');

      const mappedFactIds = (s.factIds ?? [])
        .map((fid) => localFactIdMap.get(fid) ?? (isMultiChunk ? '' : fid))
        .filter(Boolean);
      const mappedQuoteIds = (s.quoteIds ?? [])
        .map((qid) => localQuoteIdMap.get(qid) ?? (isMultiChunk ? '' : qid))
        .filter(Boolean);

      let existingIdx = sectionIndexByKey.get(fullKey);
      if (existingIdx === undefined && numKey) {
        const candidateIdx = sectionIndexByNumber.get(numKey);
        if (candidateIdx !== undefined) {
          const existingTitle = mergedSections[candidateIdx].title.trim().toLowerCase();
          const incTitle = cleanTitle.toLowerCase();
          if (
            existingTitle === incTitle ||
            existingTitle.includes(incTitle) ||
            incTitle.includes(existingTitle)
          ) {
            existingIdx = candidateIdx;
          }
        }
      }

      if (existingIdx === undefined) {
        const newIdx = mergedSections.length;
        sectionIndexByKey.set(fullKey, newIdx);
        if (numKey && !sectionIndexByNumber.has(numKey)) {
          sectionIndexByNumber.set(numKey, newIdx);
        }
        mergedSections.push({
          ...s,
          factIds: Array.from(new Set(mappedFactIds)),
          quoteIds: Array.from(new Set(mappedQuoteIds)),
          tables: [...(s.tables ?? [])],
        });
      } else {
        const existing = mergedSections[existingIdx];
        if (!existing.partyManifestoQuote && s.partyManifestoQuote) {
          existing.partyManifestoQuote = s.partyManifestoQuote;
        }
        if (existing.exactRatioPercentage === null && s.exactRatioPercentage !== null) {
          existing.exactRatioPercentage = s.exactRatioPercentage;
          existing.ratioContext = s.ratioContext || existing.ratioContext;
        }

        const existingParas = new Set(
          existing.rawText
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean),
        );
        const newParas = String(s.rawText || '')
          .split(/\n\s*\n/)
          .map((p) => p.trim())
          .filter((p) => p && !existingParas.has(p));
        if (newParas.length > 0) {
          existing.rawText = existing.rawText
            ? `${existing.rawText.trim()}\n\n${newParas.join('\n\n')}`
            : newParas.join('\n\n');
        }

        const factSet = new Set(existing.factIds);
        for (const fid of mappedFactIds) {
          if (!factSet.has(fid)) {
            factSet.add(fid);
            existing.factIds.push(fid);
          }
        }

        const quoteSet = new Set(existing.quoteIds);
        for (const qid of mappedQuoteIds) {
          if (!quoteSet.has(qid)) {
            quoteSet.add(qid);
            existing.quoteIds.push(qid);
          }
        }

        existing.tables = mergeTablesLosslessly(existing.tables ?? [], s.tables ?? []);
      }
    }

    for (const b of chunk.bibliography ?? []) {
      if (b?.trim()) mergedBib.add(b.trim());
    }
  }

  return {
    ...first,
    cover: first.cover,
    introductionText: intro,
    lockedFacts: mergedFacts,
    lockedQuotes: mergedQuotes,
    sections: mergedSections,
    conclusionText: conclusion || first.conclusionText || '',
    bibliography: Array.from(mergedBib),
  };
}

/**
 * Executes async tasks with bounded parallelism while preserving the exact input ordering.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  delayBetweenMs = 0,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const currentIdx = nextIndex;
      nextIndex += 1;
      if (currentIdx >= items.length) return;
      if (delayBetweenMs > 0 && currentIdx > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayBetweenMs));
      }
      results[currentIdx] = await worker(items[currentIdx], currentIdx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Bounds an async operation (e.g., a Gemini API call) with a wall-clock timeout and AbortSignal
 * so a single stalled network request can never consume the entire job budget.
 */
export async function withTimeout<T>(
  operation: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const taskPromise =
    typeof operation === 'function' ? operation(controller.signal) : operation;
  // Prevent unhandled rejection if operation rejects after timeout already triggered
  taskPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(timeoutMessage));
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([taskPromise, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new Error(timeoutMessage);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function getErrorDiagnosticText(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  if (err instanceof Error) {
    const maybeAny = err as Error & { status?: unknown; code?: unknown; cause?: unknown };
    const extra = [maybeAny.status, maybeAny.code, maybeAny.cause instanceof Error ? maybeAny.cause.message : '']
      .filter((v) => v !== undefined && v !== '')
      .join(' ');
    return `${err.message} ${extra}`.trim();
  }
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function isRateLimitOrServiceError(err: unknown): boolean {
  const msg = getErrorDiagnosticText(err);
  if (!msg) return false;
  if (/API_KEY_INVALID|PERMISSION_DENIED|MAX_TOKENS|\b400\b|\b401\b|\b403\b|\b404\b/i.test(msg)) {
    return false;
  }
  return (
    /429|RESOURCE_EXHAUSTED|503|UNAVAILABLE|502|BAD_GATEWAY|INTERNAL|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up/i.test(
      msg,
    ) || /"code"\s*:\s*(?:429|500|502|503)/.test(msg)
  );
}

export function isRetryableGeminiError(err: unknown): boolean {
  const msg = getErrorDiagnosticText(err);
  if (!msg) return false;
  if (/API_KEY_INVALID|PERMISSION_DENIED|MAX_TOKENS|\b400\b|\b401\b|\b403\b|\b404\b/i.test(msg)) {
    return false;
  }
  if (isRateLimitOrServiceError(err)) {
    return true;
  }
  return (
    /504|DEADLINE_EXCEEDED|time-out|timeout|timed out|abort|leeg antwoord terug/i.test(msg) ||
    /"code"\s*:\s*504/.test(msg)
  );
}

export function extractRetryDelayMs(err: unknown): number | null {
  const msg = getErrorDiagnosticText(err);
  if (!msg) return null;
  const jsonMatch = msg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*s/i);
  if (jsonMatch) {
    const secs = Number(jsonMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(45_000, Math.max(1_000, Math.round(secs * 1000)));
    }
  }
  const textMatch = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    const secs = Number(textMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(45_000, Math.max(1_000, Math.round(secs * 1000)));
    }
  }
  return null;
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    rateLimitBaseDelayMs?: number;
    jitterRatio?: number;
    shouldRetry?: (err: unknown, attempt: number) => boolean;
    onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
  } = {},
): Promise<T> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 1500);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 12_000);
  const rateLimitBaseDelayMs = Math.max(baseDelayMs, options.rateLimitBaseDelayMs ?? 8_000);
  const jitterRatio = Math.min(1, Math.max(0, options.jitterRatio ?? 0.2));
  const shouldRetry = options.shouldRetry ?? isRetryableGeminiError;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !shouldRetry(err, attempt)) {
        throw err;
      }
      const isRateLimit = isRateLimitOrServiceError(err);
      const hintedDelay = extractRetryDelayMs(err);
      const rawDelay = isRateLimit
        ? hintedDelay !== null
          ? hintedDelay
          : Math.min(35_000, rateLimitBaseDelayMs * Math.pow(2, attempt - 1))
        : Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitterOffset = jitterRatio > 0 ? rawDelay * jitterRatio * Math.random() : 0;
      const delayMs = Math.round(rawDelay + jitterOffset);
      options.onRetry?.(err, attempt, delayMs);
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

const REFERENCE_DATA_IMAGE_DEF_REGEX =
  /^\s*\[([a-zA-Z0-9_-]+)\]:\s*<?data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+>?\s*$/i;

export function protectDataImagesForLlm(input: string): {
  masked: string;
  imageMap: Map<string, string>;
} {
  const imageMap = new Map<string, string>();
  if (!input) return { masked: input, imageMap };

  let counter = 0;
  const masked = mapOutsideCodeFences(input, (chunk) =>
    chunk
      .split('\n')
      .filter((line) => !REFERENCE_DATA_IMAGE_DEF_REGEX.test(line))
      .join('\n')
      .replace(/!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)/gi, (fullMatch) => {
        counter += 1;
        const placeholder = `[[OS_IMG_${counter}]]`;
        imageMap.set(placeholder, fullMatch);
        return `\n\n${placeholder}\n\n`;
      })
      .replace(/\n{3,}/g, '\n\n'),
  );

  return { masked, imageMap };
}

export function protectCodeBlocksForLlm(input: string): {
  masked: string;
  codeMap: Map<string, string>;
} {
  const codeMap = new Map<string, string>();
  if (!input) return { masked: input, codeMap };

  const lines = input.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceBuffer: string[] = [];
  let counter = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      if (!inFence) {
        inFence = true;
        fenceBuffer = [line];
      } else {
        fenceBuffer.push(line);
        counter += 1;
        const placeholder = `[[OS_CODE_${counter}]]`;
        codeMap.set(placeholder, fenceBuffer.join('\n').trim());
        out.push('', placeholder, '');
        inFence = false;
        fenceBuffer = [];
      }
      continue;
    }
    if (inFence) {
      fenceBuffer.push(line);
    } else {
      out.push(line);
    }
  }

  if (fenceBuffer.length > 0) {
    counter += 1;
    const placeholder = `[[OS_CODE_${counter}]]`;
    codeMap.set(placeholder, fenceBuffer.join('\n').trim());
    out.push('', placeholder, '');
  }

  return {
    masked: out.join('\n').replace(/\n{3,}/g, '\n\n'),
    codeMap,
  };
}

function restoreTokensInParagraphList(
  paragraphs: string[],
  tokenMap: Map<string, string>,
  splitPattern: RegExp,
  findPattern: RegExp,
  expectedSourceMarkdown?: string,
): string[] {
  const restored: string[] = [];
  const presentTokens = new Set<string>();

  for (const para of paragraphs) {
    const parts = para.split(splitPattern);
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (tokenMap.has(trimmed)) {
        presentTokens.add(trimmed);
        restored.push(tokenMap.get(trimmed)!);
      } else {
        restored.push(trimmed);
      }
    }
  }

  if (expectedSourceMarkdown) {
    const expectedTokens = expectedSourceMarkdown.match(findPattern) ?? [];
    for (const tok of expectedTokens) {
      if (!presentTokens.has(tok) && tokenMap.has(tok)) {
        restored.push(tokenMap.get(tok)!);
        presentTokens.add(tok);
      }
    }
  }

  return restored;
}

function restoreTokenMapInReport(
  report: ReportData,
  tokenMap: Map<string, string>,
  splitPattern: RegExp,
  findPattern: RegExp,
  expectedSources?: {
    introductionMarkdown?: string;
    sectionMarkdowns?: string[];
    conclusionMarkdown?: string;
  },
): ReportData {
  if (tokenMap.size === 0) return report;

  const replaceInlineToken = (val: string): string =>
    val.replace(findPattern, (tok) => tokenMap.get(tok) ?? '').trim();

  return {
    ...report,
    introduction: {
      ...report.introduction,
      paragraphs: restoreTokensInParagraphList(
        report.introduction.paragraphs,
        tokenMap,
        splitPattern,
        findPattern,
        expectedSources?.introductionMarkdown,
      ),
      ...(report.introduction.bullets
        ? {
            bullets: report.introduction.bullets.map((b) => ({
              boldLead: replaceInlineToken(b.boldLead),
              text: replaceInlineToken(b.text),
            })),
          }
        : {}),
    },
    items: report.items.map((item, idx) => ({
      ...item,
      proseParagraphs: restoreTokensInParagraphList(
        item.proseParagraphs,
        tokenMap,
        splitPattern,
        findPattern,
        expectedSources?.sectionMarkdowns?.[idx],
      ),
      analysisBullets: item.analysisBullets.map((b) => ({
        boldLead: replaceInlineToken(b.boldLead),
        text: replaceInlineToken(b.text),
      })),
    })),
    conclusion: {
      ...report.conclusion,
      paragraphs: restoreTokensInParagraphList(
        report.conclusion.paragraphs,
        tokenMap,
        splitPattern,
        findPattern,
        expectedSources?.conclusionMarkdown,
      ),
      ...(report.conclusion.bullets
        ? {
            bullets: report.conclusion.bullets.map((b) => ({
              boldLead: replaceInlineToken(b.boldLead),
              text: replaceInlineToken(b.text),
            })),
          }
        : {}),
    },
  };
}

export function restoreDataImagesInReport(
  report: ReportData,
  imageMap: Map<string, string>,
  expectedSources?: {
    introductionMarkdown?: string;
    sectionMarkdowns?: string[];
    conclusionMarkdown?: string;
  },
): ReportData {
  return restoreTokenMapInReport(
    report,
    imageMap,
    /(\[\[OS_IMG_\d+\]\])/g,
    /\[\[OS_IMG_\d+\]\]/g,
    expectedSources,
  );
}

export function restoreCodeBlocksInReport(
  report: ReportData,
  codeMap: Map<string, string>,
  expectedSources?: {
    introductionMarkdown?: string;
    sectionMarkdowns?: string[];
    conclusionMarkdown?: string;
  },
): ReportData {
  return restoreTokenMapInReport(
    report,
    codeMap,
    /(\[\[OS_CODE_\d+\]\])/g,
    /\[\[OS_CODE_\d+\]\]/g,
    expectedSources,
  );
}
