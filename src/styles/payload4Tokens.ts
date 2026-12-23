// The tree is styled with Payload 3's `--theme-*` tokens. Payload 4 has none of
// them, so its view defines each one from Payload 4's own colors, which already
// follow light, dark and high contrast. The greys mix the background with its
// inverse, in Payload 3's proportions.
const grey = (percent: number) => `color-mix(in srgb, var(--color-bg-inverse) ${percent}%, var(--color-bg))`
const readable = (token: string) => `color-mix(in srgb, var(${token}) 70%, var(--color-bg-inverse))`

export const PAYLOAD_4_TOKENS_CSS = `
:root, [data-theme] {
  --theme-bg: var(--color-bg);
  --theme-input-bg: var(--color-bg);
  --theme-elevation-0: var(--color-bg);
  --theme-elevation-50: ${grey(5)};
  --theme-elevation-100: ${grey(9)};
  --theme-elevation-150: ${grey(16)};
  --theme-elevation-200: ${grey(22)};
  --theme-elevation-250: ${grey(28)};
  --theme-elevation-300: ${grey(35)};
  --theme-elevation-400: ${grey(48)};
  --theme-elevation-500: ${grey(61)};
  --theme-elevation-600: ${grey(73)};
  --theme-elevation-700: ${grey(86)};
  --theme-elevation-800: var(--color-bg-inverse);
  --theme-error-50: var(--color-bg-danger-tertiary);
  --theme-error-200: var(--color-border-danger);
  --theme-error-500: var(--color-bg-danger);
  --theme-error-700: ${readable('--color-text-danger')};
  --theme-success-100: var(--color-bg-success-tertiary);
  --theme-success-500: var(--color-bg-success);
  --theme-success-600: ${readable('--color-text-success')};
  --theme-warning-50: var(--color-bg-warning-tertiary);
  --theme-warning-200: var(--color-border-warning);
  --theme-warning-800: ${readable('--color-text-warning')};
}
`.trim()
