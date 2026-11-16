/** 界面文案集中管理。 */
export const zhCN = {
  app: { name: "Zembla", tagline: "微火" },
  titlebar: {
    minimize: "最小化",
    maximize: "最大化",
    restore: "还原",
    close: "关闭",
  },
  welcome: {
    heading: "还没有打开作品",
    body: "新建一个作品文件夹，或者打开已有的文件夹。",
    openFolder: "打开作品",
    createWork: "新建作品",
    recent: "最近作品",
    noRecent: "还没有最近打开的作品。",
    importHeading: "导入这个文件夹？",
    importDescription:
      "这不是 Zembla 作品。确认导入后，会在这个文件夹中添加作品信息和 .zembla 文件夹，不会修改已有文稿。",
    createHeading: "新建作品",
    createDescription: "将在所选位置下创建作品文件夹。",
    titleLabel: "作品名称",
    cancel: "取消",
    confirmImport: "确认导入",
    confirmCreate: "创建并打开",
    opened: "作品已打开",
    workspacePending: "文件树和编辑器将在后续阶段接入。",
    closeWork: "关闭作品",
    readonly: "只读",
    recentSaveFailed: "作品已打开，但未能保存到最近作品。",
    recentLoadFailed: "无法读取最近作品。",
    unknownError: "操作没有完成，请重试。",
    createOpenFailed:
      "作品文件夹已创建，但没有打开成功。请使用“打开作品”选择它。",
    folderLocation: "文件夹",
    folderChoose: "选择作品文件夹",
    parentChoose: "选择新作品的保存位置",
    pathLabel: "位置",
  },
  statusbar: { ready: "就绪", noWork: "未打开作品" },
} as const;

export type Messages = typeof zhCN;
