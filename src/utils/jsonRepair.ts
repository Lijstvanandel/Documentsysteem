/**
 * Utilities for safely parsing and repairing JSON returned by Gemini structured outputs,
 * including unescaped control characters inside strings and mid-string truncation (MAX_TOKENS).
 */

function stripMarkdownFences(raw: string): string {
  let trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)(?:\n?```)?$/i);
  if (fenceMatch && fenceMatch[1]) {
    trimmed = fenceMatch[1].trim();
  }
  const firstObj = trimmed.indexOf('{');
  const firstArr = trimmed.indexOf('[');
  let startIdx = -1;
  if (firstObj !== -1 && firstArr !== -1) {
    startIdx = Math.min(firstObj, firstArr);
  } else {
    startIdx = Math.max(firstObj, firstArr);
  }
  if (startIdx > 0) {
    trimmed = trimmed.slice(startIdx);
  }
  return trimmed;
}

/**
 * Escapes raw unescaped control characters (newlines, tabs, etc.) inside JSON string literals.
 */
export function escapeControlCharsInJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = input.charCodeAt(i);

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (code < 0x20) {
        if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else out += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }
  }

  return out;
}

type Frame =
  | { kind: 'object'; state: 'expectKeyOrEnd' | 'inKey' | 'afterKey' | 'expectValue' | 'afterValue' }
  | { kind: 'array'; state: 'expectValueOrEnd' | 'afterValue' };

/**
 * Repairs JSON that was truncated mid-stream (e.g. Unterminated string or unclosed brackets).
 */
export function repairTruncatedJson(input: string): string {
  const sanitized = escapeControlCharsInJsonStrings(stripMarkdownFences(input));
  const stack: Frame[] = [];
  let inString = false;
  let escaped = false;
  let lastCompleteBoundary = 0;

  for (let i = 0; i < sanitized.length; i++) {
    const ch = sanitized[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
        const top = stack[stack.length - 1];
        if (top) {
          if (top.kind === 'object') {
            if (top.state === 'inKey') {
              top.state = 'afterKey';
            } else if (top.state === 'expectValue') {
              top.state = 'afterValue';
              lastCompleteBoundary = i + 1;
            }
          } else if (top.kind === 'array') {
            top.state = 'afterValue';
            lastCompleteBoundary = i + 1;
          }
        }
      }
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      continue;
    }

    const top = stack[stack.length - 1];

    if (ch === '"') {
      inString = true;
      if (top) {
        if (top.kind === 'object' && top.state === 'expectKeyOrEnd') {
          top.state = 'inKey';
        }
      }
      continue;
    }

    if (ch === '{') {
      stack.push({ kind: 'object', state: 'expectKeyOrEnd' });
      continue;
    }

    if (ch === '[') {
      stack.push({ kind: 'array', state: 'expectValueOrEnd' });
      continue;
    }

    if (ch === '}' || ch === ']') {
      if (stack.length > 0) {
        stack.pop();
      }
      const parent = stack[stack.length - 1];
      if (parent) {
        if (parent.kind === 'object' && parent.state === 'expectValue') {
          parent.state = 'afterValue';
        } else if (parent.kind === 'array' && parent.state === 'expectValueOrEnd') {
          parent.state = 'afterValue';
        }
      }
      lastCompleteBoundary = i + 1;
      continue;
    }

    if (ch === ':') {
      if (top && top.kind === 'object') {
        top.state = 'expectValue';
      }
      continue;
    }

    if (ch === ',') {
      if (top) {
        if (top.kind === 'object') {
          top.state = 'expectKeyOrEnd';
        } else {
          top.state = 'expectValueOrEnd';
        }
      }
      continue;
    }

    // Primitive literal character (number, true, false, null)
    if (top) {
      if (top.kind === 'object' && top.state === 'expectValue') {
        // Consume until delimiter
        let j = i;
        while (j + 1 < sanitized.length && !/[\s,\]}]/.test(sanitized[j + 1])) {
          j++;
        }
        const token = sanitized.slice(i, j + 1);
        if (/^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token)) {
          top.state = 'afterValue';
          lastCompleteBoundary = j + 1;
        }
        i = j;
      } else if (top.kind === 'array') {
        let j = i;
        while (j + 1 < sanitized.length && !/[\s,\]}]/.test(sanitized[j + 1])) {
          j++;
        }
        const token = sanitized.slice(i, j + 1);
        if (/^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token)) {
          top.state = 'afterValue';
          lastCompleteBoundary = j + 1;
        }
        i = j;
      }
    }
  }

  let candidate = sanitized;

  // If truncated inside an unclosed string:
  if (inString) {
    // Strip trailing odd number of backslashes (incomplete escape)
    let trailingBackslashes = 0;
    for (let k = candidate.length - 1; k >= 0 && candidate[k] === '\\'; k--) {
      trailingBackslashes++;
    }
    if (trailingBackslashes % 2 === 1) {
      candidate = candidate.slice(0, -1);
    }
    // Check if the open string was an object key rather than a value
    const top = stack[stack.length - 1];
    if (top && top.kind === 'object' && top.state === 'inKey') {
      // Fall back to last complete boundary so we don't leave a key without a value
      candidate = candidate.slice(0, lastCompleteBoundary || candidate.length);
    } else {
      candidate += '"';
    }
  } else {
    // Not in a string, but maybe truncated mid-primitive, after ":", after ",", or after an object key without ":"
    const top = stack[stack.length - 1];
    if (
      top &&
      ((top.kind === 'object' && (top.state === 'afterKey' || top.state === 'expectValue')) ||
        lastCompleteBoundary < candidate.trimEnd().length)
    ) {
      // Check if trailing content after lastCompleteBoundary has an incomplete token
      const tail = candidate.slice(lastCompleteBoundary).trim();
      if (tail && !/^[}\]]+$/.test(tail)) {
        if (lastCompleteBoundary > 0) {
          candidate = candidate.slice(0, lastCompleteBoundary);
        }
      }
    }
  }

  // Strip any dangling trailing commas before closing remaining brackets
  candidate = candidate.replace(/,\s*$/, '');

  // Recompute open brackets cleanly on candidate
  const closingStack: string[] = [];
  let inStr2 = false;
  let esc2 = false;
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr2) {
      if (esc2) esc2 = false;
      else if (ch === '\\') esc2 = true;
      else if (ch === '"') inStr2 = false;
      continue;
    }
    if (ch === '"') inStr2 = true;
    else if (ch === '{') closingStack.push('}');
    else if (ch === '[') closingStack.push(']');
    else if ((ch === '}' || ch === ']') && closingStack.length > 0) {
      closingStack.pop();
    }
  }

  while (closingStack.length > 0) {
    candidate = candidate.replace(/,\s*$/, '');
    candidate += closingStack.pop();
  }

  return candidate;
}

export function parseGeminiJson<T = unknown>(rawText: string): {
  data: T;
  repaired: boolean;
} {
  const stripped = stripMarkdownFences(rawText);

  try {
    return { data: JSON.parse(stripped) as T, repaired: false };
  } catch {
    // Try escaping raw control chars inside strings first
    const escapedControls = escapeControlCharsInJsonStrings(stripped);
    try {
      return { data: JSON.parse(escapedControls) as T, repaired: true };
    } catch {
      // Repair truncated JSON (e.g. unterminated string / unclosed objects/arrays)
      const repaired = repairTruncatedJson(stripped);
      return { data: JSON.parse(repaired) as T, repaired: true };
    }
  }
}
