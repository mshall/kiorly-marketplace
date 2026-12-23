/**
 * Provider-neutral boot-time database secret (W66, cloud-agnostic). Imported dynamically by docker-entrypoint.mjs.
 *
 * Order, defaults unchanged:
 *   1. No DB_SECRET_ARN / DB_SECRET_REF: the runtime already injected DATABASE_URL (CCE / ECS secret injection, Kubernetes, compose). Nothing is fetched.
 *   2. SECRETS_PROVIDER=aws-sm (default): Secrets Manager `GetSecretValue` for the id in DB_SECRET_ARN (existing behaviour).
 *   3. SECRETS_PROVIDER=huawei-csms: Huawei DEW CSMS, secret NAME in DB_SECRET_ARN (or DB_SECRET_REF); needs the package `@huaweicloud/huaweicloud-sdk-csms`
 *      and HUAWEICLOUD_SDK_AK, HUAWEICLOUD_SDK_SK, HUAWEICLOUD_PROJECT_ID, HUAWEICLOUD_CSMS_ENDPOINT. SDK class names UNVERIFIED against a real account.
 *   4. SECRETS_PROVIDER=env: the ref is the NAME of an environment variable that holds the secret JSON.
 * The secret JSON is {username,password,host,port?,dbname?}.
 */
export function dbSecretRef(env = process.env) {
  return (env.DB_SECRET_ARN ?? env.DB_SECRET_REF ?? "").trim() || undefined;
}

export function secretsProviderKind(env = process.env) {
  const k = (env.SECRETS_PROVIDER ?? "aws-sm").trim().toLowerCase();
  if (k !== "aws-sm" && k !== "huawei-csms" && k !== "env") throw new Error(`SECRETS_PROVIDER=${k} is not supported at boot (aws-sm, huawei-csms, env)`);
  return k;
}

/** Same URL the entrypoint always built from the secret JSON. */
export function databaseUrlFromSecretJson(secretString) {
  const j = JSON.parse(secretString ?? "{}");
  const u = encodeURIComponent(String(j.username ?? ""));
  const p = encodeURIComponent(String(j.password ?? ""));
  const host = j.host ?? j.hostname ?? j.endpoint;
  const port = j.port ?? 5432;
  const dbname = j.dbname ?? j.database ?? "postgres";
  if (!host) throw new Error("DB secret JSON missing host");
  return { url: `postgresql://${u}:${p}@${host}:${port}/${dbname}?schema=public&sslmode=no-verify`, host, port, dbname };
}

/** Returns a fetcher `(ref) => Promise<string>` for the provider. `deps` lets tests pass fakes; the SDK is imported lazily. */
export function createSecretFetcher(env = process.env, deps = {}) {
  const kind = secretsProviderKind(env);
  if (kind === "env") {
    return async (ref) => {
      const v = env[ref];
      if (!v) throw new Error(`env var ${ref} is empty`);
      return v;
    };
  }
  if (kind === "huawei-csms") {
    let client;
    return async (ref) => {
      if (!client) {
        const mod = deps.csmsModule ?? (await import("@huaweicloud/huaweicloud-sdk-csms").catch(() => {
          throw new Error("SECRETS_PROVIDER=huawei-csms needs the package @huaweicloud/huaweicloud-sdk-csms (not installed)");
        }));
        const core = mod.core ?? mod;
        const { HUAWEICLOUD_SDK_AK: ak, HUAWEICLOUD_SDK_SK: sk, HUAWEICLOUD_PROJECT_ID: project, HUAWEICLOUD_CSMS_ENDPOINT: endpoint } = env;
        if (!ak || !sk || !project || !endpoint) throw new Error("huawei-csms needs HUAWEICLOUD_SDK_AK, HUAWEICLOUD_SDK_SK, HUAWEICLOUD_PROJECT_ID and HUAWEICLOUD_CSMS_ENDPOINT");
        const Creds = core.BasicCredentials ?? mod.BasicCredentials;
        if (!Creds || !mod.CsmsClient || !mod.ShowSecretVersionRequest) throw new Error("Huawei CSMS SDK shape not recognised");
        client = {
          sdk: mod,
          c: mod.CsmsClient.newBuilder().withCredential(new Creds().withAk(ak).withSk(sk).withProjectId(project)).withEndpoint(endpoint).build(),
        };
      }
      const req = new client.sdk.ShowSecretVersionRequest();
      req.secretName = ref;
      req.versionId = "latest";
      const out = await client.c.showSecretVersion(req);
      const s = out?.version?.secret_string ?? out?.version?.secretString;
      if (typeof s !== "string" || !s) throw new Error("CSMS returned no secret_string");
      return s;
    };
  }
  let client;
  return async (ref) => {
    if (!client) {
      const sdk = deps.awsModule ?? (await import("@aws-sdk/client-secrets-manager"));
      const region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? "eu-central-1";
      const h = (env.SECRETS_MANAGER_VPCE_HOST ?? "").trim().replace(/^Z[a-z0-9]+:(?=vpce-)/i, "");
      client = { sdk, c: new sdk.SecretsManagerClient({ region, ...(h ? { endpoint: `https://${h}` } : {}) }) };
    }
    const out = await client.c.send(new client.sdk.GetSecretValueCommand({ SecretId: ref }));
    return out.SecretString ?? "{}";
  };
}
