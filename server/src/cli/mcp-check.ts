// Живая проверка MCP-сервера sepia клиентом SDK — так его видит агент (шаг 7, docs/steps/07-mcp.md).
// Клиент запускает server/src/mcp-main.ts подпроцессом по stdio, как это сделает Claude Code.
//
//   npm run mcp:check                                   — версия протокола, инструменты, каталог, корни, оценка
//   npm run mcp:check -- --file fs:comfy/a.png --task upscale --model 4x-UltraSharp.pth
//   npm run mcp:check -- --file fs:comfy/a.png --start  — ещё и поставить на карту, дождаться и показать файлы
//
// Без --start на карту ничего не уходит: quote только считает. --url — другой сервер (по умолчанию SEPIA_URL или 8801).
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'

const { values: o } = parseArgs({
  options: {
    url: { type: 'string', default: process.env.SEPIA_URL ?? 'http://127.0.0.1:8801' },
    task: { type: 'string', default: 'upscale' },
    model: { type: 'string' },
    file: { type: 'string', multiple: true },
    start: { type: 'boolean', default: false },
  },
})

type Result = { content: Array<{ type: string; text?: string }>; structuredContent?: any; isError?: boolean }
const say = (r: Result) => (r.content[0]?.text ?? '').split('\n\n')[0]

const client = new Client({ name: 'sepia-mcp-check', version: '0.0.0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } })
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [new URL('../mcp-main.ts', import.meta.url).pathname],
  env: { ...getDefaultEnvironment(), SEPIA_URL: o.url }, // подпроцесс получает только это — как у любого stdio-хоста
}))

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const r = (await client.callTool({ name, arguments: args })) as Result
  if (r.isError) {
    console.error(`✗ ${name}: ${r.content[0]?.text}`)
    await client.close()
    process.exit(1)
  }
  return r
}

try {
  console.log(`протокол ${client.getNegotiatedProtocolVersion()}, сервер ${client.getServerVersion()?.name} ${client.getServerVersion()?.version}, адрес ${o.url}`)
  const { tools } = await client.listTools()
  console.log(`инструменты (${tools.length}): ${tools.map((t) => `${t.name}${t.annotations?.readOnlyHint ? '' : '*'}`).join(', ')}   (* — меняет состояние)`)

  const cat = await call('list_tasks')
  console.log(`\n${say(cat)}`)
  for (const t of cat.structuredContent.tasks) console.log(`  ${t.id.padEnd(14)} ${t.label}, моделей ${t.models.length}:${t.models.slice(0, 4).map((m: { id: string }) => m.id).join(', ')}${t.models.length > 4 ? ', …' : ''}`)

  // Файл для оценки: из аргумента или первая картинка в корнях (сначала новые, на глубину одной папки).
  let files = o.file
  if (!files?.length) {
    const roots = (await call('list_files')).structuredContent.roots as Array<{ id: string }>
    search: for (const root of roots) {
      const top = (await call('list_files', { root: root.id, path: '', sort: 'new' })).structuredContent
      for (const e of top.entries) if (e.kind === 'image') { files = [e.item]; break search }
      for (const dir of top.entries.filter((e: { kind: string }) => e.kind === 'dir').slice(0, 5)) {
        const inner = (await call('list_files', { root: root.id, path: dir.name, sort: 'new' })).structuredContent
        const img = inner.entries.find((e: { kind: string }) => e.kind === 'image')
        if (img) { files = [img.item]; break search }
      }
    }
  }
  if (!files?.length) throw new Error('в корнях нет ни одной картинки — передай --file fs:<корень>/<путь>')
  console.log(`\nфайл: ${files.join(', ')}`)

  const args = { task: o.task, ...(o.model ? { models: [o.model] } : {}), files }
  const q = await call('quote', args)
  console.log(say(q))
  for (const r of q.structuredContent.runs) console.log(`  ${r.pipelineId} [${r.models.join(', ')}]: шагов ${r.steps}, ${r.credits} кредитов (${r.basis}), лимит ${r.budget}, ждёт согласия: ${r.overBudget ? 'да' : 'нет'}, paramsHash ${r.paramsHash.slice(0, 12)}…`)

  if (o.start) {
    const s = await call('start_run', args)
    console.log(`\n${say(s)}`)
    for (const run of s.structuredContent.runs) {
      let last: number | undefined
      for (;;) {
        const w = await call('wait_run', { runId: run.id, timeoutSeconds: 30, ...(last === undefined ? {} : { lastEventId: last }) })
        last = w.structuredContent.lastEventId
        console.log(`  ${new Date().toLocaleTimeString('ru')} ${w.structuredContent.status} ${w.structuredContent.doneSteps}/${w.structuredContent.steps}${w.structuredContent.progress ? ` · шаг ${w.structuredContent.progress.seq}: ${w.structuredContent.progress.progress}%` : ''}`)
        if (w.structuredContent.final || w.structuredContent.status === 'waiting_approval') break
      }
      const res = await call('get_results', { runId: run.id })
      console.log(say(res))
      for (const f of res.structuredContent.files) console.log(`  ${f.source} → ${f.item} (${f.width}×${f.height}, ${f.gpuSeconds} с карты)\n    ${f.url}`)
    }
  } else {
    console.log('\nНа карту ничего не ставилось (нет --start).')
  }
} finally {
  await client.close()
}
