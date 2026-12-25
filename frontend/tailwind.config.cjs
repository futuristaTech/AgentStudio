const colors = require("tailwindcss/colors");

// Thème « graphite » partagé avec l’interface principale (static/style.css).
// Les composants gardent leurs classes : la palette est inversée ici, pour que les teintes claires (50–200)
// deviennent des fonds teintés et les foncées (600–900) un texte clair. Chaque paire de classes garde ainsi
// son contraste. slate, indigo (accent cyan) et white lisent les variables de src/styles.css.
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const fromVars = (name) => Object.fromEntries(STEPS.map((s) => [s, `rgb(var(--tw-${name}-${s}) / <alpha-value>)`]));

const SURFACE = [17, 22, 31];
const hex = (h) => h.match(/\w\w/g).map((x) => parseInt(x, 16));
const mix = (color, amount) => `#${hex(color).map((c, i) => Math.round(SURFACE[i] + (c - SURFACE[i]) * amount).toString(16).padStart(2, "0")).join("")}`;
const invert = (c) => ({
  50: mix(c[500], 0.13),
  100: mix(c[500], 0.22),
  200: c[800],
  300: c[700],
  400: c[600],
  500: c[500],
  600: c[400],
  700: c[300],
  800: c[200],
  900: c[100],
  950: c[50],
});

module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        white: "rgb(var(--tw-white) / <alpha-value>)",
        slate: fromVars("slate"),
        indigo: fromVars("indigo"),
        red: invert(colors.red),
        rose: invert(colors.rose),
        orange: invert(colors.orange),
        amber: invert(colors.amber),
        emerald: invert(colors.emerald),
        sky: invert(colors.sky),
        blue: invert(colors.blue),
        violet: invert(colors.violet),
      },
      boxShadow: {
        sm: "0 1px 2px rgb(0 0 0 / 0.35)",
        DEFAULT: "0 2px 8px rgb(0 0 0 / 0.4)",
        lg: "0 12px 32px rgb(0 0 0 / 0.5), 0 0 0 1px rgb(255 255 255 / 0.03)",
        xl: "0 24px 64px rgb(0 0 0 / 0.6)",
      },
    },
  },
  plugins: [],
};
