// @vitest-environment node
// Node's Blob has stream(); jsdom's does not.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFolderTree, simulatedFolder, unzipFiles, writeToFolder, zipFiles } from '@miditools/core';

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const contents = async (picker: Parameters<typeof readFolderTree>[0]) =>
  Object.fromEntries(await Promise.all((await readFolderTree(picker))!.files.map(async (t) => [t.path, text(new Uint8Array(await t.file.arrayBuffer()))] as const)));

afterEach(() => vi.restoreAllMocks());

describe('writeToFolder with Blob data', () => {
  it('writes a Blob built from several parts with the same bytes', async () => {
    const picker = simulatedFolder([]);
    const blob = new Blob(['abc', new Uint8Array([100, 101]), new Blob(['fgh'])]);
    await writeToFolder([{ name: 'take.mid', data: blob }, { name: 'n.txt', data: 'x' }], picker);
    expect(await contents(picker)).toEqual({ 'take.mid': 'abcdefgh', 'n.txt': 'x' });
  });

  it('streams a Blob chunk by chunk and never reads it whole', async () => {
    const picker = simulatedFolder([]);
    const chunks = [new Uint8Array([49, 50]), new Uint8Array([51]), new Uint8Array([52, 53, 54])];
    const blob = new Blob(['unused']);
    vi.spyOn(blob, 'stream').mockImplementation(
      () => new ReadableStream<Uint8Array<ArrayBuffer>>({ start: (c) => (chunks.forEach((x) => c.enqueue(x)), c.close()) }),
    );
    const whole = vi.spyOn(blob, 'arrayBuffer');
    const wholeProto = vi.spyOn(Blob.prototype, 'arrayBuffer');
    await writeToFolder([{ name: 'big.bin', data: blob }], picker);
    expect(whole).not.toHaveBeenCalled();
    expect(wholeProto).not.toHaveBeenCalled();
    expect(await contents(picker)).toEqual({ 'big.bin': '123456' });
  });

  it('a stream that errors mid-way rejects and leaves the file empty, not partly written', async () => {
    const picker = simulatedFolder([]);
    const blob = new Blob(['unused']);
    vi.spyOn(blob, 'stream').mockImplementation(
      () =>
        new ReadableStream<Uint8Array<ArrayBuffer>>({
          start: (c) => c.enqueue(new Uint8Array([65, 66])),
          pull: (c) => c.error(new Error('disk unplugged')),
        }),
    );
    await expect(writeToFolder([{ name: 'bad.bin', data: blob }], picker)).rejects.toThrow('disk unplugged');
    expect(await contents(picker)).toEqual({ 'bad.bin': '' });
  });
});

describe('zipFiles with Blob data', () => {
  it('round-trips through unzipFiles', async () => {
    const zip = await zipFiles([
      { name: 'a.mid', data: new Blob([new Uint8Array([1, 2]), new Uint8Array([3])]) },
      { name: 'b.txt', data: 'hi' },
    ]);
    const back = await unzipFiles(new Uint8Array(await zip.arrayBuffer()));
    expect(back.map((f) => f.name)).toEqual(['a.mid', 'b.txt']);
    expect([...back[0]!.bytes]).toEqual([1, 2, 3]);
    expect(text(back[1]!.bytes)).toBe('hi');
  });
});
