/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./playground.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#0B0D11",
        surface: "#12151C",
        elevated: "#181C26",
        panel: "#0E1117",
        hairline: "rgba(255, 255, 255, 0.09)",
        "hairline-strong": "rgba(255, 255, 255, 0.18)",
        accent: {
          amber: "#F59E0B",
          "amber-hover": "#FBBF24",
          cyan: "#38BDF8",
          emerald: "#10B981",
          rose: "#F43F5E",
        },
      },
      fontFamily: {
        sans: [
          '"Inter"',
          "-apple-system",
          "BlinkMacSystemFont",
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          '"Noto Sans SC"',
          '"Segoe UI"',
          "Roboto",
          "sans-serif",
        ],
        mono: [
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          '"Cascadia Code"',
          '"SF Mono"',
          "Menlo",
          "Monaco",
          "Consolas",
          "ui-monospace",
          "monospace",
        ],
      },
      boxShadow: {
        blueprint: "0 24px 64px -20px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.06)",
      },
    },
  },
  plugins: [],
};
