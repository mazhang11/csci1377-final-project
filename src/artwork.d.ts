/** Let TypeScript know that esbuild turns local WebP files into data URLs. */
declare module "*.webp" {
  const source: string;
  export default source;
}
