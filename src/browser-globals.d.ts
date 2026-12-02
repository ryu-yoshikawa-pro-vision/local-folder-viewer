interface Window {
  marked?: {
    parse(text: string, options?: { gfm?: boolean; breaks?: boolean; async?: false }): string;
    lexer(text: string, options?: { gfm?: boolean }): { type: string; raw: string; text?: string; depth?: number }[];
  };
  DOMPurify?: {
    sanitize(
      text: string,
      options: {
        ALLOWED_TAGS: string[];
        ALLOWED_ATTR: string[];
        ALLOW_DATA_ATTR: boolean;
        ALLOW_ARIA_ATTR: boolean;
        SANITIZE_NAMED_PROPS: boolean;
        RETURN_DOM_FRAGMENT: true;
      },
    ): DocumentFragment;
  };
  hljs?: {
    getLanguage(language: string): unknown;
    highlight(text: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
  };
  JSZip?: {
    loadAsync(
      data: Uint8Array,
      options?: { createFolders?: boolean },
    ): Promise<{
      files: Record<
        string,
        {
          name: string;
          dir: boolean;
          unsafeOriginalName?: string;
          internalStream(type: 'uint8array'): ZipStream;
        }
      >;
    }>;
  };
  showDirectoryPicker?: (options: { mode: 'read' | 'readwrite' }) => Promise<FolderHandle>;
}
interface ZipStream {
  on(event: 'data', callback: (chunk: Uint8Array) => void): ZipStream;
  on(event: 'error', callback: (error: Error) => void): ZipStream;
  on(event: 'end', callback: () => void): ZipStream;
  resume(): ZipStream;
  pause(): ZipStream;
}
interface FolderHandle extends FileSystemDirectoryHandle {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
}
