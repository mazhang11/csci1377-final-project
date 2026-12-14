/** Let TypeScript know that esbuild turns local WebP files into data URLs. */
declare module "*.webp" {
  const source: string;
  export default source;
}

/** Fonts are bundled the same way (see esbuild.config.mjs). */
declare module "*.otf" {
  const source: string;
  export default source;
}

/** PNG artwork (washi tape, frames) is bundled the same way. */
declare module "*.png" {
  const source: string;
  export default source;
}

declare module "*.woff2" {
  const source: string;
  export default source;
}
