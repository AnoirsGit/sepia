// Шаг 13и: мутант «аренда не подтверждается». Грузится в процесс воркера до его кода (`node --import`) и только
// когда экзамен запущен с SEPIA_EVAL_BREAK=lease. Код sepia не трогает: на лету меняет текст SQL, который воркер шлёт
// в базу, — условие ограждения `lease_owner = $2 AND attempt = $3` становится всегда истинным. Так выглядел бы
// воркер без ограждающего номера (урок agent-execution/01): опоздавший пишет в прогон, который уже ведёт другой.
//
// Зачем это экзамену: тест, который не краснеет при поломке, ничего не проверяет (урок roadmap-foundations/04).
// Сценарии с «ожившим» воркером должны покраснеть на этом мутанте — значит, оценщик правда ловит двойную запись.
import pg from 'pg'

const FENCE = /lease_owner = \$2 AND attempt = \$3/g
// Параметры остаются в тексте: по ним база выводит их типы, иначе запрос упал бы с «could not determine data type».
const OPEN = '(TRUE OR lease_owner = $2 AND attempt = $3)'

const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown }
const original = proto.query
proto.query = function (this: unknown, config: unknown, ...rest: unknown[]) {
  if (typeof config === 'string') config = config.replace(FENCE, OPEN)
  else if (config && typeof (config as { text?: unknown }).text === 'string') config = { ...(config as object), text: (config as { text: string }).text.replace(FENCE, OPEN) }
  return original.call(this, config, ...rest)
}
process.stderr.write('[мутант lease] ограждение аренды снято: запись воркера не сверяет lease_owner и attempt\n')
