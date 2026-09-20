/**
 * Vite query-suffix imports used by the onboarding entrypoint.
 *
 * `?raw` gives the file contents as a string and `?inline` gives processed CSS
 * as a string, which lets the first-run guide reuse the shipped popup markup
 * and stylesheet instead of keeping a copy in sync by hand.
 */
declare module "*?raw" {
  const content: string;
  export default content;
}

declare module "*?inline" {
  const content: string;
  export default content;
}
