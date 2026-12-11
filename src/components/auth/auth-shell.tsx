"use client";

import { useState } from "react";
import { useBranding } from "@/components/branding-provider";
import { LanguageSelector } from "@/components/language-selector";
import { ProductMark } from "@/components/product-mark";
import type { AuthShellProps } from "./types";

export function AuthShell({
  icon: Icon,
  title,
  description,
  children,
  footer,
  steps,
}: AuthShellProps) {
  const branding = useBranding();
  const [iconUrl, setIconUrl] = useState(branding.iconUrl);
  const [iconFailed, setIconFailed] = useState(false);
  const [brandingIconUrl, setBrandingIconUrl] = useState(branding.iconUrl);

  // Start over with the new icon whenever the branding icon changes.
  if (brandingIconUrl !== branding.iconUrl) {
    setBrandingIconUrl(branding.iconUrl);
    setIconUrl(branding.iconUrl);
    setIconFailed(false);
  }

  return (
    <div className="flex min-h-dvh flex-col overflow-y-auto bg-[var(--canvas)] pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-neutral-900 sm:px-6 sm:py-6 lg:px-10 lg:py-10">
      <main className="mx-auto my-auto grid w-full max-w-5xl shrink-0 grid-rows-[auto_1fr] overflow-hidden bg-white min-h-dvh sm:min-h-0 sm:grid-rows-none sm:rounded-3xl sm:shadow-xl lg:grid-cols-[minmax(0,0.86fr)_minmax(0,1.14fr)]">
        <section className="flex flex-col bg-[#101828] p-6 text-white sm:p-10 lg:p-12">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-white/10">
              {iconFailed ? (
                <Icon className="h-5 w-5 text-white" />
              ) : (
                <img
                  src={iconUrl}
                  onError={() => {
                    if (iconUrl !== "/icon-96.png") setIconUrl("/icon-96.png");
                    else setIconFailed(true);
                  }}
                  alt=""
                  className="h-8 w-8 object-contain"
                />
              )}
            </span>
            <ProductMark name={branding.appName} tone="inverse" />
          </div>

          <div className="mt-8 lg:mt-12">
            <h1 className="max-w-md text-3xl font-semibold leading-tight tracking-tight text-white sm:text-4xl">
              {title}
            </h1>
            {description && (
              <p className="mt-4 max-w-md text-base leading-7 text-blue-100/80">
                {description}
              </p>
            )}
          </div>

          <p className="mt-8 hidden max-w-sm text-sm leading-6 text-blue-100/70 lg:block">
            Private company mail and Drive workspace for ClipSync Cloud. Sign in with your @clipsyncloud.com or @hr.clipsyncloud.com account — works in webmail and the ClipSync Mail desktop app.
          </p>
        </section>

        <section className="flex min-w-0 flex-col justify-start bg-white px-6 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-6 sm:justify-center sm:p-10 lg:p-12">
          {steps && (
            <div className="mb-7 flex flex-wrap gap-2 text-xs font-semibold">
              {steps.map((step, index) => (
                <span key={step.label} className="flex items-center gap-2">
                  <span className={step.active ? "text-blue-700" : "text-neutral-500"}>
                    {index + 1} {step.label}
                  </span>
                  {index < steps.length - 1 && (
                    <span className="text-neutral-300">/</span>
                  )}
                </span>
              ))}
            </div>
          )}
          <div className="w-full">{children}</div>
          {footer && (
            <div className="mt-8 text-sm font-medium text-blue-700">
              {footer}
            </div>
          )}
          <div className="mt-8">
            <LanguageSelector variant="text" />
          </div>
        </section>
      </main>
    </div>
  );
}
