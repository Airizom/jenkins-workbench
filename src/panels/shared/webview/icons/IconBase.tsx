import { type ReactNode } from "react";
import { resolveIconClassName } from "./iconClassName";
import type { IconProps } from "./types";

export const MUTED_ICON_CLASS_NAME = "h-4 w-4 text-muted-foreground";

type IconBaseProps = IconProps & {
  children: ReactNode;
  defaultClassName?: string;
};

export function IconBase({
  className,
  defaultClassName = "h-4 w-4",
  children,
  fill = "none",
  stroke = "currentColor",
  strokeLinecap = "round",
  strokeLinejoin = "round",
  strokeWidth = "2",
  viewBox = "0 0 24 24",
  ...props
}: IconBaseProps) {
  return (
    <svg
      aria-hidden="true"
      className={resolveIconClassName(defaultClassName, className)}
      fill={fill}
      stroke={stroke}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      strokeWidth={strokeWidth}
      viewBox={viewBox}
      {...props}
    >
      {children}
    </svg>
  );
}
