import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    container: {
      center: true,
      // Phones get 1rem gutters (2rem ate 64px of a 360px screen); desktop
      // keeps the original 2rem from lg up.
      padding: { DEFAULT: "1rem", lg: "2rem" },
      screens: { "2xl": "1400px" },
    },
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        chat: {
          "user-bg": "hsl(var(--chat-user-bg))",
          "user-fg": "hsl(var(--chat-user-fg))",
          "user-border": "hsl(var(--chat-user-border))",
          "char-bg": "hsl(var(--chat-char-bg))",
          "char-fg": "hsl(var(--chat-char-fg))",
          "char-border": "hsl(var(--chat-char-border))",
          body: "hsl(var(--chat-body))",
          em: "hsl(var(--chat-em))",
          quote: "hsl(var(--chat-quote))",
          strong: "hsl(var(--chat-strong))",
          "code-bg": "hsl(var(--chat-code-bg))",
          "code-fg": "hsl(var(--chat-code-fg))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
