import { useState } from "react";
import { zhCN } from "../../i18n/zh-CN";
import { actionClass } from "./settings-controls";
export function ConfirmButton({
  title,
  prompt,
  onConfirm,
  disabled,
  className = actionClass,
}: {
  title: string;
  prompt: string;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} disabled={disabled} onClick={() => setOpen(true)}>
        {title}
      </button>
      {open && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onClose={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
          aria-label={title}
          className="studio-dialog w-96 max-w-full"
        >
          <p className="studio-dialog-desc mt-0 break-all">{prompt}</p>
          <div className="studio-dialog-actions">
            <button type="button" className="agent-btn" onClick={() => setOpen(false)}>
              {zhCN.workActions.cancel}
            </button>
            <button
              type="button"
              className="agent-btn-danger"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {title}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
