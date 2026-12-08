/**
 * The Feedrafter mark without its tile: an "F" whose middle bar is a feed signal. Same paths as public/icon.svg.
 * `header`: the light greens of the app icon, for the dark header. `brand`: the theme's brand greens, for light and
 * dark pages. Decorative; the surrounding text names the app.
 */
export function Logo({ tone = 'brand', className = '' }: { tone?: 'header' | 'brand'; className?: string }) {
  const [main, signal] = tone === 'header' ? ['var(--color-header-accent)', '#7cc5a2'] : ['var(--color-brand-700)', 'var(--color-brand-600)'];
  return <svg aria-hidden="true" focusable="false" viewBox="103 89 330 330" className={className}>
    <g fill="none" strokeLinecap="round" strokeWidth="50">
      <path d="M140 380V128h232" stroke={main} />
      <path d="M244 228a152 152 0 0 1 152 152" stroke={main} />
      <path d="M244 308a72 72 0 0 1 72 72" stroke={signal} />
    </g>
    <circle cx="244" cy="380" r="27" fill={signal} />
  </svg>;
}
