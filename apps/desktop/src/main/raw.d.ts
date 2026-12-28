// Vite `?raw` imports: the importing module receives the file's text (translate-page-script.js is
// embedded in the main bundle this way, so no asset has to be shipped beside it).
declare module "*?raw" {
  const content: string;
  export default content;
}

// Vite `?inline` imports: the importing module receives the asset as a base64 data URL, so an image
// the main process needs (the brand symbol behind the default tab's icon) also needs no file
// beside the bundle.
declare module "*?inline" {
  const url: string;
  export default url;
}
