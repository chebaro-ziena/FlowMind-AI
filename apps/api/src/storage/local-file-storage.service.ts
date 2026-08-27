import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';
import { FileStorage, UploadFileInput } from './file-storage.interface';

/**
 * Local-disk implementation of FileStorage for development. Files live
 * outside src/ (default: apps/api/storage), gitignored, never served
 * directly by a static handler.
 */
@Injectable()
export class LocalFileStorage implements FileStorage {
  private readonly rootDir: string;

  constructor(configService: ConfigService) {
    const configuredPath = configService.get<string>('STORAGE_PATH') ?? 'storage';
    this.rootDir = path.isAbsolute(configuredPath)
      ? configuredPath
      : path.join(process.cwd(), configuredPath);
  }

  /** Resolves `key` under the storage root, rejecting any path-traversal attempt. */
  private resolvePath(key: string): string {
    const resolved = path.resolve(this.rootDir, key);
    const rootWithSep = this.rootDir.endsWith(path.sep) ? this.rootDir : this.rootDir + path.sep;
    if (resolved !== this.rootDir && !resolved.startsWith(rootWithSep)) {
      throw new Error('INVALID_STORAGE_KEY');
    }
    return resolved;
  }

  async upload({ key, buffer }: UploadFileInput): Promise<void> {
    const filePath = this.resolvePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, buffer);
  }

  async get(key: string): Promise<Buffer> {
    return fs.readFile(this.resolvePath(key));
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.resolvePath(key), { force: true });
  }
}
