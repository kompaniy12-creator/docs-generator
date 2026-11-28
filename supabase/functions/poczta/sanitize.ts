// The HTML sanitiser (sanitize-html pulls in a parser and postcss) is loaded on first need, not when the function
// boots: the menu's counter (most calls of this function) never touches HTML. core.ts loads it before every other
// action; the cleaning functions (widok.ts, mime.ts) stay synchronous and refuse to run without it.
type Sanitize = typeof import("npm:sanitize-html@2.17.0").default;
let sh: Sanitize | null = null;
export async function zaladujSanitize(): Promise<void> { sh ??= (await import("npm:sanitize-html@2.17.0")).default; }
export function sanitizeHtml(...a: Parameters<Sanitize>): ReturnType<Sanitize> {
  if (!sh) throw new Error("sanitize-html: nie załadowano (zaladujSanitize)");
  return sh(...a);
}
