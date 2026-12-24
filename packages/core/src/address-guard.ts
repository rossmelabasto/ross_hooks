import { type LookupAddress, lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

const blocked = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier NAT, also Tailscale
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, includes the cloud metadata service
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64 can reach private IPv4
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23], // includes Teredo
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4 embeds IPv4
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

export class BlockedAddressError extends Error {
  readonly code = 'BLOCKED_ADDRESS';
  constructor(what: string) {
    super(`refusing to connect to ${what}`);
    this.name = 'BlockedAddressError';
  }
}

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // BlockList also matches IPv4-mapped IPv6 (::ffff:10.0.0.1) against the IPv4 rules.
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** First check, when an endpoint is saved. Returns the reason it is not allowed. */
export function rejectUrl(raw: string, allowPrivate = false): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'is not a valid URL';
  }
  if (url.username || url.password) return 'must not contain credentials';
  if (allowPrivate) {
    return ['http:', 'https:'].includes(url.protocol) ? undefined : 'must use http or https';
  }
  if (url.protocol !== 'https:') return 'must use https';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) return isPublicAddress(host) ? undefined : 'points to a private address';
  if (!host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/i.test(host)) {
    return 'points to a private host';
  }
  return undefined;
}

/**
 * Second check, at connection time. A public name can resolve to a private address, or change
 * after it was saved (DNS rebinding), so the address actually used is the one inspected.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const list = addresses as LookupAddress[];
    const bad = list.find(({ address }) => !isPublicAddress(address));
    if (bad) return callback(new BlockedAddressError(`${hostname} (${bad.address})`), '', 0);
    if (options.all) return (callback as (e: null, a: LookupAddress[]) => void)(null, list);
    const first = list[0];
    if (!first) return callback(new Error(`no addresses for ${hostname}`), '', 0);
    callback(null, first.address, first.family);
  });
};
