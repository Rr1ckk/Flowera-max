// Metadata-only probe. No authorization header, redirects, or relaxed TLS options.
import {X509Certificate} from "node:crypto";
import {get} from "node:https";
import * as tls from "node:tls";

const host = "platform-api2.max.ru";
const tlsCodes = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID", "ENOTFOUND", "EAI_AGAIN",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"
]);

console.log("Node runtime:", process.version);
console.log("NODE_EXTRA_CA_CERTS supplied at startup:", Boolean(process.env.NODE_EXTRA_CA_CERTS));
if (typeof tls.getCACertificates === "function") {
  for (const type of ["bundled", "system", "extra", "default"]) {
    const certificates = tls.getCACertificates(type);
    const russianRoots = certificates.map(pem => new X509Certificate(pem)).filter(certificate =>
      /(?:^|\n)CN=Russian Trusted (?:Root|Sub) CA(?:\n|$)/i.test(certificate.subject));
    console.log(type + " trust store:", certificates.length, "certificates;", russianRoots.length, "Russian Trusted CA");
  }
} else {
  console.log("This Node build cannot enumerate separate trust stores.");
}

await new Promise(resolve => {
  const request = get({hostname: host, path: "/me", timeout: 10000}, response => {
    console.log("MAX GET /me without credentials: HTTP", response.statusCode);
    response.resume();
  });
  request.once("socket", socket => {
    socket.once("secureConnect", () => {
      console.log("MAX hostname and certificate verification:", socket.authorized);
      const seen = new Set();
      let certificate = socket.getPeerCertificate(true);
      while (certificate?.fingerprint256 && !seen.has(certificate.fingerprint256)) {
        seen.add(certificate.fingerprint256);
        const publicName = value => typeof value === "string" && /^[\p{L}\p{N} ._()-]{1,100}$/u.test(value) ? value : "[unavailable]";
        console.log("Peer certificate:", publicName(certificate.subject?.CN),
          "issuer:", publicName(certificate.issuer?.CN), "SHA256:", certificate.fingerprint256);
        certificate = certificate.issuerCertificate;
      }
    });
  });
  request.once("timeout", () => request.destroy(Object.assign(new Error("MAX request timed out"), {code:"ETIMEDOUT"})));
  request.once("error", error => {
    console.log("MAX connection failed:", tlsCodes.has(error.code) ? error.code : "OTHER_NETWORK_ERROR");
    process.exitCode = 1;
    resolve();
  });
  request.once("close", resolve);
});
