// Подсветка кода для кадра: слова, строки, числа, комментарии. Своя и маленькая: в кадре до 18 строк, полный разбор языка не нужен.
const WORDS: Record<string, string> = {
  python: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda None not or pass raise return True False try while with yield",
  ts: "as async await break case catch class const continue default delete do else export extends false finally for from function if implements import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield",
  sql: "select from where and or not in is null order by limit for update skip locked insert into values set delete returning join left on as with begin commit rollback create table index primary key default case when then else end exists union all group having now interval",
  bash: "if then else elif fi for in do done while case esac function return export local echo cd exit",
  json: "true false null",
};
const ALIAS: Record<string, string> = { py: "python", js: "ts", javascript: "ts", typescript: "ts", tsx: "ts", jsx: "ts", sh: "bash", shell: "bash", zsh: "bash" };
const C = { text: "#e6edf3", word: "#ff7b72", string: "#a5d6ff", number: "#79c0ff", note: "#8b949e", call: "#d2a8ff" };

export type Token = { t: string; c: string };
export function paint(line: string, lang = ""): Token[] {
  const l = ALIAS[lang] ?? lang, words = new Set((WORDS[l] ?? "").split(" ")), low = l === "sql";
  const note = l === "sql" ? "--.*" : l === "ts" ? "//.*" : l === "python" || l === "bash" || l === "yaml" ? "#.*" : "$^";
  const re = new RegExp(`(${note})|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`[^\`]*\`)|(\\b\\d[\\d_.]*\\b)|([\\p{L}_][\\p{L}\\p{N}_]*)(?=(\\s*\\()?)|(\\s+|.)`, "gu");
  const out: Token[] = [];
  for (const m of line.matchAll(re)) {
    const t = m[0], c = m[1] ? C.note : m[2] ? C.string : m[3] ? C.number : m[4] ? (words.has(low ? t.toLowerCase() : t) ? C.word : m[5] ? C.call : C.text) : C.text;
    const last = out.at(-1);
    if (last && last.c === c) last.t += t; else out.push({ t, c });
  }
  return out;
}
