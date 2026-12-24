import { createHash, randomBytes } from 'node:crypto';
import { monotonicFactory } from 'ulid';

const ulid = monotonicFactory();

// ULIDs start with the creation time, so sorting by id is sorting by date.
export const newId = (prefix: 'app' | 'ep' | 'evt'): string => `${prefix}_${ulid()}`;

export const newApiKey = (): string => `rhk_${randomBytes(24).toString('base64url')}`;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
