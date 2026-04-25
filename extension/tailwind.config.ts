import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/**/*.{html,ts,tsx}',
    './src/popup/index.html',
    './src/options/index.html',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Primary — Electric Indigo
        'volt-primary': {
          50: 'var(--volt-primary-50)',
          100: 'var(--volt-primary-100)',
          200: 'var(--volt-primary-200)',
          300: 'var(--volt-primary-300)',
          400: 'var(--volt-primary-400)',
          500: 'var(--volt-primary-500)',
          600: 'var(--volt-primary-600)',
          700: 'var(--volt-primary-700)',
          800: 'var(--volt-primary-800)',
          900: 'var(--volt-primary-900)',
        },
        // Accent — Volt Spark
        'volt-spark': {
          400: 'var(--volt-spark-400)',
          500: 'var(--volt-spark-500)',
          600: 'var(--volt-spark-600)',
        },
        // Neutrals — Slate
        'volt-neutral': {
          0: 'var(--volt-neutral-0)',
          50: 'var(--volt-neutral-50)',
          100: 'var(--volt-neutral-100)',
          200: 'var(--volt-neutral-200)',
          300: 'var(--volt-neutral-300)',
          400: 'var(--volt-neutral-400)',
          500: 'var(--volt-neutral-500)',
          600: 'var(--volt-neutral-600)',
          700: 'var(--volt-neutral-700)',
          800: 'var(--volt-neutral-800)',
          900: 'var(--volt-neutral-900)',
          1000: 'var(--volt-neutral-1000)',
        },
        // Semantic
        'volt-success': 'var(--volt-success)',
        'volt-warning': 'var(--volt-warning)',
        'volt-danger': 'var(--volt-danger)',
        'volt-info': 'var(--volt-info)',
        // Surfaces
        'volt-bg': 'var(--volt-bg)',
        'volt-surface': 'var(--volt-surface)',
        'volt-surface-hover': 'var(--volt-surface-hover)',
        'volt-elevated': 'var(--volt-elevated)',
        'volt-border': 'var(--volt-border)',
        'volt-border-hover': 'var(--volt-border-hover)',
        'volt-text': 'var(--volt-text)',
        'volt-text-dim': 'var(--volt-text-dim)',
        'volt-text-secondary': 'var(--volt-text-secondary)',
      },
      borderRadius: {
        'volt-sm': 'var(--volt-radius-sm)',
        'volt-md': 'var(--volt-radius-md)',
        'volt-lg': 'var(--volt-radius-lg)',
        'volt-xl': 'var(--volt-radius-xl)',
        'volt-2xl': 'var(--volt-radius-2xl)',
        'volt-full': 'var(--volt-radius-full)',
      },
      transitionTimingFunction: {
        'volt': 'cubic-bezier(0.4, 0, 0.2, 1)',
      },
      boxShadow: {
        'volt-sm': 'var(--volt-shadow-sm)',
        'volt-md': 'var(--volt-shadow-md)',
        'volt-lg': 'var(--volt-shadow-lg)',
        'volt-glow': 'var(--volt-shadow-glow)',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
      },
      fontSize: {
        'volt-xs': ['12px', '16px'],
        'volt-sm': ['13px', '18px'],
        'volt-base': ['14px', '20px'],
        'volt-md': ['15px', '22px'],
        'volt-lg': ['17px', '24px'],
        'volt-xl': ['20px', '28px'],
        'volt-2xl': ['24px', '32px'],
      },
    },
  },
  plugins: [],
};

export default config;
