import { TitleBar } from "./TitleBar";
import { StatusBar } from "./StatusBar";
import { Welcome } from "../features/welcome/Welcome";

/**
 * 应用外壳：标题栏 + 主区 + 状态栏。
 *
 * 阶段 1 起主区换成「文件树 + 编辑器 + 对话栏」三栏布局，
 * 现在先放欢迎页。
 */
export function App() {
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <main className="min-h-0 flex-1 overflow-auto">
        <Welcome />
      </main>
      <StatusBar />
    </div>
  );
}
