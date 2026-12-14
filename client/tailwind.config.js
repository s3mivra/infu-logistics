/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        brand:        'rgb(var(--brand)        / <alpha-value>)',
        'brand-dark': 'rgb(var(--brand-dark)   / <alpha-value>)',
        accent:       'rgb(var(--brand)        / <alpha-value>)',
        'on-brand':   'rgb(var(--on-brand)     / <alpha-value>)',
        'brand-text': 'rgb(var(--brand-text)   / <alpha-value>)',
        info:         'rgb(var(--info-text)    / <alpha-value>)',
        accentShadow: 'rgb(var(--brand-dark)   / <alpha-value>)',
        surface:      'rgb(var(--surface)      / <alpha-value>)',
        'surface-2':  'rgb(var(--surface-2)    / <alpha-value>)',
        // `dark` now correctly points to the dark page background (was inverted historically).
        // Anything `bg-dark` / `text-dark` will render dark (#0d0d0d) as the name implies.
        dark:         'rgb(var(--page-bg)      / <alpha-value>)',
        'page-bg':    'rgb(var(--page-bg)      / <alpha-value>)',
        'sidebar-bg': 'rgb(var(--sidebar-bg)   / <alpha-value>)',
        // Semantic foreground tokens — use these for text & icons.
        // `fg` = primary readable color on dark surfaces (≥ AA contrast).
        // `fg-muted` = secondary text.
        fg:           'rgb(var(--fg)           / <alpha-value>)',
        'fg-muted':   'rgb(var(--fg-muted)     / <alpha-value>)',
        // Dedicated receipt tokens (printable thermal preview — always white/black).
        'receipt-bg': '#ffffff',
        'receipt-fg': '#000000',
        // These names are used almost entirely as TEXT (240 / 119 / 155 call
        // sites against 7 backgrounds), so they follow the per-theme text
        // variables. --danger / --success / --warning stay as they are for
        // anything that wants the raw status hue.
        danger:       'rgb(var(--danger-text)  / <alpha-value>)',
        success:      'rgb(var(--success-text) / <alpha-value>)',
        warning:      'rgb(var(--warning-text) / <alpha-value>)',
        // Three more hues the app uses to tell things apart - orange for "soon"
        // (61-90 days, expiring this week), purple for held/special states
        // (reserved, refunded, a supplier), teal for customers. As fixed
        // shades they were chosen for a dark panel and all but vanished on the
        // light theme; as tokens each theme picks a shade that reads.
        caution:      'rgb(var(--caution-text) / <alpha-value>)',
        special:      'rgb(var(--special-text) / <alpha-value>)',
        mint:         'rgb(var(--mint-text)    / <alpha-value>)',
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Courier New"', 'monospace'],
      },
      minHeight: { 'touch': '44px' },
      minWidth:  { 'touch': '44px' },
      boxShadow: {
        // Tailwind's stock shadows, redrawn in the theme's shadow colour
        // (--shadow: a deep shade of the brand hue) instead of flat black.
        sm:   '0 1px 2px 0 rgb(var(--shadow) / 0.05)',
        DEFAULT: '0 1px 3px 0 rgb(var(--shadow) / 0.1), 0 1px 2px -1px rgb(var(--shadow) / 0.1)',
        md:   '0 4px 6px -1px rgb(var(--shadow) / 0.1), 0 2px 4px -2px rgb(var(--shadow) / 0.1)',
        lg:   '0 10px 15px -3px rgb(var(--shadow) / 0.1), 0 4px 6px -4px rgb(var(--shadow) / 0.1)',
        xl:   '0 20px 25px -5px rgb(var(--shadow) / 0.1), 0 8px 10px -6px rgb(var(--shadow) / 0.1)',
        '2xl': '0 25px 50px -12px rgb(var(--shadow) / 0.25)',
        'elev-1':    '0 1px 2px   rgb(var(--shadow) / 0.20)',
        'elev-2':    '0 4px 12px  rgb(var(--shadow) / 0.28)',
        'elev-3':    '0 10px 24px rgb(var(--shadow) / 0.36)',
        'elev-glow': '0 0 24px rgb(var(--brand) / 0.30)',
      },
      transitionDuration: {
        '120': '120ms',
        '180': '180ms',
        '240': '240ms',
      },
      transitionTimingFunction: {
        'spring': 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        'ease-out-quart': 'cubic-bezier(0.25, 1, 0.5, 1)',
      },
      keyframes: {
        'slide-up':   { '0%': { transform: 'translateY(10px)', opacity: '0' }, '100%': { transform: 'translateY(0)', opacity: '1' } },
        'slide-down': { '0%': { transform: 'translateY(-10px)', opacity: '0' }, '100%': { transform: 'translateY(0)', opacity: '1' } },
        'scale-in':   { '0%': { transform: 'scale(0.95)', opacity: '0' }, '100%': { transform: 'scale(1)', opacity: '1' } },
      },
      animation: {
        'slide-up':   'slide-up 240ms cubic-bezier(0.25, 1, 0.5, 1) both',
        'slide-down': 'slide-down 240ms cubic-bezier(0.25, 1, 0.5, 1) both',
        'scale-in':   'scale-in 180ms cubic-bezier(0.34, 1.56, 0.64, 1) both',
      },
    },
  },
  plugins: [],
}
