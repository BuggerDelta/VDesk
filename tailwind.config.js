/** @type {import('tailwindcss').Config} */

// 颜色全部走 CSS 变量（src/styles/index.css），这样三套主题只需切换 :root[data-theme]
// 变量为 "R G B" 三元组，配合 <alpha-value> 支持 bg-line/70 这类透明度修饰符
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        desk: token('desk-rgb'),
        paper: token('paper-rgb'),
        surface: token('surface-rgb'),
        ink: token('ink-rgb'),
        muted: token('muted-rgb'),
        line: token('line-rgb'),
        accent: token('accent-rgb'),
        accentsoft: token('accent-soft-rgb'),
        blue: token('blue-rgb'),
        success: token('success-rgb'),
        warning: token('warning-rgb'),
        danger: token('danger-rgb'),
        warnsoft: token('warning-soft-rgb'),
        insoft: token('blue-soft-rgb'),
        successsoft: token('success-soft-rgb'),
        violet: token('violet-rgb'),
        violetsoft: token('violet-soft-rgb'),
        codesoft: token('code-soft-rgb'),
      },
      borderRadius: { card: '14px', ctrl: '10px' },
      fontFamily: {
        sans: ['system-ui', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
        serif: ['Noto Serif SC', 'Songti SC', 'SimSun', 'serif'],
        mono: ['JetBrains Mono', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
