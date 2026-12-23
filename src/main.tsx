import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app/App";
import "./ui/theme.css";
import { openWork, recentWorks } from "./ipc/client";
import { useEditorStore } from "./features/editor/store";
import {
  useAgentNames,
  useAgentProfiles,
  usePreferences,
  useThemeStore,
} from "./features/settings/store";
import { initializeAgentPermissions } from "./features/agent/permissions";

const root = document.getElementById("root");
if (!root) {
  throw new Error("找不到 #root 挂载点");
}

const app = ReactDOM.createRoot(root);
async function bootstrap() {
  await Promise.all([
    useThemeStore.getState().initialize(),
    usePreferences.getState().initialize(),
    useAgentNames.getState().initialize(),
    useAgentProfiles.getState().initialize(),
    initializeAgentPermissions(),
  ]);
  const { prefs } = usePreferences.getState();
  useEditorStore.setState({
    editorMode: prefs.source ? "source" : "edit",
    paragraphIndent: prefs.indent,
  });
  let initialWork = null;
  let failed = false;
  if (prefs.reopen) {
    try {
      const last = (await recentWorks())[0];
      if (last) initialWork = await openWork(last.path);
    } catch {
      failed = true;
    }
  }
  app.render(
    <React.StrictMode>
      <App initialWork={initialWork} startupFailed={failed} />
    </React.StrictMode>,
  );
}
void bootstrap();
