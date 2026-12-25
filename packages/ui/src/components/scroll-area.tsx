"use client";

import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";
import { forwardRef } from "react";
import { cn } from "../lib/cn";

/**
 * A panel that scrolls inside itself, with the app's slim scrollbar drawn over its content instead of
 * beside it. It shows whenever there's more to scroll. Any other scrolling box has the same scrollbar
 * from `packages/config/tailwind-preset.css`. Put padding on the children, not on this box: it clips
 * at its edge, so a control flush against it loses its focus ring.
 */
export const ScrollArea = forwardRef<
  React.ElementRef<typeof ScrollAreaPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ScrollAreaPrimitive.Root>
>(({ className, children, ...props }, ref) => (
  <ScrollAreaPrimitive.Root ref={ref} type="auto" className={cn("relative overflow-hidden", className)} {...props}>
    <ScrollAreaPrimitive.Viewport className="h-full w-full rounded-[inherit]">
      {children}
    </ScrollAreaPrimitive.Viewport>
    <ScrollAreaPrimitive.Scrollbar
      orientation="vertical"
      className="flex w-3 touch-none select-none p-[3px]"
    >
      <ScrollAreaPrimitive.Thumb className="relative flex-1 rounded-full bg-scrollbar hover:bg-scrollbar-hover" />
    </ScrollAreaPrimitive.Scrollbar>
    <ScrollAreaPrimitive.Scrollbar
      orientation="horizontal"
      className="flex h-3 touch-none select-none flex-col p-[3px]"
    >
      <ScrollAreaPrimitive.Thumb className="relative flex-1 rounded-full bg-scrollbar hover:bg-scrollbar-hover" />
    </ScrollAreaPrimitive.Scrollbar>
    <ScrollAreaPrimitive.Corner />
  </ScrollAreaPrimitive.Root>
));

ScrollArea.displayName = "ScrollArea";
