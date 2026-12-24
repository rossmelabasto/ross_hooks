import { describe, expect, it } from 'vitest';
import { guardedLookup, isPublicAddress, rejectUrl, send } from '../src/index.ts';

describe('address guard', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.31.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.100.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:a00:1::',
  ])('blocks %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:1.1.1.1'])(
    'allows %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    'http://example.com',
    'ftp://example.com',
    'https://localhost',
    'https://printer.local',
    'https://db.internal',
    'https://127.0.0.1',
    'https://2130706433',
    'https://0x7f.1',
    'https://[::1]/',
    'https://169.254.169.254/latest/meta-data',
    'https://user:pass@example.com',
    'nonsense',
    'https://localhost.',
  ])('rejects the URL %s', (url) => {
    expect(rejectUrl(url)).toBeTypeOf('string');
  });

  it('accepts a normal https URL', () => {
    expect(rejectUrl('https://example.com/hooks?x=1')).toBeUndefined();
  });

  it('rejects names that resolve to a private address', async () => {
    const error = await new Promise<Error | null>((resolve) => {
      guardedLookup('localhost', {}, (e) => resolve(e));
    });
    expect(error?.name).toBe('BlockedAddressError');
  });

  it('checks again when sending, whatever was saved', async () => {
    const options = { timeoutMs: 1000 };
    expect((await send('http://127.0.0.1:1/', {}, '{}', options)).errorKind).toBe(
      'blocked_address',
    );
    expect((await send('http://localhost:1/', {}, '{}', options)).errorKind).toBe(
      'blocked_address',
    );
  });
});
