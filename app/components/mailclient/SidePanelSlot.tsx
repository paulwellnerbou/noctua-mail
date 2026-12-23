import { useRef, type ReactNode } from "react";

type Props = {
  hidden?: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  children: ReactNode;
};

/** The column at the right edge of the mail view that the side panels share. */
export default function SidePanelSlot({ hidden = false, width, onWidthChange, children }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  return (
    <>
      {!hidden && (
        <div
          className="resizer"
          onPointerDown={(event) => {
            event.preventDefault();
            // Without the capture, the frame of an opened mail swallows the moves above it.
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const resizer = event.currentTarget;
            if (!panelRef.current || !resizer.hasPointerCapture(event.pointerId)) return;
            const { right } = panelRef.current.getBoundingClientRect();
            onWidthChange(right - event.clientX - resizer.offsetWidth / 2);
          }}
        />
      )}
      <div
        ref={panelRef}
        style={{
          width,
          flexShrink: 0,
          display: hidden ? "none" : "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden"
        }}
      >
        {children}
      </div>
    </>
  );
}
