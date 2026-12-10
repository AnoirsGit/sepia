// Сборщик Remotion отдаёт импорт файла шрифта как ссылку на него (asset/resource); TypeScript об этом не знает.
declare module '*.ttf' {
  const url: string
  export default url
}
