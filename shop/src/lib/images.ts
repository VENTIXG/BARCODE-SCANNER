/** Image type from the file's first bytes; what a browser or server claims is not trusted. */
const IMAGE_TYPES: [string, (b: Buffer) => boolean][] = [
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/webp', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
  ['image/gif', (b) => /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))],
];
/** The type from the file's first bytes; what the browser claims is not trusted. */
export const sniffImage = (b: Buffer) => IMAGE_TYPES.find(([, test]) => b.length > 12 && test(b))?.[0] ?? null;
