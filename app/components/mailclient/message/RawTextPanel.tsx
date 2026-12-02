import { Check, Copy } from "lucide-react";
import styles from "./RawTextPanel.module.css";
import TooltipIconButton from "@/app/components/TooltipIconButton";
import { useCopyFeedback } from "@/app/components/useCopyFeedback";

type RawTextField = {
  label: string;
  value: string;
};

type RawTextPanelProps = {
  text: string;
  copyText?: string;
  copyLabel: string;
  emptyText?: string;
  fields?: RawTextField[];
  className?: string;
  preClassName?: string;
  constrainHeight?: boolean;
};

function joinClassNames(...values: Array<string | undefined | null | false>) {
  return values.filter(Boolean).join(" ");
}

export default function RawTextPanel({
  text,
  copyText,
  copyLabel,
  emptyText = "",
  fields = [],
  className,
  preClassName,
  constrainHeight = true
}: RawTextPanelProps) {
  const { copiedKey, copy } = useCopyFeedback();
  const copyOk = copiedKey !== null;

  const hasCopyText = (copyText ?? "").trim().length > 0;
  const displayText = text || emptyText;

  return (
    <div
      className={joinClassNames(
        styles.block,
        constrainHeight ? styles.blockConstrained : styles.blockAutoHeight,
        className
      )}
    >
      {fields.length > 0 ? (
        <div className={styles.fields}>
          {fields.map((field) => (
            <div key={`${field.label}:${field.value}`} className={styles.fieldRow}>
              <span className={styles.fieldLabel}>{field.label}</span>
              <span className={styles.fieldValue}>{field.value}</span>
            </div>
          ))}
        </div>
      ) : null}
      <pre className={joinClassNames(styles.view, preClassName)}>{displayText}</pre>
      <TooltipIconButton
        size="1"
        variant="surface"
        className={joinClassNames(styles.copyButton, copyOk && styles.copyOk)}
        onClick={() => {
          if (!hasCopyText) return;
          void copy(copyText ?? "");
        }}
        tooltip={copyLabel}
        disabled={!hasCopyText}
      >
        {copyOk ? <Check size={14} /> : <Copy size={14} />}
      </TooltipIconButton>
    </div>
  );
}
