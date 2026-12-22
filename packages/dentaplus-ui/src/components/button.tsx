import type { ButtonHTMLAttributes } from "react";
import { cx } from "../lib/cx.ts";

const VARIANTS = {
  primary: "bg-primary text-primary-foreground shadow-xs hover:bg-[color-mix(in_oklab,var(--dp-primary)_88%,var(--dp-foreground))]",
  outline: "border border-input bg-surface shadow-xs hover:border-muted-foreground/40 hover:bg-muted",
  ghost: "hover:bg-muted",
  destructive: "bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90",
  link: "px-0! text-primary underline-offset-4 hover:underline",
} as const;

const SIZES = {
  // On touch screens (phones, tablets) buttons grow to a comfortable finger target; mouse sizes stay as they were.
  sm: "h-8 gap-1.5 px-3 text-[13px] pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-sm",
  md: "h-9 gap-1.5 px-3.5 text-sm pointer-coarse:h-10",
  icon: "size-8 [&_svg]:size-4 pointer-coarse:size-9 pointer-coarse:[&_svg]:size-5",
} as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
}

export function Button({ variant = "primary", size = "md", className, type = "button", ...props }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        // A press shrinks the button a touch (160 ms), so a click or tap is felt even before anything loads.
        "inline-flex shrink-0 items-center justify-center rounded-md font-semibold whitespace-nowrap transition-[color,background-color,border-color,scale] duration-160 ease-out active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    />
  );
}
