import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-control hover:bg-primary-hover",
        destructive:
          "bg-danger text-danger-foreground shadow-control hover:bg-danger-hover",
        outline:
          "border border-input bg-surface-button text-foreground shadow-control hover:bg-surface-button-hover active:bg-surface-button-active active:hover:bg-surface-button-active",
        secondary:
          "bg-surface-button text-secondary-foreground shadow-control hover:bg-surface-button-hover active:bg-surface-button-active active:hover:bg-surface-button-active",
        ghost:
          "text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground active:bg-foreground/[0.13]",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2",
        sm: "h-8 gap-1.5 rounded-lg px-3 text-xs",
        action: "h-9 gap-1.5 rounded-lg px-3 text-sm",
        lg: "h-10 rounded-lg px-8",
        icon: "h-9 w-9 p-1.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
