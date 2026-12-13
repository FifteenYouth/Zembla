import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import "./ui/theme.css";
import { useThemeStore } from "./features/settings/store";

const root = document.getElementById("root");
if (!root) {
  throw new Error("找不到 #root 挂载点");
}

const app = ReactDOM.createRoot(root);
void useThemeStore
  .getState()
  .initialize()
  .then(() =>
    app.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  );
