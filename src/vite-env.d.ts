/// <reference types="vite/client" />

type AxiPublicConfig = {
  backendBaseUrl: string;
  accountDomain: string;
  turnstileSiteKey: string;
  pollBaseUrl?: string;
  environment?: "production" | "sandbox";
};

type TurnstileRenderOptions = {
  sitekey: string;
  action?: string;
  size?: "normal" | "compact";
  retry?: "never" | "auto";
  "refresh-expired"?: "never" | "auto" | "manual";
  "refresh-timeout"?: "never" | "auto" | "manual";
  "response-field"?: boolean;
  "before-interactive-callback"?: () => void;
  "timeout-callback"?: () => void;
  callback?: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
};

type TurnstileEvent = { status: "verified"; token: string } | { status: "expired" | "error" };

interface Window {
  flutter_inappwebview?: {
    callHandler(name: "axichatTurnstile", event: TurnstileEvent): Promise<unknown>;
  };
  AXI_CONFIG?: AxiPublicConfig;
  turnstile?: {
    render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
    reset: (widgetId: string) => void;
    remove: (widgetId: string) => void;
  };
}
