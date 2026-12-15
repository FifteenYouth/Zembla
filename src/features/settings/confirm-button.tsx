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
          className="m-auto w-96 max-w-full rounded-lg border border-line bg-bg p-5 text-[13px] text-ink shadow-pop backdrop:bg-ink/35"
        >
          <p className="mb-5 leading-6 break-all">{prompt}</p>
          <div className="flex justify-end gap-2">
            <button type="button" className={actionClass} onClick={() => setOpen(false)}>
              {zhCN.welcome.cancel}
            </button>
            <button
              type="button"
              className={actionClass + " text-danger"}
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
