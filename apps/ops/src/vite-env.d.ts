/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** Build id baked in by vite.config.ts (commit sha in CI); compared with /build-id.json by the new-version banner. */
  readonly VITE_BUILD_ID?: string;
  readonly VITE_SITE_CANONICAL_HOST?: string;
  readonly VITE_OIDC_AUTHORITY?: string;
  readonly VITE_OIDC_CLIENT_ID?: string;
  readonly VITE_OPS_EDITION?: string;
  readonly VITE_KIORLY_ADMIN_HOSTS?: string;
  /** "1": one canonical admin origin serves all workspaces and roles (D-admin-single-origin). Default OFF. */
  readonly VITE_ADMIN_SINGLE_ORIGIN?: string;
}
interface ImportMeta { readonly env: ImportMetaEnv }
