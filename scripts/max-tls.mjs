import {createHash, X509Certificate} from "node:crypto";
import {readFileSync} from "node:fs";
import {request} from "node:https";
import {getCACertificates} from "node:tls";

export const MAX_ORIGIN = "https://platform-api2.max.ru";
const bundleHash = "6d1b66e7c1aa2512ad3abb50d6a6f144c9ee9d80fd7fbe1c9255a39f8e790944";
const issuerErrors = new Set(["UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE"]);
export const isMaxIssuerError = code => issuerErrors.has(code);

let supplementalCAs;
export function officialMaxTrust() {
  if (supplementalCAs) return supplementalCAs;
  // Official PEM cited by Yandex Cloud; pin both its contents and the verified chain.
  const pem = readFileSync(new URL("./max-russiantrustedca.pem", import.meta.url), "utf8");
  const entries = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (createHash("sha256").update(pem).digest("hex") !== bundleHash || entries?.length !== 2) {
    throw Object.assign(new Error("Unexpected MAX CA bundle"), {code:"MAX_CA_BUNDLE_INVALID"});
  }
  const [subordinate, root] = entries.map(value => new X509Certificate(value));
  if (!entries.every(value => {
    const ca = new X509Certificate(value);
    return ca.ca && Date.parse(ca.validFrom) <= Date.now() && Date.now() <= Date.parse(ca.validTo);
  }) || !root.checkIssued(root) || !root.verify(root.publicKey) ||
      !subordinate.checkIssued(root) || !subordinate.verify(root.publicKey)) {
    throw Object.assign(new Error("MAX CA bundle verification failed"), {code:"MAX_CA_BUNDLE_INVALID"});
  }
  supplementalCAs = [...getCACertificates("default"), ...entries];
  return supplementalCAs;
}

export function requestMax(url, {method="GET", headers={}, body, signal, trust="system", onPeer} = {}) {
  if (!(url instanceof URL) || url.origin !== MAX_ORIGIN || url.username || url.password ||
      !["/me", "/messages"].includes(url.pathname)) return Promise.reject(new Error("Unexpected MAX endpoint"));
  return new Promise((resolve, reject) => {
    // Set ca only for the supplemental pass; retain built-in hostname and chain validation.
    const options = {method, headers, signal, agent:false, ...(trust === "official" ? {ca:officialMaxTrust()} : {})};
    const req = request(url, options, response => {
      const status = response.statusCode;
      let length = 0;
      const chunks = [];
      response.on("data", chunk => {
        length += chunk.length;
        if (length > 65536) response.destroy(Object.assign(new Error("MAX response too large"), {code:"MAX_RESPONSE_TOO_LARGE"}));
        else chunks.push(chunk);
      });
      response.once("end", () => resolve({
        ok: status >= 200 && status < 300, status,
        json: async () => JSON.parse(Buffer.concat(chunks).toString("utf8"))
      }));
      response.once("error", reject);
    });
    if (onPeer) req.once("socket", socket => socket.once("secureConnect", () => onPeer(socket)));
    req.once("error", reject);
    req.end(body);
  });
}
