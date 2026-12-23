import type { ReactNode } from "react";
import { SIDE_PANEL_WIDTH } from "./sidePanelLayout";

type Props = { hidden?: boolean; children: ReactNode };

/** The column at the right edge of the mail view that the side panels share. */
export default function SidePanelSlot({ hidden = false, children }: Props) {
  return (
    <>
      {!hidden && (
        <div className="resizer" style={{ cursor: "default", pointerEvents: "none" }} />
      )}
      <div
        style={{
          width: SIDE_PANEL_WIDTH,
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
