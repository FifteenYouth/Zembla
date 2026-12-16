import type { DragEvent } from "react";

// Only a drag started by this window can reference a work file. Never trust text from outside.
const workFileType = "application/x-zembla-work-file";
let draggedPath: string | undefined;

export function workFileDrag(path: string) {
  return {
    draggable: true,
    onDragStart(event: DragEvent) {
      draggedPath = path;
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData(workFileType, path);
    },
    onDragEnd() {
      draggedPath = undefined;
    },
  };
}

export function isWorkFileDrag(data: DataTransfer) {
  return !!draggedPath && data.types.includes(workFileType);
}

export function takeWorkFile(data: DataTransfer) {
  if (!isWorkFileDrag(data) || data.getData(workFileType) !== draggedPath) return;
  const path = draggedPath;
  draggedPath = undefined;
  return path;
}
