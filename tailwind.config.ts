import type { Config } from 'tailwindcss';

export default {
  content: ['./app/**/*.{ts,tsx}', './client/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#090d16',
        surface: '#111827',
        accent: '#38bdf8',
        saved: '#34d399',
        pending: '#fbbf24',
        conflict: '#fb7185',
      },
    },
  },
  plugins: [],
} satisfies Config;
