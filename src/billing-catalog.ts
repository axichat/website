import { AccountApi, ApiError, type Catalog } from "./account-api";

export class BillingCatalog {
  current: Catalog | null = null;
  pending = false;
  retryAt = 0;
  error: unknown = null;

  constructor(private api: Pick<AccountApi, "catalog" | "config">) {}

  async load(): Promise<Catalog | null> {
    if (this.pending || Date.now() < this.retryAt) return null;
    this.pending = true;
    this.error = null;
    try {
      const next = await this.api.catalog();
      if (next.environment !== (this.api.config.environment ?? "production")) throw new ApiError("configuration_error");
      this.current = next;
      this.retryAt = 0;
      return next;
    } catch (error) {
      this.error = error;
      this.retryAt = error instanceof ApiError ? error.retryAt : 0;
      if (!this.retryAt && error instanceof ApiError) {
        if (error.code === "rate_limited") this.retryAt = Date.now() + 60000;
        if (error.code === "billing_catalog_unavailable") this.retryAt = Date.now() + 300000;
      }
      if (this.current) this.current = { ...this.current, stale: true };
      return null;
    } finally {
      this.pending = false;
    }
  }
}
