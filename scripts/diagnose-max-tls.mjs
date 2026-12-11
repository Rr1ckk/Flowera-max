// Metadata-only probe. No credentials, redirects, or relaxed TLS options.
import {X509Certificate} from "node:crypto";
import {getCACertificates} from "node:tls";
import {MAX_ORIGIN, isMaxIssuerError, requestMax} from "./max-tls.mjs";

export const safeMaxCodes = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID", "ENOTFOUND", "EAI_AGAIN",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ABORT_ERR", "MAX_CA_BUNDLE_INVALID",
  "auth.required", "auth.invalid", "access.denied", "chat.not.found", "chat.denied",
  "user.not.found", "bot.not.found", "bot.blocked", "proto.payload", "request.invalid",
  "rate.limit", "too.many.requests", "internal.error", "service.unavailable"
]);
export const safeMaxCode = (code, fallback) => safeMaxCodes.has(code) ? code : fallback;

function publicName(value) {
  return typeof value === "string" && /^[\p{L}\p{N} ._()-]{1,100}$/u.test(value) ? value : null;
}

function readPeer(socket) {
  const certificates = [];
  let certificate = socket.getPeerCertificate(true);
  while (certificate?.fingerprint256 && !certificates.some(item => item.sha256 === certificate.fingerprint256)) {
    certificates.push({subject:publicName(certificate.subject?.CN), issuer:publicName(certificate.issuer?.CN),
      sha256:certificate.fingerprint256});
    certificate = certificate.issuerCertificate;
  }
  return {authorized:socket.authorized, certificates};
}

export function trustStoreInfo() {
  return {
    node:process.version, startupExtraCA:Boolean(process.env.NODE_EXTRA_CA_CERTS),
    stores:Object.fromEntries(["bundled", "system", "extra", "default"].map(type => {
      const certificates = getCACertificates(type);
      const russianCA = certificates.map(pem => new X509Certificate(pem)).filter(certificate =>
        /(?:^|\n)CN=Russian Trusted (?:Root|Sub) CA(?:\n|$)/i.test(certificate.subject)).length;
      return [type, {count:certificates.length, russianCA}];
    }))
  };
}

export async function probeMaxTls() {
  const attempts = [];
  for (const trust of ["system", "official"]) {
    try {
      let peer;
      const response = await requestMax(new URL("/me", MAX_ORIGIN), {
        trust, signal:AbortSignal.timeout(6500), onPeer:socket => {peer = readPeer(socket);}
      });
      attempts.push({trust, status:response.status, peer});
      return {trust, attempts};
    } catch (error) {
      attempts.push({trust, code:safeMaxCode(error.code, "OTHER_NETWORK_ERROR")});
      if (!isMaxIssuerError(error.code)) break;
    }
  }
  return {trust:null, attempts};
}
