import { expect, it } from "vitest";
import { publicAddress } from "./public-address.mjs";

it.each([
  "0.0.0.0",
  "10.1.2.3",
  "100.64.0.1",
  "127.0.0.1",
  "169.254.169.254",
  "172.31.1.2",
  "192.0.2.1",
  "192.88.99.1",
  "192.168.1.1",
  "198.18.0.1",
  "198.51.100.1",
  "203.0.113.1",
  "224.0.0.1",
  "255.255.255.255",
  "::1",
  "::",
  "::ffff:1.1.1.1",
  "fd00::1",
  "fe80::1",
  "2001::1",
  "2001:100::1",
  "2001:db8::1",
  "2001:0DB8::1",
  "2002:7f00:1::1",
  "3fff::1",
  "not-an-ip",
])("rejects private, mapped and reserved address %s for every outbound consumer", (address) => {
  expect(publicAddress(address)).toBe(false);
});

it.each(["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2A00:1450::1"])(
  "accepts public address %s",
  (address) => expect(publicAddress(address)).toBe(true),
);
