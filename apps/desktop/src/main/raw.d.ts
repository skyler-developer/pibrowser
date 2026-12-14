// Vite `?raw` imports: the importing module receives the file's text (translate-page-script.js is
// embedded in the main bundle this way, so no asset has to be shipped beside it).
declare module "*?raw" {
  const content: string;
  export default content;
}
