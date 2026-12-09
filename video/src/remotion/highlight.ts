// Какие строки кода подсветить. Отдельного поля в блоке нет, но автор и так называет нужную строку в описании
// иллюстрации в обратных кавычках («строка `print(Decimal(0.1))` подсвечена») — берём её оттуда.
// Чистая функция без React: её проверяет тест, а Film.tsx только рисует.

/** Номера строк `code` (с нуля), в которых встречается хотя бы один кусок из `…` описания. */
export function highlightedLines(code: string, illustration: string): number[] {
  // Нечётные куски после split по ` — то, что стояло внутри обратных кавычек.
  const quoted = illustration.split('`').filter((_, i) => i % 2 === 1).filter((piece) => piece.trim() !== '')
  const lines = code.split('\n')
  const result: number[] = []
  lines.forEach((line, i) => {
    if (line.trim() !== '' && quoted.some((piece) => line.includes(piece))) result.push(i)
  })
  return result
}
