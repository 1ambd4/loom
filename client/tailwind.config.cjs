/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: ["selector", ".dark"],
  theme: {
    extend: {
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          hover: "hsl(var(--primary-hover))",
          subtle: "hsl(var(--primary-subtle))",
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
        destructive: {
          hover: "hsl(var(--destructive-hover))",
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        surface: {
          DEFAULT: "hsl(var(--surface))",
          muted: "hsl(var(--surface-muted))",
          elevated: "hsl(var(--surface-elevated))",
          sidebar: "hsl(var(--surface-sidebar))",
          control: "hsl(var(--surface-control))",
          capsule: "hsl(var(--surface-capsule))",
          button: "hsl(var(--surface-button))",
          "button-hover": "hsl(var(--surface-button-hover))",
          "button-active": "hsl(var(--surface-button-active))",
          "inset-track": "hsl(var(--surface-inset-track))",
          "inset-active": "hsl(var(--surface-inset-active))",
          "inset-hover": "hsl(var(--surface-inset-hover))",
          "sidebar-hover": "hsl(var(--surface-sidebar-hover))",
          "sidebar-active": "hsl(var(--surface-sidebar-active))",
          hover: "hsl(var(--surface-hover))",
          active: "hsl(var(--surface-active))",
          "elevated-hover": "hsl(var(--surface-elevated-hover))",
          "elevated-active": "hsl(var(--surface-elevated-active))",
        },
        brand: {
          subtle: "hsl(var(--brand-subtle))",
          DEFAULT: "hsl(var(--brand))",
          foreground: "hsl(var(--brand-foreground))",
          2: "hsl(var(--brand-2))",
          "2-foreground": "hsl(var(--brand-2-foreground))",
          "2-subtle": "hsl(var(--brand-2-subtle))",
        },
        info: {
          subtle: "hsl(var(--info-subtle))",
          DEFAULT: "hsl(var(--info))",
          foreground: "hsl(var(--info-foreground))",
        },
        success: {
          subtle: "hsl(var(--success-subtle))",
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          subtle: "hsl(var(--warning-subtle))",
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        danger: {
          hover: "hsl(var(--danger-hover))",
          subtle: "hsl(var(--danger-subtle))",
          DEFAULT: "hsl(var(--danger))",
          foreground: "hsl(var(--danger-foreground))",
        },
        chart: {
          1: "hsl(var(--chart-1))",
          2: "hsl(var(--chart-2))",
          3: "hsl(var(--chart-3))",
          4: "hsl(var(--chart-4))",
          5: "hsl(var(--chart-5))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        overlay: "hsl(var(--overlay))",
        scrollbar: {
          thumb: "hsl(var(--scrollbar-thumb))",
          "thumb-hover": "hsl(var(--scrollbar-thumb-hover))",
        },
        "switch-track": "hsl(var(--switch-track))",
        "switch-thumb": "hsl(var(--switch-thumb))",
        "switch-thumb-active": "hsl(var(--switch-thumb-active))",
      },
      boxShadow: {
        control: "var(--shadow-control)",
        "inset-control": "var(--shadow-inset-control)",
        card: "var(--shadow-card)",
        "card-hover": "var(--shadow-card-hover)",
        popover: "var(--shadow-popover)",
        sm: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
        md: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
        lg: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
      },
      borderRadius: {
        sm: "0.375rem",
        md: "0.5rem",
        lg: "0.875rem",
        xl: "1.125rem",
        "2xl": "1.375rem",
        "3xl": "1.625rem",
      },
      fontFamily: {
        // --font-sans and --font-mono already contain complete runtime stacks;
        // adding fallback lists here would duplicate them after substitution.
        sans: ["var(--font-sans)"],
        mono: ["var(--font-mono)"],
      },
      animation: {
        "fade-in": "fadeIn 0.5s ease-out",
        "slide-up": "slideUp 0.5s ease-out",
        "slide-down": "slideDown 0.3s ease-out",
        "slide-in-right": "slideInRight 0.3s ease-out",
        "pulse-slow": "pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
      keyframes: {
        fadeIn: {
          "0%": {
            opacity: "0",
          },
          "100%": {
            opacity: "1",
          },
        },
        slideUp: {
          "0%": {
            transform: "translateY(20px)",
            opacity: "0",
          },
          "100%": {
            transform: "translateY(0)",
            opacity: "1",
          },
        },
        slideDown: {
          "0%": {
            transform: "translateY(-100%)",
            opacity: "0",
          },
          "100%": {
            transform: "translateY(0)",
            opacity: "1",
          },
        },
        slideInRight: {
          "0%": {
            transform: "translateX(100%)",
            opacity: "0",
          },
          "100%": {
            transform: "translateX(0)",
            opacity: "1",
          },
        },
        "accordion-down": {
          from: {
            height: "0",
          },
          to: {
            height: "var(--radix-accordion-content-height)",
          },
        },
        "accordion-up": {
          from: {
            height: "var(--radix-accordion-content-height)",
          },
          to: {
            height: "0",
          },
        },
      },
    },
  },
  plugins: [],
};
