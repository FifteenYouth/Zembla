/**
 * 界面文案。
 *
 * AGENTS.md 第 5 节：组件里不硬编码中文字符串，统一放这里。
 * 第一版只有中文，结构上为以后多语言留口子。
 */
export const zhCN = {
  app: {
    name: "Zembla",
    tagline: "微火",
  },
  titlebar: {
    minimize: "最小化",
    maximize: "最大化",
    restore: "还原",
    close: "关闭",
  },
  welcome: {
    heading: "还没有打开作品",
    body: "新建一个作品文件夹，或者打开已有的文件夹开始写作。",
    openFolder: "打开作品",
    createWork: "新建作品",
  },
  statusbar: {
    ready: "就绪",
    noWork: "未打开作品",
  },
} as const;

export type Messages = typeof zhCN;
