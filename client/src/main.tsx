import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "@/App";
import { ThemeProvider } from "@/components/theme-provider";

import "@/index.css";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("#root not found in index.html");
}

createRoot(container).render(
  <StrictMode>
    <ThemeProvider defaultTheme="system" storageKey="loom-theme">
      <App />
    </ThemeProvider>
  </StrictMode>,
);
