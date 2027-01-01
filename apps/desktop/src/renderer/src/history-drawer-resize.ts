// The column's edge drag: the width follows the pointer's horizontal travel until release, and the
// keyboard steps it. The parent owns and persists the width.

import { useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { HISTORY_COLUMN_WIDTH } from "../../shared/history-column";

export interface ColumnResize {
  onResizePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizePointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizePointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

export function useColumnResize({ width, onResize }: {
  width: number;
  onResize: (width: number) => void;
}): ColumnResize {
  const columnResize = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const stepWidth = (next: number) => onResize(Math.max(HISTORY_COLUMN_WIDTH.min, Math.min(HISTORY_COLUMN_WIDTH.max, next)));

  // Edge drag: track the pointer until release; the width follows the pointer's horizontal travel.
  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || columnResize.current) return;
    columnResize.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = columnResize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    stepWidth(drag.startWidth + event.clientX - drag.startX);
  };
  const onResizePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (columnResize.current?.pointerId !== event.pointerId) return;
    columnResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") stepWidth(width - step);
    else if (event.key === "ArrowRight") stepWidth(width + step);
    else if (event.key === "Home") stepWidth(HISTORY_COLUMN_WIDTH.min);
    else if (event.key === "End") stepWidth(HISTORY_COLUMN_WIDTH.max);
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { onResizePointerDown, onResizePointerMove, onResizePointerUp, onResizeKeyDown };
}
