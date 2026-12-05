/**
 * The credential-reference seam, without storage: what a reference may be
 * called, what a stored value may look like, and which layer answers a lookup.
 *
 * Taken from `deepseek-harness/packages/credentials` (the ref grammar, the
 * `normalizeApiKey` transport invariant, and the rule that an empty value is
 * absent everywhere) and rewritten flat: no Cordis service, no branded types,
 * no event fan-out. Storage is `secrets-file.ts`; this module never touches a
 * file, so everything here is a pure function a test can call.
 *
 * The point of the seam is the same one upstream states: configuration names a
 * secret, it never carries the value. A reference is a POSIX environment
 * variable name, which is why a provider in `provider.json` can hold
 * `apiKeyEnv: "OPENAI_API_KEY"` and stay shareable.
 */

/** A reference to a secret: a POSIX-style environment-variable name. */
export type CredentialRef = string;

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether a raw string could name a reference at all. */
export function isCredentialRefName(value: string): boolean {
  return REF_PATTERN.test(value);
}

/**
 * Brands a raw string as a reference, or says why it cannot be one.
 * Consumers that receive names from somewhere else ask
 * {@link isCredentialRefName} first; this is for a name that must be valid.
 */
export function credentialRef(value: string): CredentialRef {
  if (!isCredentialRefName(value)) {
    throw new TypeError('credential ref "' + value + '" must match ' + REF_PATTERN.source);
  }
  return value;
}

/**
 * Characters an HTTP header value carries verbatim and every known provider key
 * uses: printable ASCII, space excluded. A value outside this set cannot reach
 * any provider — `fetch` refuses to build the header — so this is a transport
 * invariant rather than one provider's policy.
 */
const LEGAL_VALUE = /^[!-~]+$/;

/** Why a supplied value cannot be stored or used. */
export type ApiKeyRejection = "empty" | "illegalCharacters";

/** The verdict on one supplied value. */
export type ApiKeyCheck =
  | { ok: true; value: string }
  | { ok: false; reason: ApiKeyRejection };

/**
 * Judges one *supplied* value, trimming surrounding whitespace first. Trimming
 * is silent because a padded key has one unambiguous reading; every other
 * defect is reported. Absence is a configuration state this function never
 * sees, so callers decide whether a value was supplied before asking.
 *
 * The name is upstream's; the rule is also what `setRef` enforces, because the
 * only values this app stores today are API keys that go into a header.
 */
export function normalizeApiKey(raw: string): ApiKeyCheck {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, reason: "empty" };
  if (!LEGAL_VALUE.test(value)) return { ok: false, reason: "illegalCharacters" };
  return { ok: true, value };
}

/** One resolved value and the layer that supplied it. */
export interface SecretHit {
  /** The reference that answered. */
  ref: CredentialRef;
  /** The non-empty value, trimmed. */
  value: string;
  /** Where it came from: the private file, the environment, or a legacy field. */
  source: "stored" | "env" | "legacy";
}

/**
 * The layers one lookup may read. `stored` is the private credentials file,
 * `env` is the merged environment (host grants plus `.env`), and `legacy` is a
 * plaintext key still sitting in `provider.json`. The order of the fields is
 * not the precedence — `stored` always wins — it is just how a caller builds it.
 */
export interface SecretSources {
  stored?: Readonly<Record<string, string>> | null;
  env?: Record<string, string> | null;
  legacy?: string;
}

/** A non-empty value, or undefined: an empty string is absent everywhere. */
function present(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves one reference: the stored file first, then the environment, then a
 * legacy plaintext value. Returns `undefined` while unconfigured — the caller
 * decides whether that is an error, because a provider that named a reference
 * must fail loud while a reference nobody named is simply not set.
 *
 * A name outside the grammar answers `undefined` instead of throwing: callers
 * that get names from a config file or a provider library should read "cannot
 * be a reference" as "not set", the same way upstream does.
 */
export function resolveSecret(ref: CredentialRef, sources: SecretSources): SecretHit | undefined {
  if (!isCredentialRefName(ref)) return undefined;
  const stored = present(sources.stored?.[ref]);
  if (stored !== undefined) return { ref, value: stored, source: "stored" };
  const env = present(sources.env?.[ref]);
  if (env !== undefined) return { ref, value: env, source: "env" };
  const legacy = present(sources.legacy);
  if (legacy !== undefined) return { ref, value: legacy, source: "legacy" };
  return undefined;
}

/**
 * A preview of a stored value for a status line or a picker: the provider
 * identifier and five leading / four trailing code points, but only when at
 * least eight code points stay hidden; otherwise every character is masked.
 * Never returns the full value, so it is safe to show.
 */
export function maskCredential(value: string): string {
  const chars = Array.from(value);
  const providerEnd = chars.findIndex((char) => char === "-" || char === "_") + 1;
  const hidden = chars.length - providerEnd - 5 - 4;
  if (hidden < 8) return "•".repeat(chars.length);
  return (
    chars.slice(0, providerEnd + 5).join("") +
    "•".repeat(hidden) +
    chars.slice(-4).join("")
  );
}

/** What a status line may say about one reference without reading its value. */
export interface RefDescription {
  configured: boolean;
  /** The layer answering right now, when configured. */
  source?: "stored" | "env" | "legacy";
  /** Whether `setRef` would succeed (it always would, given a path). */
  writable: boolean;
  /** A masked preview of a stored value; absent for the environment layers. */
  masked?: string;
}
