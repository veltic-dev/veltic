import {
  X509Certificate,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import tls from "node:tls";

/* The secrets broker's certificate authority. Node has no certificate builder, so this writes
   the few DER structures X.509 needs by hand: ECDSA P-256 keys, SHA-256 signatures and the
   extensions strict verifiers (OpenSSL's X509_STRICT, Go, rustls) require. The CA key stays in
   the proxy's root-only state directory; leaf keys and certificates live only in memory. */

const DAY = 86_400_000;
const CA_YEARS = 10;
const LEAF_DAYS = 2;

const length = (size) => {
  if (size < 0x80) return Buffer.from([size]);
  const bytes = [];
  for (let rest = size; rest; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const oid = (dotted) => {
  const [first, second, ...rest] = dotted.split(".").map(Number);
  const bytes = [40 * first + second];
  for (const value of rest) {
    const encoded = [value & 0x7f];
    for (let next = value >>> 7; next; next >>>= 7) encoded.unshift((next & 0x7f) | 0x80);
    bytes.push(...encoded);
  }
  return tlv(0x06, Buffer.from(bytes));
};
const integer = (bytes) => {
  let value = bytes;
  while (value.length > 1 && value[0] === 0 && !(value[1] & 0x80)) value = value.subarray(1);
  return tlv(0x02, value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value);
};
const boolean = (value) => tlv(0x01, Buffer.from([value ? 0xff : 0]));
const octets = (bytes) => tlv(0x04, bytes);
const bits = (bytes, unused = 0) => tlv(0x03, Buffer.from([unused]), bytes);
const utf8 = (text) => tlv(0x0c, Buffer.from(text, "utf8"));
const time = (date) => {
  const stamp = `${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(stamp.slice(2))) : tlv(0x18, Buffer.from(stamp));
};
const name = (common) =>
  sequence(set(sequence(oid("2.5.4.10"), utf8("Veltic sandbox egress"))), set(sequence(oid("2.5.4.3"), utf8(common))));
const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [boolean(true)] : []), octets(value));
/* KeyUsage is a named bit list: DER drops trailing zero bits and records how many it dropped. */
const keyUsage = (byte) => {
  let unused = 0;
  while (unused < 7 && !(byte & (1 << unused))) unused++;
  return bits(Buffer.from([byte]), unused);
};
const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));
const keyId = (publicKey) =>
  createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest()
    .subarray(0, 20);
const serial = () => {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0] & 0x7f) | 0x40;
  return bytes;
};
const pem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString("base64")
    .match(/.{1,64}/g)
    .join("\n")}\n-----END CERTIFICATE-----\n`;
const ecKeyPair = () => generateKeyPairSync("ec", { namedCurve: "P-256" });

function certificate({ subject, issuer, publicKey, signingKey, notBefore, notAfter, extensions }) {
  const tbs = sequence(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial()),
    ECDSA_SHA256,
    issuer,
    sequence(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, sequence(...extensions)),
  );
  return pem(sequence(tbs, ECDSA_SHA256, bits(sign("sha256", tbs, signingKey))));
}

export function createCa(now = Date.now()) {
  const { publicKey, privateKey } = ecKeyPair();
  const id = keyId(publicKey);
  const cert = certificate({
    subject: name("Veltic sandbox egress CA"),
    issuer: name("Veltic sandbox egress CA"),
    publicKey,
    signingKey: privateKey,
    notBefore: new Date(now - DAY),
    notAfter: new Date(now + CA_YEARS * 365 * DAY),
    extensions: [
      extension("2.5.29.19", true, sequence(boolean(true), integer(Buffer.from([0])))),
      extension("2.5.29.15", true, keyUsage(0x06)),
      extension("2.5.29.14", false, octets(id)),
    ],
  });
  return { cert, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}

const usable = (cert, key, now) => {
  try {
    const parsed = new X509Certificate(cert);
    return parsed.ca && parsed.checkPrivateKey(createPrivateKey(key)) && Date.parse(parsed.validTo) > now + 30 * DAY;
  } catch {
    return false;
  }
};

/* The CA survives proxy restarts so a workspace that already trusts it keeps working. */
export function loadOrCreateCa(stateDir, now = Date.now()) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  const certPath = `${stateDir}/ca.pem`;
  const keyPath = `${stateDir}/ca-key.pem`;
  if (existsSync(certPath) && existsSync(keyPath)) {
    const cert = readFileSync(certPath, "utf8");
    const key = readFileSync(keyPath, "utf8");
    if (usable(cert, key, now)) return { cert, key };
  }
  const created = createCa(now);
  writeFileSync(`${keyPath}.tmp`, created.key, { mode: 0o600 });
  renameSync(`${keyPath}.tmp`, keyPath);
  writeFileSync(`${certPath}.tmp`, created.cert, { mode: 0o644 });
  renameSync(`${certPath}.tmp`, certPath);
  return created;
}

/* Issues short-lived leaf certificates for intercepted hosts, all with one in-memory key. */
export function createIssuer(ca, options = {}) {
  const now = options.now ?? Date.now;
  const caKey = createPrivateKey(ca.key);
  const caCert = new X509Certificate(ca.cert);
  const caId = keyId(createPublicKey(caCert.publicKey.export({ type: "spki", format: "pem" })));
  const issuer = name("Veltic sandbox egress CA");
  const leaf = ecKeyPair();
  const leafKey = leaf.privateKey.export({ type: "pkcs8", format: "pem" });
  const contexts = new Map();
  const issue = (host) => {
    const at = now();
    const cert = certificate({
      subject: name(host),
      issuer,
      publicKey: leaf.publicKey,
      signingKey: caKey,
      notBefore: new Date(at - 3_600_000),
      notAfter: new Date(at + LEAF_DAYS * DAY),
      extensions: [
        extension("2.5.29.19", true, sequence()),
        extension("2.5.29.15", true, keyUsage(0x80)),
        extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))),
        extension("2.5.29.17", false, sequence(tlv(0x82, Buffer.from(host, "ascii")))),
        extension("2.5.29.14", false, octets(keyId(leaf.publicKey))),
        extension("2.5.29.35", false, sequence(tlv(0x80, caId))),
      ],
    });
    return { cert, renewAt: at + DAY };
  };
  return {
    caCert: ca.cert,
    certFor(host) {
      return issue(host).cert;
    },
    contextFor(host) {
      const cached = contexts.get(host);
      if (cached && cached.renewAt > now()) return cached.context;
      const { cert, renewAt } = issue(host);
      const context = tls.createSecureContext({ key: leafKey, cert });
      if (contexts.size >= 512) contexts.delete(contexts.keys().next().value);
      contexts.set(host, { context, renewAt });
      return context;
    },
  };
}
