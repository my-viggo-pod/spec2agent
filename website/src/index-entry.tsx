import "./styles/main.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { AppIndex } from "./AppIndex";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <AppIndex />
    </React.StrictMode>
  );
}
