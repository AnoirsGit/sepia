// Личное в публичном: имя, логин, машина, пути, почта, ключи, адреса внутренней сети. Ищем в тексте, который
// уйдёт к зрителю: диктор, код в кадре, названия, описание, субтитры и метаданные mp4.
// Своих слов в коде нет: репозиторий может стать открытым. Имя и почту проверка узнаёт у машины (логин, имя хоста,
// git config), остальное владелец кладёт в файл вне git: `data/video/personal.txt`, по слову или фразе на строку.
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { hostname, userInfo } from 'node:os'
import type { Finding } from '../contract.ts'

/** Кусок текста и откуда он: «сцена 3, код», «метаданные format.comment». */
export interface Text {
  where: string
  text: string
}

/** Шаблоны, которые личные сами по себе, без списка слов. Почта example.* и адреса из документации — не личное. */
const PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'почта', re: /\b[\w.+-]+@(?!example\.(?:com|org|net)\b)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi },
  { name: 'домашняя папка', re: /(?:\/home\/|\/Users\/|C:\\Users\\)(?!user\b|you\b|me\b|<)[\w.-]+/g },
  { name: 'ключ', re: /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[\w-]{10,}|glpat-[\w-]{20,})\b/g },
  { name: 'токен бота', re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
  { name: 'JWT', re: /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g },
  // Внутренняя сеть: частные адреса, адреса tailnet (100.64–127.x) и их имена *.ts.net.
  { name: 'адрес внутренней сети', re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}\b|\b[\w-]+\.[\w-]+\.ts\.net\b/g },
  { name: 'телефон', re: /(?:\+7|\b8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}\b/g },
]

/** Слова, которые знает машина: логин, имя хоста, имя и почта из git. Короче трёх букв — не ищем: ложные находки. */
export function machineWords(cwd: string): string[] {
  const words = [userInfo().username, hostname()]
  for (const key of ['user.name', 'user.email']) {
    try {
      words.push(execFileSync('git', ['config', key], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim())
    } catch {
      // git не настроен — значит, и утечь из него нечему.
    }
  }
  return words.filter((w) => w.length >= 3)
}

/** Слова владельца из файла: строка — слово или фраза, `#` — комментарий. Файла нет — пустой список. */
export async function ownerWords(file: string): Promise<string[]> {
  try {
    return (await readFile(file, 'utf8'))
      .split('\n')
      .map((line) => line.replace(/#.*/, '').trim())
      .filter((line) => line.length >= 3)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Найти личное. Найденное слово в отчёт не печатается целиком: отчёт — тоже текст, который могут переслать;
 * хватит места и вида находки, а что именно — человек увидит, открыв место.
 */
export function findPersonal(texts: Text[], words: string[]): Finding[] {
  const hits: string[] = []
  const unique = [...new Set(words.map((w) => w.toLowerCase()))]
  // Слово — целиком, а не кусок другого слова: логин «ann» не должен ловиться в «channel».
  const wordRes = unique.map((w) => new RegExp(`(?<![\\p{L}\\p{N}_])${escape(w)}(?![\\p{L}\\p{N}_])`, 'iu'))
  for (const { where, text } of texts) {
    for (const { name, re } of PATTERNS) {
      const found = text.match(re)
      if (found) hits.push(`${where}: ${name} (${mask(found[0])})`)
    }
    if (wordRes.some((re) => re.test(text))) hits.push(`${where}: слово из личного списка`)
  }
  if (!hits.length) return [{ check: 'личное', verdict: 'ok', detail: `не нашлось в ${texts.length} кусках текста (слов в списке: ${unique.length})` }]
  return [{ check: 'личное', verdict: 'fail', detail: hits.join('; ') }]
}

/** Первые три знака и длина: узнать находку можно, переслать — нет. */
const mask = (s: string) => `${s.slice(0, 3)}…, ${s.length} зн.`
