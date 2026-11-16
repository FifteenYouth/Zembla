import { useState } from "react";
import { TitleBar } from "./TitleBar";
import { StatusBar } from "./StatusBar";
import { Welcome } from "../features/welcome/Welcome";
import type { WorkInfo } from "../ipc/bindings";

/** 应用外壳；作品编辑区将在后续阶段加入。 */
export function App() {
  const [work, setWork] = useState<WorkInfo | null>(null);
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <main className="min-h-0 flex-1 overflow-auto">
        <Welcome work={work} onWorkChange={setWork} />
      </main>
      <StatusBar workTitle={work?.title} />
    </div>
  );
}
