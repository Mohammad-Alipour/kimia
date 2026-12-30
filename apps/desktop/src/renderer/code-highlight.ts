export type TokenKind = 'plain' | 'kw' | 'str' | 'com' | 'num' | 'type';

export interface CodeToken {
  k: TokenKind;
  v: string;
}

const COMMON_KW = new Set(['if', 'else', 'for', 'while', 'return', 'break', 'continue', 'switch', 'case', 'default', 'try', 'catch', 'finally', 'throw', 'new', 'import', 'from', 'export', 'as', 'in', 'of', 'typeof', 'instanceof', 'void', 'delete', 'true', 'false', 'null', 'undefined', 'and', 'or', 'not']);
const LANG_KW: Record<string, Set<string>> = {
  js: new Set(['function', 'const', 'let', 'var', 'class', 'extends', 'async', 'await', 'yield', 'super', 'this', ...COMMON_KW]),
  py: new Set(['def', 'class', 'lambda', 'pass', 'raise', 'with', 'except', 'elif', 'is', 'yield', 'global', 'nonlocal', 'assert', 'del', ...COMMON_KW, 'True', 'False', 'None']),
  sh: new Set(['if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'while', 'until', 'in', 'case', 'esac', 'function', 'select', 'time', 'coproc']),
  go: new Set(['func', 'go', 'defer', 'chan', 'struct', 'map', 'package', 'var', 'const', 'type', 'range', 'select', 'fallthrough', ...COMMON_KW]),
  rust: new Set(['fn', 'let', 'mut', 'pub', 'struct', 'impl', 'trait', 'match', 'use', 'mod', 'crate', 'self', 'Self', 'ref', 'move', ...COMMON_KW]),
  sql: new Set(['SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'DISTINCT']),
};

const TYPE_WORDS = new Set(['string', 'number', 'boolean', 'object', 'unknown', 'any', 'never', 'Record', 'Promise', 'Array', 'Map', 'Set', 'int', 'float', 'str', 'bool', 'dict', 'list', 'None', 'String', 'number[]', 'RangeError', 'Error']);

function langGroup(lang: string): string {
  const l = lang.toLowerCase();
  if (['ts', 'tsx', 'typescript', 'js', 'jsx', 'javascript', 'mjs', 'cjs'].includes(l)) return 'js';
  if (['py', 'python'].includes(l)) return 'py';
  if (['sh', 'bash', 'zsh', 'shell'].includes(l)) return 'sh';
  if (['go', 'golang'].includes(l)) return 'go';
  if (l === 'rust' || l === 'rs') return 'rust';
  if (l === 'sql') return 'sql';
  return l;
}

export function langDisplayName(lang: string): string {
  const map: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript React', js: 'JavaScript', jsx: 'JavaScript React', py: 'Python', sh: 'bash', bash: 'bash', shell: 'Shell', json: 'JSON', css: 'CSS', html: 'HTML', md: 'Markdown', sql: 'SQL', go: 'Go', rust: 'Rust' };
  return map[lang.toLowerCase()] || lang || 'code';
}

export function isStructuredContent(text: string): boolean {
  if (text.length > 260) return true;
  return /(^|\n)(#{1,6}\s|[-*•]\s|\d+\.\s|\||```|>)/m.test(text);
}

/** Tokenizes code into React-renderable tokens. Concatenating token values always equals input exactly. */
export function tokenizeCode(code: string, lang = ''): CodeToken[] {
  const g = langGroup(lang);
  const kw = g === 'js' ? LANG_KW.js! : g === 'py' ? LANG_KW.py! : g === 'sh' ? LANG_KW.sh! : g === 'go' ? LANG_KW.go! : g === 'rust' ? LANG_KW.rust! : g === 'sql' ? LANG_KW.sql! : COMMON_KW;
  const isHashComment = g === 'py' || g === 'sh';
  const out: CodeToken[] = [];
  let i = 0;
  const push = (k: TokenKind, v: string) => { if (v) out.push({ k, v }); };

  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];
    // Line comment
    if ((ch === '/' && next === '/' && !isHashComment) || (ch === '#' && isHashComment)) {
      let end = code.indexOf('\n', i);
      if (end === -1) end = code.length;
      push('com', code.slice(i, end));
      i = end;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      let end = code.indexOf('*/', i + 2);
      end = end === -1 ? code.length : end + 2;
      push('com', code.slice(i, end));
      i = end;
      continue;
    }
    // Strings (including template strings)
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === ch) { j++; break; }
        if (ch !== '`' && code[j] === '\n') break;
        j++;
      }
      push('str', code.slice(i, j));
      i = j;
      continue;
    }
    // Number
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[0-9a-fA-FxX._]/.test(code[j]!)) j++;
      push('num', code.slice(i, j));
      i = j;
      continue;
    }
    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j]!)) j++;
      const w = code.slice(i, j);
      push(kw.has(w) || kw.has(w.toUpperCase()) && g === 'sql' ? 'kw' : TYPE_WORDS.has(w) ? 'type' : 'plain', w);
      i = j;
      continue;
    }
    push('plain', ch);
    i++;
  }
  return out;
}
