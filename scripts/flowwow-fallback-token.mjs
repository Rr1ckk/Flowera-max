// Installation tokens are opaque, including GitHub's 2026 stateless format.
// Bound memory and reject whitespace/control characters; do not assume fixed length.
export const isInstallationToken = token => typeof token==="string" &&
  token.startsWith("ghs_") && token.length>4 && token.length<=8192 &&
  /^[A-Za-z0-9_.-]+$/.test(token);
