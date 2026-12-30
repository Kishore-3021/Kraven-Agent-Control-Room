import {
  forwardRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { ChevronDownIcon } from "./Icons";

/* -------------------------------------------------------------------------- */
/* Page Header                                                                */
/* -------------------------------------------------------------------------- */

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 pb-1">
      <div className="space-y-1 min-w-0">
        {eyebrow && (
          <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-[#A78BFA]">
            {eyebrow}
          </div>
        )}
        <h1 className="text-xl font-semibold tracking-tight text-[#F3F4F6]">
          {title}
        </h1>
        <p className="text-xs text-[#9CA3AF] max-w-3xl leading-relaxed">
          {subtitle}
        </p>
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Layered Surface Containers                                                 */
/* -------------------------------------------------------------------------- */

export function Surface({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-lg border border-[#222530] bg-[#0E0F13] ${className}`}
    >
      {children}
    </section>
  );
}

export function SurfaceHeader({
  title,
  subtitle,
  badge,
  actions,
}: {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="px-4 py-3 border-b border-[#222530] flex flex-wrap items-center justify-between gap-2.5">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-mono uppercase tracking-wider text-[#D1D5DB] font-medium">
            {title}
          </h2>
          {badge}
        </div>
        {subtitle && (
          <p className="text-[11px] text-[#6B7280] mt-0.5">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Button                                                                     */
/* -------------------------------------------------------------------------- */

type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "success"
  | "warning";
type ButtonSize = "xs" | "sm" | "md";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-[#7C3AED] hover:bg-[#8B5CF6] active:bg-[#6D28D9] text-white border border-[#8B5CF6]/50 shadow-xs",
  secondary:
    "bg-[#14161D] hover:bg-[#1B1E27] text-[#F3F4F6] border border-[#2F3342] hover:border-[#43495E]",
  ghost:
    "bg-transparent hover:bg-[#14161D] text-[#9CA3AF] hover:text-[#F3F4F6] border border-transparent",
  danger:
    "bg-[#EF4444]/12 hover:bg-[#EF4444]/20 text-[#FCA5A5] border border-[#EF4444]/40",
  success:
    "bg-[#10B981] hover:bg-[#34D399] text-[#05150E] border border-[#34D399]/50 font-semibold",
  warning:
    "bg-[#F59E0B]/12 hover:bg-[#F59E0B]/20 text-[#FCD34D] border border-[#F59E0B]/40",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: "px-2.5 py-1 text-[11px] rounded-md gap-1.5",
  sm: "px-3 py-1.5 text-xs rounded-md gap-1.5",
  md: "px-4 py-2 text-xs rounded-md gap-2",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = "secondary",
      size = "sm",
      icon,
      className = "",
      children,
      type = "button",
      ...props
    },
    ref
  ) {
    return (
      <button
        ref={ref}
        type={type}
        className={`inline-flex items-center justify-center font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
        {...props}
      >
        {icon}
        {children}
      </button>
    );
  }
);

/* -------------------------------------------------------------------------- */
/* Form Controls (Input, Select, Textarea, SwitchToggle)                      */
/* -------------------------------------------------------------------------- */

export const Input = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & { leftIcon?: ReactNode }
>(function Input({ leftIcon, className = "", ...props }, ref) {
  if (leftIcon) {
    return (
      <div className="relative flex items-center">
        <span className="absolute left-2.5 text-[#6B7280] pointer-events-none">
          {leftIcon}
        </span>
        <input
          ref={ref}
          className={`w-full rounded-md border border-[#222530] bg-[#09090B] pl-8 pr-3 py-1.5 text-xs text-[#F3F4F6] placeholder:text-[#6B7280] hover:border-[#2F3342] focus:border-[#8B5CF6] focus:outline-none transition-colors ${className}`}
          {...props}
        />
      </div>
    );
  }
  return (
    <input
      ref={ref}
      className={`w-full rounded-md border border-[#222530] bg-[#09090B] px-3 py-1.5 text-xs text-[#F3F4F6] placeholder:text-[#6B7280] hover:border-[#2F3342] focus:border-[#8B5CF6] focus:outline-none transition-colors ${className}`}
      {...props}
    />
  );
});

export const Select = forwardRef<
  HTMLSelectElement,
  SelectHTMLAttributes<HTMLSelectElement>
>(function Select({ className = "", children, ...props }, ref) {
  return (
    <div className="relative">
      <select
        ref={ref}
        className={`w-full appearance-none rounded-md border border-[#222530] bg-[#09090B] pl-3 pr-8 py-1.5 text-xs text-[#F3F4F6] hover:border-[#2F3342] focus:border-[#8B5CF6] focus:outline-none transition-colors cursor-pointer truncate ${className}`}
        {...props}
      >
        {children}
      </select>
      <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[#6B7280]">
        <ChevronDownIcon className="w-3.5 h-3.5" />
      </span>
    </div>
  );
});

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className = "", ...props }, ref) {
  return (
    <textarea
      ref={ref}
      className={`w-full rounded-md border border-[#222530] bg-[#09090B] px-3 py-2 text-xs text-[#F3F4F6] placeholder:text-[#6B7280] hover:border-[#2F3342] focus:border-[#8B5CF6] focus:outline-none transition-colors ${className}`}
      {...props}
    />
  );
});

export function SwitchToggle({
  checked,
  onChange,
  title,
  description,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  title: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <label
      className={`rounded-md border border-[#222530] bg-[#14161D] p-3 flex items-start justify-between gap-3 transition-colors ${
        disabled
          ? "opacity-50 cursor-not-allowed"
          : "hover:border-[#2F3342] cursor-pointer"
      }`}
    >
      <div className="space-y-0.5 min-w-0">
        <div className="text-xs font-medium text-[#F3F4F6]">{title}</div>
        {description && (
          <div className="text-[11px] text-[#9CA3AF] leading-relaxed">
            {description}
          </div>
        )}
      </div>
      <span className="relative inline-flex items-center shrink-0 mt-0.5">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <span
          className={`w-9 h-5 rounded-full border transition-colors flex items-center px-0.5 ${
            checked
              ? "bg-[#7C3AED] border-[#8B5CF6]"
              : "bg-[#09090B] border-[#2F3342]"
          }`}
        >
          <span
            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform ${
              checked ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </span>
      </span>
    </label>
  );
}

/* -------------------------------------------------------------------------- */
/* Metric Card & Empty State                                                  */
/* -------------------------------------------------------------------------- */

export function MetricCard({
  label,
  value,
  subtext,
  accent = "default",
}: {
  label: string;
  value: ReactNode;
  subtext?: ReactNode;
  accent?: "default" | "violet" | "emerald" | "amber" | "crimson";
}) {
  const toneClass: Record<typeof accent, string> = {
    default: "text-[#F3F4F6]",
    violet: "text-[#C4B5FD]",
    emerald: "text-[#34D399]",
    amber: "text-[#FBBF24]",
    crimson: "text-[#F87171]",
  };

  const barClass: Record<typeof accent, string> = {
    default: "bg-[#2F3342]",
    violet: "bg-[#8B5CF6]",
    emerald: "bg-[#10B981]",
    amber: "bg-[#F59E0B]",
    crimson: "bg-[#EF4444]",
  };

  return (
    <div className="rounded-lg border border-[#222530] bg-[#0E0F13] p-3.5 relative overflow-hidden">
      <div className={`absolute inset-x-0 top-0 h-[2px] ${barClass[accent]}`} />
      <div className="text-[11px] font-mono uppercase tracking-wider text-[#6B7280]">
        {label}
      </div>
      <div
        className={`text-2xl font-semibold font-mono tabular-nums mt-1.5 ${toneClass[accent]}`}
      >
        {value}
      </div>
      {subtext && (
        <div className="text-[11px] text-[#9CA3AF] mt-1 font-mono truncate">
          {subtext}
        </div>
      )}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="py-10 px-6 flex flex-col items-center justify-center text-center">
      {icon && (
        <div className="w-10 h-10 rounded-lg border border-[#2F3342] bg-[#14161D] text-[#A78BFA] flex items-center justify-center mb-3">
          {icon}
        </div>
      )}
      <div className="text-xs font-semibold text-[#F3F4F6]">{title}</div>
      <p className="text-xs text-[#6B7280] max-w-md mt-1 leading-relaxed">
        {description}
      </p>
      {action && <div className="mt-3.5">{action}</div>}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Segmented Tabs & Formatting Utilities                                      */
/* -------------------------------------------------------------------------- */

export function SegmentedTabs<T extends string>({
  tabs,
  active,
  onChange,
}: {
  tabs: Array<{ id: T; label: string; count?: number }>;
  active: T;
  onChange: (id: T) => void;
}) {
  return (
    <div
      role="tablist"
      className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0E0F13] border border-[#222530]"
    >
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(tab.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap ${
              isActive
                ? "bg-[#1B1E27] text-[#F3F4F6] border border-[#8B5CF6]/45 shadow-2xs"
                : "text-[#9CA3AF] hover:text-[#F3F4F6] border border-transparent"
            }`}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={`px-1.5 py-0.2 rounded text-[10px] font-mono tabular-nums ${
                  isActive
                    ? "bg-[#8B5CF6]/20 text-[#DDD6FE]"
                    : "bg-[#14161D] text-[#6B7280]"
                }`}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function normalizeWindowsPath(raw: string | null | undefined): string {
  if (!raw) return "—";
  const hasBackslash = raw.includes("\\");
  const parts = raw.replace(/\\/g, "/").split("/");
  const normalized: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === ".." && normalized.length > 1) {
      normalized.pop();
    } else {
      normalized.push(seg);
    }
  }
  return normalized.join(hasBackslash ? "\\" : "/");
}
