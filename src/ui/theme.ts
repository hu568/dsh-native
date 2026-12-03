/**
 * Colours and sizes of the app, chosen for a dark terminal: GitHub's dark
 * palette, so the same values read well on screens and in a terminal theme.
 */

/** Every colour the UI uses, by meaning. */
export const colors = {
  /** The page. */
  background: "#0d1117",
  /** Body text. */
  foreground: "#e6edf3",
  /** Labels, hints, counts. */
  muted: "#8b949e",
  /** The model name, links, the prompt mark. */
  accent: "#58a6ff",
  /** Errors and warnings. */
  error: "#ff7b72",
  /** Tool calls and their results. */
  tool: "#d2a8ff",
  /** User messages. */
  user: "#79c0ff",
  /** Code blocks and other raised surfaces. */
  surface: "#161b22",
  /** Separators. */
  border: "#30363d",
  /** The success state of a tool call. */
  success: "#3fb950",
} as const;

/** Font sizes, in points (one terminal cell is 8 x 16 by default). */
export const fontSizes = {
  small: 12,
  body: 13,
  title: 14,
} as const;

/** The gaps and padding the layout uses, in points. */
export const spacing = {
  tight: 2,
  normal: 6,
  loose: 12,
} as const;
