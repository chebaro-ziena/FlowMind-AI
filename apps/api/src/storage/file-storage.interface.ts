export const FILE_STORAGE = Symbol('FILE_STORAGE');

export interface UploadFileInput {
  key: string;
  buffer: Buffer;
}

/**
 * Storage-provider abstraction. Local disk is the only implementation for
 * now; swapping in S3/object storage later means adding a new class here,
 * not touching DocumentsService.
 */
export interface FileStorage {
  upload(input: UploadFileInput): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}
